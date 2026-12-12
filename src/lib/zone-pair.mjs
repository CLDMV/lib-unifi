/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/zone-pair.mjs
 *	@Date: 2026-12-12T06:12:34-08:00 (1797084754)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T06:12:34-08:00 (1797084754)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { ValidationError } from "./errors.mjs";

/**
 * @fileoverview The zone pair the firewall policy ordering routes require (`sourceFirewallZoneId` and `destinationFirewallZoneId`, both
 * query parameters of `GET` and `PUT .../firewall/policies/ordering`). A leaf calls `zonePair` before it touches the walk, so a missing or
 * malformed id is refused before anything is sent, the capability probe included.
 */

/** The two required slots, in the order the wire carries them. */
const SLOTS = Object.freeze(["sourceFirewallZoneId", "destinationFirewallZoneId"]);

/**
 * Validates the pair like the library's other id slots: a string that is not empty, blank, `.` or `..`, and that is well-formed Unicode (a lone
 * surrogate would make `encodeURIComponent` throw mid-dispatch, so it is refused here with the same error). Each value is read once.
 * @param {{ sourceFirewallZoneId?: unknown, destinationFirewallZoneId?: unknown }|null|undefined} zones
 * @returns {{ sourceFirewallZoneId: string, destinationFirewallZoneId: string }}
 * @throws {ValidationError} VALIDATION_ID_REQUIRED when either id is missing or not a plain id string
 */
export function zonePair(zones) {
	const pair = {};
	for (const slot of SLOTS) {
		const value = zones !== null && typeof zones === "object" ? zones[slot] : undefined;
		if (typeof value !== "string" || value.trim() === "" || value === "." || value === ".." || !value.isWellFormed()) {
			throw new ValidationError("VALIDATION_ID_REQUIRED", `${slot} is required: the firewall policy ordering is per zone pair`);
		}
		pair[slot] = value;
	}
	return pair;
}
