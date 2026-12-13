/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/clients/fixed/ip/set.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T18:52:11-08:00 (1797130331)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { self } from "@cldmv/slothlet/runtime";
import { ValidationError } from "../../../../lib/errors.mjs";
import { walkClientRowsForWrite, walkLegacyRows } from "../../../../lib/crud.mjs";
import { fixedIpUnavailable, resolveWriteTarget, writeFixedIp } from "../../../../lib/fixed-ip.mjs";
import { networkRefusal } from "../../../../lib/applications.mjs";
import { readVia, resolveWritableLane } from "../../../../lib/ip-lane.mjs";
import { isIpv4 } from "../../../../lib/ipv4.mjs";
import { normalizeMac } from "../../../../lib/normalize/client.mjs";

/**
 * @fileoverview `clients.fixed.ip.set(mac, ip, options)` — the normalised
 * `client.fixedIp.set` write: set a client's fixed IP.
 *
 * The write is a legacy-API capability: it PUTs to `api/s/{site}/rest/user/{id}` (unifi-cli's
 * `client_update` row), after resolving the MAC to the controller's `_id` — the `rest/user` record
 * id first, then the `stat/sta` row's `user_id` (its `_id` when it has none). The payload has two forms:
 *
 * - `"with-network-id"`: `{ fixed_ip, use_fixedip: true, network_id }`, sent when the client's
 *   `rest/user` record carries a `network_id` (both reference clients, Art-of-WiFi and go-unifi,
 *   send it). Which form the controller wants waits on the #1 recording (docs/api-coverage.md).
 * - `"without-network-id"`: `{ fixed_ip, use_fixedip: true }`, the original payload, sent when the
 *   record has no `network_id`.
 *
 * The write runs on the shared walk (the row `clients.fixed.ip.set@legacy:rest-user-id`, its two forms tried inside the row), so the result carries
 * `row` and `attempts`, and an error carries `attempts` and `writeState` (`"not-applied"`, or `"unknown"` after a 5xx or a transport failure: re-read the record
 * before retrying). The row is remembered for the next call, never the form: a later write starts with `"with-network-id"` again.
 *
 * When the controller clearly refuses the `"with-network-id"` body (an HTTP 400, or a 2xx `meta.rc`
 * error envelope that is not a session or permission code, both an ApiError), the write is retried ONCE with the old payload; any other first
 * answer (401, 403, 404, 405, a 5xx) is surfaced as it is with no request carrying the old payload
 * (a 401 is replayed once by the transport, with the same body, after a re-login), because the first
 * write may have landed (404 and 405 name the route or the record, the same for both payloads). The result's
 * `payloadForm` says which form the controller accepted, and `rejected` (present only after a
 * fallback) carries the first attempt's rejection as `{ form, code, status, controllerCode, message }`,
 * so the fallback is never silent. When both
 * attempts are rejected it throws a FixedIpWriteError naming both. A transport error (the request
 * failed or timed out, or the answer was unreadable) is never retried, on either attempt: the write
 * state is unknown, so it is rethrown as it is.
 *
 * Every write takes `{ dryRun: true }` and answers the change it would make: the request for the
 * payload it would send first, with `payloadForm` naming that form; nothing is sent. Dry-run answers
 * never carry credentials.
 *
 * @param {string} mac the client's MAC address
 * @param {string} ip the IPv4 address to fix
 * @param {{ dryRun?: boolean, via?: "auto"|"official"|"legacy" }} [options] `via` picks the API: `"auto"` (default) uses the documented
 *   Integration API wherever the capability report (`caps.ip.client`) says it carries this write, else legacy; `"legacy"` forces
 *   the legacy write; `"official"` is a CapabilityError unless the report says official. No published Integration API version carries a
 *   client reservation write, so today every call is the legacy write. The result carries `write: "client-reservation"` and `lane`.
 * @returns {Promise<object>} `{ ok: true, mac, ip, id, payloadForm, response }` (plus `rejected`
 *   when the write fell back: the `"with-network-id"` attempt's rejection as data), or the dry-run
 *   `{ dryRun: true, capability, request, mac, ip, id, payloadForm }`; `payloadForm` is
 *   `"with-network-id"` or `"without-network-id"` (the form that succeeded; on a dry run, the form
 *   it would send first)
 * @throws {CapabilityError} when the legacy path is unavailable, or when the probe found the clients collection unusable (a `"none"` verdict: the
 *   `stat/sta` read is refused; `capabilities({ refresh: true })` probes again)
 * @throws {ValidationError} on a bad MAC or IP
 * @throws {CapabilityError} (also) when the controller refused the `stat/sta` read the write needs (the full client list): the refusal is its `cause`
 * @throws {ApiError} 404-shaped when no client with that MAC is known; the controller's rejection
 *   when the record has no `network_id` (one attempt only), or when the first write was answered
 *   with anything but a clear refusal of the body (never retried)
 * @throws {FixedIpWriteError} when the controller rejected both payload forms
 * @throws {TransportError} when a request failed in transit (never retried)
 */
export default async function set(mac, ip, options = {}) {
	const normalizedMac = normalizeMac(mac);
	if (!normalizedMac) {
		throw new ValidationError("VALIDATION_MAC", `clients.fixed.ip.set needs a MAC address, got ${JSON.stringify(mac)}`);
	}
	if (typeof ip !== "string" || !isIpv4(ip)) {
		throw new ValidationError("VALIDATION_IP", `clients.fixed.ip.set needs an IPv4 address, got ${JSON.stringify(ip)}`);
	}

	const via = readVia(options?.via);
	const caps = await self.capabilities();
	// One check before any lane is chosen (lib-unifi#58): on a Protect-only device the Network calls fail here, before the fixed-IP
	// verdict's own refusal (the legacy path is available; there is no Network application to hold the client records).
	const refusal = networkRefusal(caps, "clients.fixed.ip.set");
	if (refusal) throw refusal;
	const lane = resolveWritableLane("client", caps, via);
	if (caps.fixedIp !== "legacy") throw fixedIpUnavailable();

	// The client config records carry the canonical id for the write; the
	// connected-client rows are the fallback when a MAC has no record yet. A
	// controller without a rest/user collection (older builds) still resolves
	// through stat/sta.
	let records = [];
	try {
		records = (await walkLegacyRows("clients.records")).data;
	} catch (err) {
		if (err?.status !== 404) throw err;
	}
	const staRows = (await walkClientRowsForWrite()).data;
	const { clientId, networkId } = resolveWriteTarget(records, staRows, normalizedMac);
	// dryRun is snapshotted once (review S-2, same getter-flip class).
	const written = await writeFixedIp({ clientId, networkId, mac: normalizedMac, ip, dryRun: options?.dryRun === true });
	return { ...written, write: "client-reservation", lane };
}
