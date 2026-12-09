/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/clients/fixed/ip/set.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-11-28T03:44:10-08:00 (1795866250)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { self } from "@cldmv/slothlet/runtime";
import { ApiError, CapabilityError, FixedIpWriteError, ValidationError, isUnifiError } from "../../../../lib/errors.mjs";
import { legacyRead, transports } from "../../../../lib/crud.mjs";
import { resolveClientId, resolveClientNetworkId, isIpv4, normalizeMac } from "../../../../lib/normalize/client.mjs";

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
 *   send it). It is unverified against a real controller until the #1 recording (docs/api-coverage.md).
 * - `"without-network-id"`: `{ fixed_ip, use_fixedip: true }`, the original payload, sent when the
 *   record has no `network_id`.
 *
 * When the controller rejects the `"with-network-id"` write (an error status, or a 2xx `meta.rc`
 * error, both an ApiError), the write is retried ONCE with the old payload; the result's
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
 * @param {{ dryRun?: boolean }} [options]
 * @returns {Promise<object>} `{ ok: true, mac, ip, id, payloadForm, response }` (plus `rejected`
 *   when the write fell back: the `"with-network-id"` attempt's rejection as data), or the dry-run
 *   `{ dryRun: true, capability, request, mac, ip, id, payloadForm }`; `payloadForm` is
 *   `"with-network-id"` or `"without-network-id"` (the form that succeeded; on a dry run, the form
 *   it would send first)
 * @throws {CapabilityError} when the legacy path is unavailable
 * @throws {ValidationError} on a bad MAC or IP
 * @throws {ApiError} 404-shaped when no client with that MAC is known; the controller's rejection
 *   when the record has no `network_id` (one attempt only)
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

	const caps = await self.capabilities();
	if (caps.fixedIp !== "legacy") {
		throw new CapabilityError(
			"CAPABILITY_UNAVAILABLE",
			"the fixed-IP write is a legacy controller API capability and the legacy path is unavailable",
			{
				capability: "fixedIp",
				hint: "pass credentials.legacy to createUnifi; the official Integration API carries no client fixed-IP write"
			}
		);
	}

	// The client config records carry the canonical id for the write; the
	// connected-client rows are the fallback when a MAC has no record yet. A
	// controller without a rest/user collection (older builds) still resolves
	// through stat/sta.
	let records = [];
	try {
		records = await legacyRead("clients.records");
	} catch (err) {
		if (err?.status !== 404) throw err;
	}
	const staRows = await legacyRead("clients.list");
	const clientId = resolveClientId(records, staRows, normalizedMac);
	if (!clientId) {
		throw new ApiError(404, null, `no client with MAC ${normalizedMac} is known to the controller`);
	}

	const networkId = resolveClientNetworkId(records, normalizedMac);
	const oldBody = { fixed_ip: ip, use_fixedip: true };
	// dryRun is snapshotted once (review S-2, same getter-flip class).
	const dryRun = options?.dryRun === true;
	const send = (data) => transports().call("clients.fixed.ip.set", { id: clientId, data, table: "legacy", dryRun });

	if (networkId === null) {
		const plan = await send(oldBody);
		if (dryRun) return { ...plan, mac: normalizedMac, ip, id: clientId, payloadForm: PLAIN };
		// A failed write threw in the transport, so a returned one succeeded.
		return { ok: true, mac: normalizedMac, ip, id: clientId, payloadForm: PLAIN, response: plan };
	}

	const first = await send({ ...oldBody, network_id: networkId }).then(
		(response) => ({ response }),
		(error) => {
			// Only a controller rejection falls back; a transport error leaves the write state unknown.
			if (dryRun || !isUnifiError(error, "API_ERROR")) throw error;
			return { error };
		}
	);
	if (dryRun) return { ...first.response, mac: normalizedMac, ip, id: clientId, payloadForm: WITH_NETWORK_ID };
	if ("response" in first) {
		return { ok: true, mac: normalizedMac, ip, id: clientId, payloadForm: WITH_NETWORK_ID, response: first.response };
	}

	let response;
	try {
		response = await send(oldBody);
	} catch (error) {
		if (!isUnifiError(error, "API_ERROR")) throw error;
		throw new FixedIpWriteError(`the controller rejected the fixed-IP write for ${normalizedMac} both with and without network_id`, {
			attempts: [attemptOf(WITH_NETWORK_ID, first.error), attemptOf(PLAIN, error)],
			cause: error
		});
	}
	// The rejected first attempt rides along as data, so the fallback is visible in the result.
	return {
		ok: true,
		mac: normalizedMac,
		ip,
		id: clientId,
		payloadForm: PLAIN,
		rejected: attemptOf(WITH_NETWORK_ID, first.error),
		response
	};
}

const WITH_NETWORK_ID = "with-network-id";
const PLAIN = "without-network-id";

/** One attempt as plain data: the form and the rejection, never a request body. */
function attemptOf(form, error) {
	return { form, code: error.code, status: error.status, controllerCode: error.controllerCode, message: error.message };
}
