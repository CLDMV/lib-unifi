/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/unifi-os/console.routes.mjs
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
 * @fileoverview The UniFi OS console driver's route data: the login and the detection routes a UniFi OS console serves (the
 * start page, the system-info and control reads, the application answers of lib-unifi#59). The shared answer rules these routes
 * are read with are the driver's functions in `./console.mjs` — the first UniFi OS driver, placed here before DESIGN-63 step 1.
 *
 * Two routes override the driver's default range (any version): `session.login@legacy:body-token` and
 * `detect.info@legacy:proxy-api-info` have no known range (`network: null`, never range-matched) and are not ready. One overrides
 * the driver's surface: `detect.root@legacy:origin-root` is the root page of either kind, so its row says `surface: "any"`.
 */

import { REC, RECORDED_NETWORK, SEEN, PROBE_SCRIPT, answered, seen, legacy, routes } from "../row.mjs";

export default routes({ name: "console", app: "unifi-os", api: null, surface: "unifi-os", versions: { min: null, max: null } }, [
	legacy({
		id: "session.login@legacy:unifi-os",
		op: "session.login",
		family: "session",
		kind: "action",
		method: "POST",
		path: "/api/auth/login",
		prefix: "origin-root",
		surface: "unifi-os",
		confidence: "rec",
		sources: [REC, "community clients"],
		verified: true,
		evidence: [answered(null, RECORDED_NETWORK)]
	}),
	legacy({
		id: "session.login@legacy:body-token",
		op: "session.login",
		family: "session",
		kind: "action",
		method: "POST",
		path: "/api/auth/login",
		prefix: "origin-root",
		surface: "unifi-os",
		network: null,
		confidence: "cli",
		sources: [`${PROBE_SCRIPT}:181-182 (access_token in the login body as the TOKEN cookie)`],
		verified: false,
		ready: false,
		blockedBy: "lib-unifi#39"
	}),
	// `identifyController` runs before `createUnifi`, with no credential: the root and status routes below are for the record only,
	// nothing walks them. (The probe's own `/status` read, with the session, sends the `detect.status@legacy:status` row on a standalone
	// controller and the `detect.status@legacy:proxy-status` row below on a UniFi OS console.)
	legacy({
		id: "detect.root@legacy:origin-root",
		op: "detect.root",
		family: "detect",
		method: "GET",
		path: "/",
		prefix: "origin-root",
		confidence: "doc",
		sources: [
			"Kane610/aiounifi connectivity.py (check_unifi_os)",
			"unpoller/unifi unifi.go (checkNewStyleAPI)",
			"Art-of-WiFi UniFi-API-client Client.php (login)"
		],
		verified: false
	}),
	// The probe's last Network version source, sent through the legacy closure once a session exists (`detect.status` is a reserved route:
	// the session's prefix picks this row's path or the one above).
	legacy({
		id: "detect.status@legacy:proxy-status",
		op: "detect.status",
		family: "detect",
		method: "GET",
		path: "/proxy/network/status",
		prefix: "origin-root",
		surface: "unifi-os",
		confidence: "doc",
		sources: ["unpoller/unifi types.go (APIStatusPath, ServerStatus)", "Art-of-WiFi UniFi-API-client Client.php (stat_status)"],
		verified: false
	}),
	legacy({
		id: "detect.host@legacy:proxy-network",
		op: "detect.host",
		family: "detect",
		method: "GET",
		path: "/proxy/network/api",
		prefix: "origin-root",
		surface: "unifi-os",
		confidence: "rec",
		sources: ["unifi-cli", SEEN],
		verified: false,
		evidence: [seen("denied", 401), seen("refused", 200)]
	}),
	legacy({
		id: "detect.host@legacy:proxy-protect",
		op: "detect.host",
		family: "detect",
		method: "GET",
		path: "/proxy/protect/api",
		prefix: "origin-root",
		surface: "unifi-os",
		confidence: "rec",
		sources: ["unifi-cli", SEEN],
		verified: false,
		evidence: [seen("denied", 401), seen("refused", 200)]
	}),
	// The console's system-info answer and the control (`identifyController`'s last request and the shared rules' control, lib-unifi#59 and
	// #61): read with no credential and no session, like `detect.root` above — for the record, nothing walks them.
	legacy({
		id: "detect.system@legacy:api-system",
		op: "detect.system",
		family: "detect",
		method: "GET",
		path: "/api/system",
		prefix: "origin-root",
		surface: "unifi-os",
		confidence: "rec",
		sources: [SEEN],
		verified: true,
		evidence: [seen("answered", 200)]
	}),
	// The start page is the answer the control wants, so it is `answered` here — while on the `detect.host` app rows the same page is the
	// not-found answer, recorded `refused` there.
	legacy({
		id: "detect.control@legacy:proxy-no-such-app",
		op: "detect.control",
		family: "detect",
		method: "GET",
		path: "/proxy/no-such-app/api",
		prefix: "origin-root",
		surface: "unifi-os",
		confidence: "rec",
		sources: [SEEN],
		verified: true,
		evidence: [seen("answered", 200)]
	}),
	legacy({
		id: "detect.info@legacy:proxy-api-info",
		op: "detect.info",
		family: "detect",
		method: "GET",
		path: "/proxy/network/api/info",
		prefix: "origin-root",
		surface: "unifi-os",
		network: null,
		confidence: "cli",
		sources: ["unifi-cli lib/api/controller.mjs:198-245 (dead code)"],
		verified: false,
		ready: false,
		blockedBy: "needs a standalone capture first"
	})
]);
