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
 * @fileoverview The console-pre-7.4 driver's functions: the readers, body builders and data check of the routes its
 * `console-pre-7.4.routes.mjs` file holds. DESIGN-63 step 1 moves only the route data; these functions move here in its steps 3 to 7, one
 * landing per step. Until then this driver holds no functions, and the table's import graph carries no file of this folder but the
 * `.routes.mjs` ones — the property the credential closures rely on.
 */
