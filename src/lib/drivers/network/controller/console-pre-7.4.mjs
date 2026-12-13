/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/network/controller/console-pre-7.4.mjs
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
 * @fileoverview The console-pre-7.4 driver's functions, keyed by route id: the body builder of each write. The field readers and body
 * shapes they use are the shared leaf helpers in `normalize/` (DESIGN-63 step 3 moved the per-route readers here; the shared helpers
 * stay where every driver and leaf imports them). The data check of step 7a and the `valid`/`known` fields of the design's example
 * join later; this file holds today's functions, moved as they are.
 *
 * The table's import graph carries no file of this folder but the `.routes.mjs` ones — `rows/handlers.mjs` looks these functions up
 * outside the credential closures, and the table the closures read holds none.
 */

import { radiusArrayBody, sameId } from "../../../normalize/radius.mjs";

export default Object.freeze({
	"radius.users.create@legacy:rest-radiususer": { build: ({ input }) => radiusArrayBody(input) },
	"radius.users.update@legacy:rest-radiususer-id": { build: ({ vars, input }) => sameId(radiusArrayBody(input), vars.id) }
});
