/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/audit-meta-rc.test.vitest.mjs
 *	@Date: 2026-11-28T04:52:01-08:00 (1795870321)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T04:56:08-08:00 (1795870568)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };

// Audit of the ported legacy surface (lib-unifi#3). Sources: the Art-of-WiFi
// UniFi API client (rest/account takes one object per request; a response whose
// meta.rc is "error" is a failure whatever the HTTP status; stat/user takes the
// lowercased MAC).

describe("a 200 answer whose meta.rc is error is a failure", () => {
	test("a legacy read throws ApiError carrying meta.msg", async () => {
		const failing = { path: /\/rest\/portconf$/, status: 200, body: { meta: { rc: "error", msg: "api.err.Invalid" }, data: [] } };
		const fetch = mockFetch([failing, ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await expect(unifi.switching.ports.list()).rejects.toMatchObject({ code: "API_ERROR", controllerCode: "api.err.Invalid" });
		await unifi.slothlet.shutdown();
	});

	test("a legacy write throws instead of answering ok", async () => {
		const failing = {
			method: "PUT",
			path: /\/rest\/user\/[^/]+$/,
			status: 200,
			body: { meta: { rc: "error", msg: "api.err.Invalid" }, data: [] }
		};
		const fetch = mockFetch([failing, ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await expect(unifi.clients.fixed.ip.set("00:00:5e:00:53:01", "192.0.2.50")).rejects.toMatchObject({ code: "API_ERROR" });
		await unifi.slothlet.shutdown();
	});
});
