/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/normalize/client.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T18:30:12-08:00 (1797042612)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Client normalizers for the two API paths, onto
 *   `client { mac, ip, hostname, network, networkId, fixed, active, id }`, plus `type`, `access`, `uplinkDeviceId` and `connectedAt` on
 *   the official lane.
 *
 * A normalizer reads only its lane's own fields, of the same meaning (CLDMV/lib-unifi#31). What is computed from a different field, from
 * another lane's vocabulary or from another read is enrichment (`src/lib/enrich/`), which runs in the read leaves: the official overview
 * rows carry no MAC, hostname or network, so those are null here.
 *
 * `network` is the network NAME (or null when the serving path names networks
 * by id); `networkId` is the network ID (or null when the serving path only
 * names networks) — review S-D: one field carrying either meaning broke
 * callers written against the other path. The legacy rows name networks; the
 * official clients page names none, so enrichment places the client on a network by its address.
 *
 * The legacy connected-client rows come from `stat/sta`; the legacy client
 * config records (fixed IPs, offline clients) come from `rest/user`. The
 * official rows come from the Integration API's connected-clients page.
 */

import { linkRaw } from "../enrich/raw.mjs";
import { canonicalIpv4, isIpv4, repairedIpv4 } from "../ipv4.mjs";

const MAC_PATTERN = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i;

/**
 * Normalizes a MAC address to the controller's lowercase colon form.
 * @param {string} mac
 * @returns {string|null} normalized, or null when not a MAC
 */
export function normalizeMac(mac) {
	if (typeof mac !== "string") return null;
	const cleaned = mac.trim().toLowerCase().replace(/-/g, ":");
	return MAC_PATTERN.test(cleaned) ? cleaned : null;
}

// The IPv4 helpers live in lib/ipv4.mjs; these two names stay importable from here.
export { canonicalIpv4, isIpv4 };

/**
 * Normalizes one legacy `stat/sta` connected-client row.
 * @param {object} row
 * @returns {object|null}
 */
export function legacyClientFromStaRow(row) {
	if (!row || typeof row !== "object") return null;
	const mac = normalizeMac(row.mac);
	if (!mac) return null;
	return linkRaw(
		{
			mac,
			ip: repairedIpv4(row.ip ?? null),
			hostname: row.hostname ?? row.name ?? null,
			network: row.network ?? row.last_connection_network_name ?? null,
			networkId: row.network_id ?? null,
			fixed: row.use_fixedip === true && row.fixed_ip ? repairedIpv4(row.fixed_ip) : false,
			active: true,
			id: row._id ?? null
		},
		row
	);
}

/** A legacy controller's own record id (a Mongo ObjectId). */
const RECORD_ID = /^[0-9a-f]{24}$/i;

/**
 * Normalizes one row of the legacy v2 active-clients list (`v2/api/site/{site}/clients/active`) onto the shape `legacyClientFromStaRow` gives.
 *
 * The v2 row has `id` and `user_id` and no `_id`. A `stat/sta` row's `_id` is the id of the client's `rest/user` record, and the legacy id
 * routes are sent it, so `id` here is the v2 row's `user_id`, and only when that has the shape of a record id (24 hex characters); a missing or
 * differently shaped `user_id` leaves `id` null. The row's own `id` is never used for it: it names the connection, not the record.
 *
 * That list holds the clients the console shows as active, so it can list fewer clients than `stat/sta`.
 * @param {object} row
 * @returns {object|null}
 */
export function legacyClientFromActiveRow(row) {
	if (!row || typeof row !== "object") return null;
	const mac = normalizeMac(row.mac);
	if (!mac) return null;
	return linkRaw(
		{
			mac,
			ip: repairedIpv4(row.ip ?? null),
			hostname: row.hostname ?? row.name ?? null,
			network: row.network_name ?? row.network ?? row.last_connection_network_name ?? null,
			networkId: row.network_id ?? null,
			fixed: row.use_fixedip === true && row.fixed_ip ? repairedIpv4(row.fixed_ip) : false,
			active: true,
			id: typeof row.user_id === "string" && RECORD_ID.test(row.user_id) ? row.user_id : null
		},
		row
	);
}

