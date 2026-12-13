/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/network/controller/console-8.2.mjs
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
 * @fileoverview The console-8.2 driver's functions, keyed by route id: the reader of each route that has one, and the body builder of
 * each write. The field readers and body shapes they use are the shared leaf helpers in `normalize/` (DESIGN-63 step 3 moved the
 * per-route readers here; the shared helpers stay where every driver and leaf imports them). The data check of step 7a and the
 * `valid`/`known` fields of the design's example join later; this file holds today's functions, moved as they are.
 *
 * The table's import graph carries no file of this folder but the `.routes.mjs` ones — `rows/handlers.mjs` looks these functions up
 * outside the credential closures, and the table the closures read holds none.
 */

import { legacyForwardBody, legacyStaticDnsFromRow } from "../../../normalize/dns-record.mjs";

export default Object.freeze({
	"dns.records.list@legacy:v2-static-dns": { read: legacyStaticDnsFromRow },
	"dns.forward.create@legacy:v2-static-dns": { build: ({ input }) => legacyForwardBody(input) },
	"dns.forward.update@legacy:v2-static-dns-id": { build: ({ input }) => legacyForwardBody(input) }
});
