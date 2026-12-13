/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/ip-lane.mjs
 *	@Date: 2026-12-09T17:49:27-08:00 (1796867367)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T19:50:44-08:00 (1797133844)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Which API carries an address write. Setting a device's or a client's address is a write; the documented
 * Integration API has none today (no published version, 9.0.99 through 11.1.61, carries one), so every write runs on the
 * legacy controller API. The capability report says so per write (`caps.ip.device`, `caps.ip.client`: `"official"`,
 * `"legacy"` or `"none"`), and `via` (`"auto"` | `"official"` | `"legacy"`) lets the caller override.
 *
 * Official support is a table decision, never a probe (a write cannot be probed read-only): `OFFICIAL_IP_SINCE` names, per
 * write, the first Network application version whose Integration API carries it, and stays `null` until one does. The fact lives
 * with the Network drivers' facts (`drivers/network/facts.mjs`, lib-unifi#63 step 4) and is re-exported here; the moment a version
 * publishes one, the fact gets the version and the library gets the route; nothing else changes. (The official network
 * `dhcpConfiguration`, set with `PUT networks`, 10.0.162 and later, has no static leases, reservations or MAC to IP mappings in any version
 * 9.0.99 to 11.1.61, so it is not an address write either.)
 */

import { CapabilityError, ValidationError } from "./errors.mjs";
import { hasLegacySession } from "./legacy-session.mjs";
import { OFFICIAL_IP_SINCE } from "./drivers/network/facts.mjs";

export { OFFICIAL_IP_SINCE };
const VIAS = new Set(["auto", "official", "legacy"]);

/**
 * Reads `via`.
 * @param {unknown} value
 * @returns {"auto"|"official"|"legacy"}
 * @throws {ValidationError} VALIDATION_VIA
 */
export function readVia(value) {
	if (value === undefined) return "auto";
	if (typeof value !== "string" || !VIAS.has(value)) {
		throw new ValidationError("VALIDATION_VIA", `via must be "auto", "official" or "legacy", got ${JSON.stringify(value)}`);
	}
	return value;
}

/** True when the dotted numeric `version` is at or above `floor`; an unreadable version is never at or above. */
function versionAtLeast(version, floor) {
	const parse = (text) => (typeof text === "string" && /^\d+(\.\d+)*$/.test(text) ? text.split(".").map(Number) : null);
	const have = parse(version);
	const want = parse(floor);
	if (!have || !want) return false;
	for (let i = 0; i < Math.max(have.length, want.length); i++) {
		const a = have[i] ?? 0;
		const b = want[i] ?? 0;
		if (a !== b) return a > b;
	}
	return true;
}

/**
 * The capability report's `ip` block.
 * @param {{ official: boolean, applicationVersion: string|null, legacyLogin?: boolean, endpointVersion?: string|null, fixedIp: string }} report
 * @param {{ device: string|null, client: string|null }} [since] the official table (injectable for tests)
 * @returns {{ device: "official"|"legacy"|"none", client: "official"|"legacy"|"none" }}
 */
export function ipCapabilities(report, since = OFFICIAL_IP_SINCE) {
	const official = (kind) => report.official === true && since[kind] !== null && versionAtLeast(report.applicationVersion, since[kind]);
	return {
		device: official("device") ? "official" : hasLegacySession(report, true) ? "legacy" : "none",
		client: official("client") ? "official" : report.fixedIp === "legacy" ? "legacy" : "none"
	};
}

/**
 * Picks the lane for one write.
 * @param {"device"|"client"} kind
 * @param {{ ip?: { device?: string, client?: string } }} caps the capability report
 * @param {"auto"|"official"|"legacy"} via
 * @returns {"official"|"legacy"} `"legacy"` is also answered when the report says `"none"`: the legacy gate then refuses with its own CapabilityError and hint
 * @throws {CapabilityError} CAPABILITY_UNAVAILABLE for `via: "official"` when the report does not say official
 */
export function resolveLane(kind, caps, via) {
	const reported = caps?.ip?.[kind];
	if (via === "official" && reported !== "official") {
		throw new CapabilityError(
			"CAPABILITY_UNAVAILABLE",
			`the documented Integration API does not carry the ${kind} address write on this controller`,
			{
				capability: "devices.ip",
				hint: 'no published Integration API version sets a device or client address; use via: "legacy" (or the default, "auto")'
			}
		);
	}
	if (via === "legacy") return "legacy";
	return reported === "official" ? "official" : "legacy";
}

/**
 * `resolveLane` for a write this library version can only send on the legacy lane (every address write today: the leaves have no official
 * route). A report that says `"official"` is therefore a CapabilityError, for `via: "auto"` as well as `"official"`, not a fallback to legacy:
 * filling `OFFICIAL_IP_SINCE` without adding the route to the leaf turns `"auto"` into this throw. Add the route and switch the leaf back to
 * `resolveLane` in the same change.
 * @param {"device"|"client"} kind
 * @param {{ ip?: { device?: string, client?: string } }} caps the capability report
 * @param {"auto"|"official"|"legacy"} via
 * @returns {"legacy"}
 * @throws {CapabilityError} CAPABILITY_UNAVAILABLE for `via: "official"` without official support, or when the report says official but no route exists here
 */
export function resolveWritableLane(kind, caps, via) {
	const lane = resolveLane(kind, caps, via);
	if (lane === "official") {
		throw new CapabilityError("CAPABILITY_UNAVAILABLE", `this library version has no official route for setting a ${kind} address`, {
			capability: "devices.ip",
			hint: 'pass via: "legacy" to write through the legacy controller API'
		});
	}
	return lane;
}
