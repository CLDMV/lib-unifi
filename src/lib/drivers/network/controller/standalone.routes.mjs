/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/network/controller/standalone.routes.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T20:45:33-08:00 (1797137133)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The Network controller driver for a standalone controller: the legacy routes whose rows say `surface: "standalone"`
 * — the RADIUS account collection and the admins list behind it. On a UniFi OS console these collections are served by the console
 * drivers instead (radius: the 7.4 split, admins: the console-level read).
 */

import { AOW, RECORDED_NETWORK, UNIFIED, refused, OLDER_NETWORK, LEGACY, legacy, routes } from "../../row.mjs";

export default routes(
	{ name: "standalone", app: "network", api: "controller", surface: "standalone", versions: { min: null, max: null } },
	[
		// radius users
		legacy({
			id: "radius.users.list@legacy:rest-account",
			op: "radius.users.list",
			family: "radius:account",
			method: "GET",
			path: "api/s/{site}/rest/account",
			surface: "standalone",
			confidence: "doc",
			sources: [`${UNIFIED}:63`, AOW],
			verified: false,
			compat: [LEGACY("legacy", "radius_list")]
		}),
		legacy({
			id: "radius.users.create@legacy:rest-account",
			op: "radius.users.create",
			family: "radius:account",
			method: "POST",
			path: "api/s/{site}/rest/account",
			surface: "standalone",
			batch: true,
			confidence: "doc",
			sources: [`${AOW} create_radius_account (one object per request; unifi-cli sent an array)`],
			verified: false,
			compat: [LEGACY("legacy", "radius_add")]
		}),
		legacy({
			id: "radius.users.update@legacy:rest-account-id",
			op: "radius.users.update",
			family: "radius:account",
			method: "PUT",
			path: "api/s/{site}/rest/account/{id}",
			surface: "standalone",
			confidence: "doc",
			sources: [UNIFIED, AOW],
			verified: false,
			compat: [LEGACY("legacy", "radius_update")]
		}),
		legacy({
			id: "radius.users.delete@legacy:rest-account-id",
			op: "radius.users.delete",
			family: "radius:account",
			method: "DELETE",
			path: "api/s/{site}/rest/account/{id}",
			surface: "standalone",
			confidence: "cli",
			sources: [UNIFIED],
			verified: false,
			compat: [LEGACY("legacy", "radius_delete")]
		}),
		// admins
		legacy({
			id: "admins.list@legacy:rest-admin",
			op: "admins.list",
			family: "admins:rest",
			method: "GET",
			path: "api/s/{site}/rest/admin",
			surface: "standalone",
			// What the answer can't do without (lib-unifi#63 step 7a): a list at `data` with at least one row that has an `_id`. An empty
			// list stays `empty: "inconclusive"` (see stat-admin).
			valid: { list: "data", row: { _id: "string" } },
			empty: "inconclusive",
			confidence: "guess",
			sources: [`${UNIFIED}:69`],
			verified: false,
			evidence: [refused(404, "view-only", RECORDED_NETWORK), refused(404, "admin", OLDER_NETWORK)],
			compat: [LEGACY("legacy", "admin_list")]
		})
	]
);
