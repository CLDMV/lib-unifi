/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/firewall/policies/ordering/set.mjs
 *	@Date: 2026-11-28T04:46:07-08:00 (1795869967)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T04:56:04-08:00 (1795870564)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { officialOnlyWrite } from "../../../../lib/crud.mjs";
import { ValidationError } from "../../../../lib/errors.mjs";
import { zonePair } from "../../../../lib/zone-pair.mjs";

/**
 * @fileoverview `firewall.policies.ordering.set(ordering, options)` — reorder the
 * user-defined firewall policies of one zone pair (`{ orderedFirewallPolicyIds: { beforeSystemDefined,
 * afterSystemDefined } }`). The Integration API takes the pair as two required query parameters. Official-only.
 *
 * @param {object} ordering the ordering object, exactly as the Integration API documents it
 * @param {{ sourceFirewallZoneId: string, destinationFirewallZoneId: string, dryRun?: boolean }} options the zone pair (both ids required)
 *   and `dryRun`
 * @returns {Promise<object>} `{ ok: true, capability: "official", response, row, attempts }`, or the
 *   dry-run description `{ dryRun: true, capability: "official", request: { method, url, body }, row, candidates }`
 *   — a dry run sends nothing; its `request.url` carries the query
 * @throws {ValidationError} on a missing body or a missing or malformed zone id (nothing is sent)
 * @throws {CapabilityError} when the official surface is unavailable
 */
export default async function run(ordering, options = {}) {
	if (ordering === null || typeof ordering !== "object" || Array.isArray(ordering)) {
		throw new ValidationError("VALIDATION_BODY", "the ordering object must be exactly as the Integration API documents it");
	}
	const pair = zonePair(options);
	return officialOnlyWrite("firewall.policies.ordering.set", { ...pair, body: ordering }, options);
}
