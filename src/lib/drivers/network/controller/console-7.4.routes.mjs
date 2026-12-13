/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/network/controller/console-7.4.routes.mjs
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
 * @fileoverview The Network controller driver from Network 7.4: the RADIUS v2 routes the console gained there, and the v2 admins
 * routes of the same floor. `radius.users.list` is the only RADIUS row a recording has seen answer (`rec` is not claimed: the
 * evidence is a real console's answer, cited on the row). The admins rows are unverified — the list sibling was refused on 10 or
 * later.
 */

import { UNIFIED, RECORDED_NETWORK, answered, refused, OLDER_NETWORK, compatOf, legacy, routes } from "../../row.mjs";

export default routes(
	{ name: "console-7.4", app: "network", api: "controller", surface: "unifi-os", versions: { min: "7.4", max: null } },
	[
		legacy({
			id: "radius.users.list@legacy:v2-radius-users",
			op: "radius.users.list",
			family: "radius:v2",
			method: "GET",
			path: "v2/api/site/{site}/radius/users",
			surface: "unifi-os",
			network: { min: "7.4", max: null },
			confidence: "cli",
			sources: [`${UNIFIED}:31 (the 7.4 split; no release note pins it)`],
			verified: true,
			evidence: [answered(null, RECORDED_NETWORK)],
			compat: [compatOf("network", "unifi_os_v2", "radius_list")]
		}),
		legacy({
			id: "radius.users.create@legacy:v2-batch-add",
			op: "radius.users.create",
			family: "radius:v2",
			method: "POST",
			path: "v2/api/site/{site}/radius/users/batch_add",
			surface: "unifi-os",
			network: { min: "7.4", max: null },
			confidence: "cli",
			sources: [UNIFIED],
			verified: false,
			compat: [compatOf("network", "unifi_os_v2", "radius_add")]
		}),
		legacy({
			id: "radius.users.update@legacy:v2-batch-update",
			op: "radius.users.update",
			family: "radius:v2",
			method: "PUT",
			path: "v2/api/site/{site}/radius/users/batch_update",
			surface: "unifi-os",
			network: { min: "7.4", max: null },
			confidence: "cli",
			sources: [UNIFIED],
			verified: false,
			compat: [compatOf("network", "unifi_os_v2", "radius_update")]
		}),
		legacy({
			id: "radius.users.delete@legacy:v2-radius-users-id",
			op: "radius.users.delete",
			family: "radius:v2",
			method: "DELETE",
			path: "v2/api/site/{site}/radius/users/{id}",
			surface: "unifi-os",
			network: { min: "7.4", max: null },
			confidence: "cli",
			sources: [UNIFIED],
			verified: false,
			compat: [compatOf("network", "unifi_os_v2", "radius_delete")]
		}),
		legacy({
			id: "admins.list@legacy:v2-user",
			op: "admins.list",
			family: "admins:v2",
			method: "GET",
			path: "v2/api/site/{site}/user",
			surface: "unifi-os",
			network: { min: "7.4", max: null },
			// What the answer can't do without (lib-unifi#63 step 7a): a list at `data` with at least one row that has an `_id`. An empty
			// list stays `empty: "inconclusive"` (see stat-admin).
			valid: { list: "data", row: { _id: "string" } },
			empty: "inconclusive",
			confidence: "guess",
			sources: [`${UNIFIED}:39 (no task calls it; the 7.4 floor is unifi-cli's undocumented split)`],
			verified: false,
			evidence: [refused(404, "view-only", RECORDED_NETWORK), refused(404, "admin", OLDER_NETWORK)],
			compat: [compatOf("network", "unifi_os_v2", "admin_list")]
		}),
		legacy({
			id: "admins.get@legacy:v2-user-id",
			op: "admins.get",
			family: "admins:v2",
			method: "GET",
			path: "v2/api/site/{site}/user/{id}",
			surface: "unifi-os",
			network: { min: "7.4", max: null },
			confidence: "guess",
			sources: [`${UNIFIED}:40 (the list sibling was refused on 10 or later)`],
			verified: false,
			compat: [compatOf("network", "unifi_os_v2", "admin_detail")]
		})
	]
);
