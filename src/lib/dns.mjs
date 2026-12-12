/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/dns.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:00:00-08:00 (1796889600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { CapabilityError } from "./errors.mjs";
import { noSurface } from "./crud.mjs";

/**
 * @fileoverview The DNS leaves' own refusals, in the words they have always used. A walk that could try no row at all (the probe found no
 * usable lane for the collection) gives the leaf this refusal instead of its own generic one, and nothing is sent.
 */

/**
 * The refusal of a DNS record read when neither lane can serve it.
 * @returns {CapabilityError}
 */
export function recordsUnavailable() {
	return noSurface(
		"dns.records",
		"no DNS record surface: neither the official Integration API nor the legacy static-DNS collection answered the probe"
	);
}

/**
 * The refusal of a Forward Domain write when the probe found no forward store.
 * @returns {CapabilityError}
 */
export function forwardUnavailable() {
	return new CapabilityError(
		"CAPABILITY_UNAVAILABLE",
		"the probe found no Forward Domain capability: neither the official dns/policies collection nor a 9.x legacy static-DNS store answered",
		{
			capability: "dns.forward",
			hint: "the Forward Domain record type needs a 9.x (or later) Network application; the console update is a step for the operator"
		}
	);
}

/**
 * The refusal of `dns.forward.list` when the probe could not read a Forward Domain store: an empty list would say "there are no rules",
 * which nobody knows. `reason` tells "couldn't read" (`dns-unread`, `version-unread`) from "not supported by this version"
 * (`version-too-old`).
 * @param {string|null} reason why the probe's Forward Domain verdict is "none" (`dns-unread`, `version-unread`, `version-too-old`), or null when the legacy probe never ran
 * @returns {CapabilityError}
 */
export function forwardListUnavailable(reason) {
	if (reason === "version-too-old") {
		return new CapabilityError(
			"CAPABILITY_UNAVAILABLE",
			"the Network version the probe read is older than the 9 the Forward Domain record type needs",
			{
				capability: "dns.forward",
				reason,
				hint: "the console update is a step for the operator"
			}
		);
	}
	if (reason === "version-unread") {
		return new CapabilityError(
			"CAPABILITY_UNAVAILABLE",
			"the probe could not read a Network version, and Forward Domain needs 9 or later, so it does not know whether the store has rules",
			{
				capability: "dns.forward",
				reason,
				hint: "if the controller changed since the probe ran, call capabilities({ refresh: true }) to probe again"
			}
		);
	}
	return new CapabilityError(
		"CAPABILITY_UNAVAILABLE",
		"the probe could not read the site's DNS store, so it does not know whether Forward Domain rules exist",
		{
			capability: "dns.forward",
			reason: "dns-unread",
			hint: "if the controller changed since the probe ran, call capabilities({ refresh: true }) to probe again"
		}
	);
}
