/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/enrich/rules.mjs
 *	@Date: 2026-12-10T06:27:35-08:00 (1796912855)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T06:27:35-08:00 (1796912855)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The pure derivations of the enrichment layer (CLDMV/lib-unifi#31): each takes plain values and returns the derived
 * value, or `undefined` when the row does not say (the caller then leaves the key out). Nothing here sends a request or reads the clock
 * on its own.
 *
 * What counts as a derivation: a field computed from a different field, from another lane's vocabulary, or from another read. A field
 * taken from the lane's own field of the same meaning is normalisation, and stays in `src/lib/normalize/`.
 */

import { networkByAddress, parseCidr } from "../normalize/network.mjs";

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const compareNullable = (a, b) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : compare(a, b));

/** A device counts as online when it was last seen less than this many seconds ago (the fallback for a row with no `state`). */
export const LAST_SEEN_WINDOW_SEC = 600;

/**
 * A client's hostname: the one it has, else the row's own `name`.
 * @param {string|null|undefined} current the normalised hostname
 * @param {object|undefined} raw the lane's raw row
 * @returns {string|null}
 */
export function hostnameOf(current, raw) {
	if (current !== null && current !== undefined) return current;
	return typeof raw?.name === "string" && raw.name.trim() !== "" ? raw.name : null;
}

/**
 * A legacy client's `type`, from `is_wired`.
 * @param {object|undefined} raw the legacy raw row
 * @returns {"wired"|"wireless"|undefined}
 */
export function legacyTypeOf(raw) {
	if (raw?.is_wired === true) return "wired";
	if (raw?.is_wired === false) return "wireless";
	return undefined;
}

/**
 * Whether a client is wired. Each lane has one declared field and it alone decides: the official normalised `type`, the legacy
 * `is_wired`.
 * @param {"official"|"legacy"} lane
 * @param {object} row the normalised client
 * @param {object|undefined} raw the lane's raw row
 * @returns {boolean|undefined}
 */
export function isWiredOf(lane, row, raw) {
	if (lane === "official") {
		if (row?.type === "wired") return true;
		if (row?.type === "wireless") return false;
		return undefined;
	}
	return typeof raw?.is_wired === "boolean" ? raw.is_wired : undefined;
}

/**
 * Networks ready for placement: each with its parsed subnet, ordered by name then id so that a tie between equal prefixes is decided the
 * same way every time.
 * @param {{ id: string|null, name: string|null, vlan?: number|null, cidr: string|null }[]} networks normalised networks
 * @returns {{ id: string|null, name: string|null, vlan: number|null, cidr: string|null, parsed: object|null }[]}
 */
export function prepareNetworks(networks) {
	return networks
		.map((network) => ({
			id: network.id ?? null,
			name: network.name ?? null,
			vlan: Number.isInteger(network.vlan) ? network.vlan : null,
			cidr: network.cidr ?? null,
			parsed: parseCidr(network.cidr)
		}))
		.sort((a, b) => compareNullable(a.name, b.name) || compareNullable(a.id, b.id));
}

/**
 * Places an address on the most specific network that holds it.
 * @param {ReturnType<typeof prepareNetworks>} networks
 * @param {string|null|undefined} ip
 * @returns {{ id: string|null, name: string|null }|null} null for no address, a non-IPv4 address or no match
 */
export function placeOnNetwork(networks, ip) {
	const found = networkByAddress(networks, typeof ip === "string" ? ip : null);
	return found ? { id: found.id, name: found.name } : null;
}

/**
 * Whether a network serves DHCP. Legacy: `dhcpd_enabled`. Official: the normalised `dhcp.mode`, where `SERVER` is on and `RELAY` is not.
 * Only `SERVER` is a recorded value: the `RELAY` mapping is UNVERIFIED, and any other mode is left unsaid.
 * @param {"official"|"legacy"} lane
 * @param {object} row the normalised network
 * @param {object|undefined} raw the lane's raw row
 * @returns {boolean|undefined}
 */
export function dhcpEnabledOf(lane, row, raw) {
	if (lane === "legacy") return typeof raw?.dhcpd_enabled === "boolean" ? raw.dhcpd_enabled : undefined;
	const mode = row?.dhcp?.mode;
	if (mode === "SERVER") return true;
	if (mode === "RELAY") return false;
	return undefined;
}

/**
 * Whether the device is up from its `state`: legacy number 1, official `ONLINE` (any case); null when the row has no state.
 * @param {object} row
 * @returns {boolean|null}
 */
export function readOnline(row) {
	if (typeof row.state === "number") return row.state === 1;
	if (typeof row.state === "string") return row.state.toUpperCase() === "ONLINE";
	return null;
}

/**
 * Whether a device is online: its `state` when it has one, else a finite numeric `last_seen` (epoch seconds) within the last 600 seconds, the
 * rule unifi-cli used. The fallback depends on the clock, so the clock is an argument.
 * @param {object} row the device row
 * @param {number} nowMs the current time in milliseconds
 * @returns {boolean|undefined} undefined when the row has neither a state nor a numeric `last_seen`
 */
export function onlineOf(row, nowMs) {
	const fromState = readOnline(row);
	if (fromState !== null) return fromState;
	if (Number.isFinite(row.last_seen)) return Math.floor(nowMs / 1000) - row.last_seen < LAST_SEEN_WINDOW_SEC;
	return undefined;
}