/**
 * Normalizes one legacy `rest/user` client config record.
 * @param {object} row
 * @returns {object|null}
 */
export function legacyClientRecordFromUserRow(row) {
	if (!row || typeof row !== "object") return null;
	const mac = normalizeMac(row.mac);
	if (!mac) return null;
	return linkRaw(
		{
			mac,
			ip: repairedIpv4(row.fixed_ip ?? row.last_ip ?? null),
			hostname: row.name ?? row.hostname ?? null,
			network: row.last_connection_network_name ?? null,
			networkId: row.network_id ?? null,
			fixed: row.use_fixedip === true && row.fixed_ip ? repairedIpv4(row.fixed_ip) : false,
			active: false,
			id: row._id ?? null
		},
		row
	);
}

/**
 * Normalizes one official connected-client row, reading the Integration API's own fields: `id`, `type` (`WIRED` / `WIRELESS`),
 * `ipAddress`, `connectedAt`, `access` and `uplinkDeviceId`, plus `macAddress` where the row carries it (the client detail does; the
 * overview rows do not). The rows have no hostname and no network, so `hostname`, `network` and `networkId` are null here (enrichment
 * derives them), and `active` is true (the collection only lists connected clients).
 * @param {object} row
 * @returns {object|null}
 */
export function officialClientFromRow(row) {
	if (!row || typeof row !== "object") return null;
	const type = typeof row.type === "string" ? row.type.trim().toLowerCase() : "";
	return linkRaw(
		{
			mac: normalizeMac(row.macAddress),
			ip: repairedIpv4(row.ipAddress ?? null),
			hostname: null,
			network: null,
			networkId: null,
			fixed: false,
			active: true,
			id: row.id ?? null,
			type: type === "wired" || type === "wireless" ? type : null,
			access: row.access && typeof row.access === "object" ? row.access : null,
			uplinkDeviceId: typeof row.uplinkDeviceId === "string" && row.uplinkDeviceId !== "" ? row.uplinkDeviceId : null,
			connectedAt: typeof row.connectedAt === "string" ? row.connectedAt : null
		},
		row
	);
}

/**
 * Finds the controller `_id` for a MAC across the legacy client records
 * (`rest/user`) and the connected clients (`stat/sta`) — the fixed-IP write
 * targets `rest/user/{id}`, so the record id is preferred; a connected-client
 * row names its record by `user_id`, falling back to its own `_id` when
 * `user_id` is missing or empty.
 *
 * @param {object[]} records `rest/user` rows
 * @param {object[]} staRows `stat/sta` rows
 * @param {string} mac normalized MAC
 * @returns {string|null}
 */
export function resolveClientId(records, staRows, mac) {
	const wanted = normalizeMac(mac);
	if (!wanted) return null;
	const inRecords = records.find((row) => normalizeMac(row?.mac) === wanted);
	if (inRecords?._id) return inRecords._id;
	const inSta = staRows.find((row) => normalizeMac(row?.mac) === wanted);
	// A stat/sta row's `user_id` names its rest/user record (unifi-cli maps `c.user_id || c._id`).
	return inSta?.user_id || inSta?._id || null;
}

/**
 * Finds the `network_id` the client's `rest/user` record carries — the legacy fixed-IP write sends it
 * when there is one. Only the config record counts (never a `stat/sta` row), and only a non-empty
 * string; anything else is "no network_id" and the write keeps the old payload.
 *
 * @param {object[]} records `rest/user` rows
 * @param {string} mac normalized MAC
 * @returns {string|null}
 */
export function resolveClientNetworkId(records, mac) {
	const wanted = normalizeMac(mac);
	if (!wanted) return null;
	const record = records.find((row) => normalizeMac(row?.mac) === wanted);
	return typeof record?.network_id === "string" && record.network_id !== "" ? record.network_id : null;
}
