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
import { ApiError, CapabilityError, ValidationError } from "../../../../lib/errors.mjs";
import { legacyRead, transports } from "../../../../lib/crud.mjs";
import { resolveClientId, isIpv4, normalizeMac } from "../../../../lib/normalize/client.mjs";

/**
 * @fileoverview `clients.fixed.ip.set(mac, ip, options)` — the normalised
 * `client.fixedIp.set` write: set a client's fixed IP.
 *
 * The write is a legacy-API capability: it PUTs `{ fixed_ip, use_fixedip:
 * true }` to `api/s/{site}/rest/user/{id}` (unifi-cli's `client_update` row),
 * after resolving the MAC to the controller's `_id` — the `rest/user` record
 * id first, then the `stat/sta` row's `user_id` (its `_id` when it has none). A failed write (non-2xx, or a 2xx
 * `meta.rc: "error"`) throws an ApiError; a returned write answers `{ ok: true }`.
 *
 * Every write takes `{ dryRun: true }` and answers the change it would make;
 * dry-run answers never carry credentials.
 *
 * @param {string} mac the client's MAC address
 * @param {string} ip the IPv4 address to fix
 * @param {{ dryRun?: boolean }} [options]
 * @returns {Promise<object>} `{ ok: true, mac, ip, id }`, or the dry-run request
 *   description
 * @throws {CapabilityError} when the legacy path is unavailable
 * @throws {ValidationError} on a bad MAC or IP
 * @throws {ApiError} 404-shaped when no client with that MAC is known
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

	const body = { fixed_ip: ip, use_fixedip: true };
	// dryRun is snapshotted once (review S-2, same getter-flip class).
	const dryRun = options?.dryRun === true;
	const plan = await transports().call("clients.fixed.ip.set", { id: clientId, data: body, table: "legacy", dryRun });
	if (dryRun) {
		return { ...plan, mac: normalizedMac, ip, id: clientId };
	}

	const response = plan;
	return {
		// A failed write threw in the transport, so a returned one succeeded.
		ok: true,
		mac: normalizedMac,
		ip,
		id: clientId,
		response
	};
}
