/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/network/integration/9.0.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T19:24:34-08:00 (1797132274)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The 9.0 driver's functions, keyed by route id: the reader of each route that has one, and the body builder of each
 * write. The field readers and body shapes they use are the shared leaf helpers in `normalize/` (DESIGN-63 step 3 moved the per-route
 * readers here; the shared helpers stay where every driver and leaf imports them). The data check of step 7a and the `valid`/`known`
 * fields of the design's example join later; this file holds today's functions, moved as they are.
 *
 * The table's import graph carries no file of this folder but the `.routes.mjs` ones — `rows/handlers.mjs` looks these functions up
 * outside the credential closures, and the table the closures read holds none.
 */

import { officialClientFromRow } from "../../../normalize/client.mjs";
import { officialForwardPolicyBody, officialPolicyFromRow } from "../../../normalize/dns-record.mjs";
import { officialNetworkUpdateBody } from "../../../normalize/network.mjs";
import { officialSiteFromRow } from "../../../normalize/site.mjs";

export default Object.freeze({
	"sites.list@official:sites": { read: officialSiteFromRow },
	"clients.list@official:clients": { read: officialClientFromRow },
	"dns.records.list@official:dns-policies": { read: officialPolicyFromRow },
	// The official network update reads the stored network first, then sends the network as read with only the DHCP DNS override
	// and/or the search domain replaced.
	"networks.update@official:networks-id": {
		build: async ({ vars, input, read }) => officialNetworkUpdateBody(await read("networks.get", { id: vars.id }), input)
	},
	"dns.forward.create@official:dns-policies": { build: ({ input }) => officialForwardPolicyBody(input) },
	"dns.forward.update@official:dns-policies-id": { build: ({ input }) => officialForwardPolicyBody(input) }
});
