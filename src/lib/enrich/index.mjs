/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/enrich/index.mjs
 *	@Date: 2026-12-10T06:27:35-08:00 (1796912855)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T18:30:12-08:00 (1797042612)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The enrichment layer's entry points (CLDMV/lib-unifi#31, #42, #43): the derived fields the read leaves add after the
 * walk has answered. A normalizer reads only its lane's own fields; what is computed from a different field, from another lane's
 * vocabulary or from another read lives here.
 *
 * Enrichment is on unless `createUnifi({ enrich: false })` or the call's `{ enrich: false }` turns it off, and off sends no extra request.
 * It runs only in `clients.list`, `networks.list`, `devices.list` and `topology.build` (the MAC fill), never inside the walk, a row
 * handler or a write builder, so a write never sees an enriched object and the capability probe never enriches.
 *
 * Every function returns new objects: a row the caller holds, or one a cache holds, is never mutated. A derived value fills a field that
 * is empty; it never replaces one the row has. A base-shape field (`mac`, `hostname`, `network`, `networkId`) keeps its key and is null
 * when it cannot be derived; an enrichment-only key (`type` on a legacy row, `isWired`, `dhcp.enabled`, a device's `online`) is left out.
 */

import { composedSettings } from "../crud.mjs";
import { ValidationError } from "../errors.mjs";
import { isIpv4 } from "../ipv4.mjs";
import { normalizeMac } from "../normalize/client.mjs";
import { rawOf } from "./raw.mjs";
import { dhcpEnabledOf, hostnameOf, isWiredOf, legacyTypeOf, onlineOf, placeOnNetwork } from "./rules.mjs";
import { macsFor, networksFor, snapshot } from "./sources.mjs";

/** What each enriched leaf adds, as `capabilities().enrich.leaves` reports it. */
export const ENRICHED_FIELDS = Object.freeze({
	"clients.list": Object.freeze(["mac", "hostname", "type", "isWired", "networkId", "network"]),
	"networks.list": Object.freeze(["dhcp.enabled"]),
	"devices.list": Object.freeze(["online"]),
	"topology.build": Object.freeze(["clients.macAddress"])
});

/**
 * Checks a call's `enrich` option.
 * @param {{ enrich?: unknown }|null|undefined} options
 * @returns {boolean|undefined} the call's choice, or undefined when it gave none
 * @throws {ValidationError} VALIDATION_ENRICH_INVALID for anything but a boolean or undefined
 */
export function readEnrichOption(options) {
	const given = options?.enrich;
	if (given !== undefined && typeof given !== "boolean") {
		throw new ValidationError("VALIDATION_ENRICH_INVALID", "enrich must be true or false");
	}
	return given;
}

/**
 * Whether this call enriches: the call's boolean when given, else the instance's setting (on by default).
 * @param {{ enrich?: unknown }|null|undefined} options
 * @returns {boolean}
 * @throws {ValidationError} VALIDATION_ENRICH_INVALID
 */
export function enrichEnabled(options) {
	return readEnrichOption(options) ?? composedSettings().enrich !== false;
}

/**
 * Derives the client fields: the MAC from the detail (official lane), the hostname, the legacy `type`, `isWired`, and the network by the
 * client's address (only for a row that names no network).
 * @param {object[]} rows normalised clients, all from one lane
 * @param {{ lane: "official"|"legacy" }} options
 * @returns {Promise<object[]>} new rows
 */
export async function enrichClients(rows, { lane }) {
	const needMac = lane === "official" ? rows.filter((row) => row.mac === null && typeof row.id === "string" && row.id !== "") : [];
	const macs = needMac.length > 0 ? await macsFor(needMac.map((row) => row.id)) : new Map();
	const needPlace = rows.some((row) => row.networkId == null && row.network == null && isIpv4(row.ip));
	const networks = needPlace ? await networksFor(lane) : null;
	return rows.map((row) => {
		const raw = rawOf(row);
		const out = { ...row };
		if (out.mac === null && macs.has(out.id)) out.mac = macs.get(out.id);
		if (out.hostname === null) out.hostname = hostnameOf(null, raw);
		if (lane === "legacy" && !("type" in out)) {
			const type = legacyTypeOf(raw);
			if (type !== undefined) out.type = type;
		}
		if (!("isWired" in out)) {
			const wired = isWiredOf(lane, out, raw);
			if (wired !== undefined) out.isWired = wired;
		}
		if (networks !== null && out.networkId == null && out.network == null) {
			const placed = placeOnNetwork(networks, out.ip);
			if (placed) {
				out.networkId = placed.id;
				out.network = placed.name;
			}
		}
		return out;
	});
}

/**
 * Derives `dhcp.enabled` on each network.
 * @param {object[]} rows normalised networks, all from one lane
 * @param {{ lane: "official"|"legacy" }} options
 * @returns {object[]} new rows (and a new `dhcp` object where a value was added)
 */
export function enrichNetworks(rows, { lane }) {
	return rows.map((row) => {
		const enabled = dhcpEnabledOf(lane, row, rawOf(row));
		if (enabled === undefined || !row.dhcp || typeof row.dhcp !== "object" || "enabled" in row.dhcp) return row;
		return { ...row, dhcp: { ...row.dhcp, enabled } };
	});
}

/**
 * Derives `online` on each device row.
 * @param {object[]} rows device rows as the walk answered them
 * @param {{ now?: () => number }} [options] the clock, in milliseconds (the `last_seen` fallback reads it)
 * @returns {object[]} new rows where a value was added
 */
export function enrichDevices(rows, { now = Date.now } = {}) {
	const at = now();
	return rows.map((row) => {
		if (!row || typeof row !== "object" || "online" in row) return row;
		const online = onlineOf(row, at);
		return online === undefined ? row : { ...row, online };
	});
}

/**
 * Fills the `macAddress` an official client row lacks, from the client's detail. Used by `topology.build` on the rows it read itself.
 * @param {object[]} rows official client rows as the Integration API sent them
 * @returns {Promise<object[]>} new rows where a MAC was found
 */
export async function fillClientMacs(rows) {
	const need = rows.filter((row) => row && normalizeMac(row.macAddress) === null && typeof row.id === "string" && row.id !== "");
	if (need.length === 0) return rows;
	const macs = await macsFor(need.map((row) => row.id));
	return rows.map((row) =>
		row && normalizeMac(row.macAddress) === null && macs.has(row.id) ? { ...row, macAddress: macs.get(row.id) } : row
	);
}

/**
 * The `enrich` block of `capabilities()`: whether enrichment is on for the instance, what each leaf adds, and how the extra reads went.
 * Counts, statuses and error codes only.
 * @param {boolean} [enrich] the composed setting, when the caller already read it
 * @returns {{ enabled: boolean, leaves: object, sources: object }}
 */
export function enrichReport(enrich = composedSettings().enrich) {
	return {
		enabled: enrich !== false,
		leaves: Object.fromEntries(Object.entries(ENRICHED_FIELDS).map(([leaf, fields]) => [leaf, [...fields]])),
		sources: snapshot()
	};
}
