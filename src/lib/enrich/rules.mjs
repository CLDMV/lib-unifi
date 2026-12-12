/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/enrich/rules.mjs
 *	@Date: 2026-12-10T06:27:35-08:00 (1796912855)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T22:43:12-08:00 (1797057792)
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

/** The row's own `state`: legacy number 1, official `ONLINE` (any case); null when it is neither. Any other value of either type is offline. */
function stateOnline(value) {
	if (typeof value === "number") return value === 1;
	if (typeof value === "string") return value.toUpperCase() === "ONLINE";
	return null;
}

/**
 * The ucore block's `device_state` (UNVERIFIED: unifi-cli read it; no recording has shown it): number 1, or `ONLINE` / `CONNECTED` (any
 * case), is online; number 0, or `OFFLINE` / `DISCONNECTED`, is offline. Any other value says nothing (null), never offline.
 */
function deviceStateOnline(value) {
	if (typeof value === "number") return value === 1 ? true : value === 0 ? false : null;
	if (typeof value !== "string") return null;
	const lowered = value.trim().toLowerCase();
	if (lowered === "online" || lowered === "connected") return true;
	if (lowered === "offline" || lowered === "disconnected") return false;
	return null;
}

/**
 * Whether a device is online, from the first of these that answers (UNVERIFIED after the first two: unifi-cli read them; no recording has
 * shown them), in this one order for `devices.list` and `topology.build`:
 * 1. `state`: legacy number 1, official `ONLINE` (any case); any other value is offline.
 * 2. a finite numeric `last_seen` (epoch seconds) less than 600 seconds old, the rule unifi-cli used; it depends on the clock, so the clock
 *    is an argument, and without one this step is skipped.
 * 3. `status`: `connected` (any case) is online (CLDMV/lib-unifi#36). Any other value says nothing.
 * 4. the ucore block's `device_state` (CLDMV/lib-unifi#37); a value that is not recognised says nothing.
 * @param {object} row the device row
 * @param {number|null} nowMs the current time in milliseconds, or null to leave `last_seen` out
 * @param {{ maxFutureSec?: number }} [options] `maxFutureSec`: a `last_seen` more than this many seconds after `nowMs` is not a time the controller could have written and says nothing (default: no limit, so a future `last_seen` reads as recent)
 * @returns {boolean|null} null when no step answers
 */
export function onlineAt(row, nowMs, options = {}) {
	const fromState = stateOnline(row.state);
	if (fromState !== null) return fromState;
	if (nowMs !== null && Number.isFinite(row.last_seen)) {
		const nowSec = Math.floor(nowMs / 1000);
		const limit = options.maxFutureSec;
		if (limit === undefined || row.last_seen - nowSec <= limit) return nowSec - row.last_seen < LAST_SEEN_WINDOW_SEC;
	}
	if (typeof row.status === "string" && row.status.trim().toLowerCase() === "connected") return true;
	const ucore = row.unifi_device_info_from_ucore;
	return ucore && typeof ucore === "object" ? deviceStateOnline(ucore.device_state) : null;
}

/**
 * Whether the device is up with no clock: `state`, then `status`, then the ucore `device_state` (see `onlineAt`); null when none answers.
 * @param {object} row
 * @returns {boolean|null}
 */
export function readOnline(row) {
	return onlineAt(row, null);
}

/**
 * `devices.list`'s `online`: `onlineAt` with the clock, and `undefined` when nothing answers.
 * @param {object} row the device row
 * @param {number} nowMs the current time in milliseconds
 * @returns {boolean|undefined}
 */
export function onlineOf(row, nowMs) {
	return onlineAt(row, nowMs) ?? undefined;
}
