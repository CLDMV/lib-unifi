/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/protect/base.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T20:21:02-08:00 (1797135662)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The base driver's functions: the readers, body builders and data check of the routes its
 * `base.routes.mjs` file holds. DESIGN-63 step 1 moves only the route data; these functions move here in its steps 3 to 7, one
 * landing per step. The Protect prefix and the bootstrap path are here already (lib-unifi#63 step 6). The table's import graph carries
 * no file of this folder but the `.routes.mjs` ones — the property the credential closures rely on.
 */

/**
 * The Protect driver's own facts (lib-unifi#63 step 6): where the Protect application is served on a UniFi OS console, and the path its
 * bootstrap check asks for. The probe's closure asks for them by name; nothing else uses either.
 */

/** Where the Protect application is served on a UniFi OS console. */
export const PROTECT_PREFIX = "/proxy/protect/";

/** The Protect bootstrap check's fixed path, under the Protect prefix on a console and the session's own prefix on a standalone controller. */
export const BOOTSTRAP_PATH = "api/bootstrap";
