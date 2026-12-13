/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/network/controller/base.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T19:24:33-08:00 (1797132273)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The base driver's functions, keyed by route id: the reader of each route that has one, and the body builder of each
 * write. The field readers and body shapes they use are the shared leaf helpers in `normalize/` (DESIGN-63 step 3 moved the per-route
 * readers here; the shared helpers stay where every driver and leaf imports them). The data check of step 7a and the `valid`/`known`
 * fields of the design's example join later; this file holds today's functions, moved as they are.
 *
 * The table's import graph carries no file of this folder but the `.routes.mjs` ones — `rows/handlers.mjs` looks these functions up
 * outside the credential closures, and the table the closures read holds none.
 */

import { legacyClientFromStaRow } from "../../../normalize/client.mjs";
import { legacyForwardBody, legacyStaticDnsFromRow } from "../../../normalize/dns-record.mjs";
import { legacyNetworkFromRow, legacyNetworkUpdateBody } from "../../../normalize/network.mjs";
import { fixedIpBody } from "../../../normalize/fixed-ip.mjs";
import { legacySiteFromRow } from "../../../normalize/site.mjs";

export default Object.freeze({
	"sites.list@legacy:stat-sites": { read: legacySiteFromRow },
	"networks.list@legacy:rest-networkconf": { read: legacyNetworkFromRow },
	"clients.list@legacy:stat-sta": { read: legacyClientFromStaRow },
	// A partial body is accepted: only the DNS servers and/or the search domain change.
	"networks.update@legacy:rest-networkconf-id": { build: ({ input }) => legacyNetworkUpdateBody(input) },
	"dns.records.list@legacy:rest-static-dns": { read: legacyStaticDnsFromRow },
	"dns.forward.create@legacy:rest-static-dns": { build: ({ input }) => legacyForwardBody(input) },
	"dns.forward.update@legacy:rest-static-dns-id": { build: ({ input }) => legacyForwardBody(input) },
	// The body depends on the payload form being sent (`with-network-id` first, then `without-network-id`, #34).
	"clients.fixed.ip.set@legacy:rest-user-id": { build: ({ input, form }) => fixedIpBody(input, form) },
	// A read that is a POST: the site's admin list is asked for with the `get-admins` command (Art-of-WiFi `list_admins`).
	"admins.list@legacy:cmd-sitemgr": { build: () => ({ cmd: "get-admins" }) }
});
