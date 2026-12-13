/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/protect/base.routes.mjs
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
 * @fileoverview The Protect driver: the bootstrap check and the seven Protect routes kept for the record (not ready — Protect is
 * served under /proxy/protect/, not the session prefix, so a later version lifts the rows). One driver holds both bootstrap rows,
 * one per kind: `detect.bootstrap@legacy:protect-api-bootstrap` on a UniFi OS console (`surface: "unifi-os"`) and
 * `detect.bootstrap@legacy:bootstrap` on a standalone controller (`surface: "standalone"`), so the driver's own surface is unset
 * and each route carries its own.
 */

import { UNIFIED, compatOf, legacy, routes } from "../row.mjs";

export default routes({ name: "base", app: "protect", api: null, surface: null, versions: null }, [
	// The Protect bootstrap check: a UniFi OS console serves Protect under its own prefix, a standalone controller at the plain path.
	legacy({
		id: "detect.bootstrap@legacy:protect-api-bootstrap",
		op: "detect.bootstrap",
		family: "detect",
		method: "GET",
		path: "/proxy/protect/api/bootstrap",
		prefix: "origin-root",
		surface: "unifi-os",
		confidence: "cli",
		sources: ["unifi-cli", "lib-unifi#57 (Protect is served under /proxy/protect/, not under the Network prefix)"],
		verified: false
	}),
	legacy({
		id: "detect.bootstrap@legacy:bootstrap",
		op: "detect.bootstrap",
		family: "detect",
		method: "GET",
		path: "api/bootstrap",
		surface: "standalone",
		confidence: "cli",
		sources: ["unifi-cli"],
		verified: false
	}),
	...[
		["protect.info@legacy:bootstrap", "protect.info", "GET", "api/bootstrap", "site_info", 19],
		["protect.info@legacy:v2-info", "protect.info", "GET", "v2/api/site/{site}/info", "site_info_v2", 20],
		["protect.camera.patch@legacy:cameras-id", "protect.camera.patch", "PATCH", "api/cameras/{id}", "camera_patch", 21],
		["protect.camera.reboot@legacy:cameras-id-reboot", "protect.camera.reboot", "POST", "api/cameras/{id}/reboot", "camera_reboot", 22],
		[
			"protect.camera.scale.hd@legacy:cameras-id-hd",
			"protect.camera.scale.hd",
			"POST",
			"api/cameras/{id}/resolutionScale/HD",
			"camera_resolution_scale_hd",
			23
		],
		[
			"protect.camera.scale.2k@legacy:cameras-id-2k",
			"protect.camera.scale.2k",
			"POST",
			"api/cameras/{id}/resolutionScale/2K",
			"camera_resolution_scale_2k",
			24
		],
		[
			"protect.camera.scale.4k@legacy:cameras-id-4k",
			"protect.camera.scale.4k",
			"POST",
			"api/cameras/{id}/resolutionScale/4K",
			"camera_resolution_scale_4k",
			25
		]
	].map(([id, op, method, path, key, line]) =>
		legacy({
			id,
			op,
			family: "protect",
			kind: method === "GET" ? "read" : method === "PATCH" ? "update" : "action",
			method,
			path,
			confidence: "cli",
			sources: [`${UNIFIED}:${line}`],
			verified: false,
			ready: false,
			// Protect is served under /proxy/protect/, not the Network session prefix this row defaults to.
			blockedBy:
				"out of scope (Protect, served under /proxy/protect/ rather than the session prefix); kept so a later version lifts the row",
			compat: [compatOf("protect", "unifi_protect_os_v2", key)]
		})
	)
]);
