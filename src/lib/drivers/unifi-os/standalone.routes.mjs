/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/unifi-os/standalone.routes.mjs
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
 * @fileoverview The UniFi OS standalone driver's route data: the login and detection routes a standalone Network controller
 * serves. One route overrides the driver's default range (any version): `detect.info@legacy:api-info` has no known range
 * (`network: null`, never range-matched) and is not ready.
 */

import { legacy, routes } from "../row.mjs";

export default routes({ name: "standalone", app: "unifi-os", api: null, surface: "standalone", versions: { min: null, max: null } }, [
	legacy({
		id: "session.login@legacy:standalone",
		op: "session.login",
		family: "session",
		kind: "action",
		method: "POST",
		path: "/api/login",
		prefix: "origin-root",
		surface: "standalone",
		confidence: "doc",
		sources: ["unifi-cli lib/api/login.mjs:150-200", "Art-of-WiFi UniFi-API-client"],
		verified: false
	}),
	legacy({
		id: "detect.status@legacy:status",
		op: "detect.status",
		family: "detect",
		method: "GET",
		path: "/status",
		prefix: "origin-root",
		surface: "standalone",
		confidence: "doc",
		sources: ["unpoller/unifi types.go (APIStatusPath, ServerStatus)", "Art-of-WiFi UniFi-API-client Client.php (stat_status)"],
		verified: false
	}),
	legacy({
		id: "detect.info@legacy:api-info",
		op: "detect.info",
		family: "detect",
		method: "GET",
		path: "/api/info",
		prefix: "origin-root",
		surface: "standalone",
		network: null,
		confidence: "cli",
		sources: ["unifi-cli lib/api/controller.mjs:198-245 (dead code)"],
		verified: false,
		ready: false,
		blockedBy: "needs a standalone capture first"
	})
]);
