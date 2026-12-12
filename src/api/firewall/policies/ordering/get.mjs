/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/firewall/policies/ordering/get.mjs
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

import { officialOnlyGet } from "../../../../lib/crud.mjs";
import { zonePair } from "../../../../lib/zone-pair.mjs";

/**
 * @fileoverview `firewall.policies.ordering.get(zones)` — the user-defined firewall
 * policies' evaluation order for one zone pair (`{ orderedFirewallPolicyIds: { beforeSystemDefined,
 * afterSystemDefined } }`). The Integration API takes the pair as two required query parameters. Official-only.
 *
 * @param {{ sourceFirewallZoneId: string, destinationFirewallZoneId: string }} zones the zone pair, both ids required
 * @returns {Promise<object>} the ordering as the API answers it
 * @throws {ValidationError} on a missing or malformed zone id (nothing is sent)
 * @throws {CapabilityError} when the official surface is unavailable
 */
export default async function get(zones) {
	const pair = zonePair(zones);
	return officialOnlyGet("firewall.policies.ordering.get", pair);
}
