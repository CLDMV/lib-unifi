/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/network/controller/console-pre-7.4.routes.mjs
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
 * @fileoverview The Network controller driver for a UniFi OS console before Network 7.4: the RADIUS collection under
 * `rest/radiususer`, which the 7.4 console replaced with the v2 routes (see `console-7.4`). No public source documents
 * `rest/radiususer`; the range's ceiling is unifi-cli's undocumented split.
 */

import { UNIFIED, LEGACY, legacy, routes } from "../../row.mjs";

export default routes(
	{ name: "console-pre-7.4", app: "network", api: "controller", surface: "unifi-os", versions: { min: null, max: "7.4" } },
	[
		legacy({
			id: "radius.users.list@legacy:rest-radiususer",
			op: "radius.users.list",
			family: "radius:radiususer",
			method: "GET",
			path: "api/s/{site}/rest/radiususer",
			surface: "unifi-os",
			network: { min: null, max: "7.4" },
			confidence: "cli",
			sources: [`${UNIFIED}:53 (no public source documents rest/radiususer)`],
			verified: false,
			compat: [LEGACY("unifi_os_v1", "radius_list")]
		}),
		legacy({
			id: "radius.users.create@legacy:rest-radiususer",
			op: "radius.users.create",
			family: "radius:radiususer",
			method: "POST",
			path: "api/s/{site}/rest/radiususer",
			surface: "unifi-os",
			network: { min: null, max: "7.4" },
			confidence: "cli",
			sources: [`${UNIFIED} (array body unverified)`],
			verified: false,
			compat: [LEGACY("unifi_os_v1", "radius_add")]
		}),
		legacy({
			id: "radius.users.update@legacy:rest-radiususer-id",
			op: "radius.users.update",
			family: "radius:radiususer",
			method: "PUT",
			path: "api/s/{site}/rest/radiususer/{id}",
			surface: "unifi-os",
			network: { min: null, max: "7.4" },
			confidence: "cli",
			sources: [UNIFIED],
			verified: false,
			compat: [LEGACY("unifi_os_v1", "radius_update")]
		}),
		legacy({
			id: "radius.users.delete@legacy:rest-radiususer-id",
			op: "radius.users.delete",
			family: "radius:radiususer",
			method: "DELETE",
			path: "api/s/{site}/rest/radiususer/{id}",
			surface: "unifi-os",
			network: { min: null, max: "7.4" },
			confidence: "cli",
			sources: [UNIFIED],
			verified: false,
			compat: [LEGACY("unifi_os_v1", "radius_delete")]
		})
	]
);
