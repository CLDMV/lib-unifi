/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/audit-r2-v2-error.test.vitest.mjs
 *	@Date: 2026-12-09T08:30:00-08:00 (1796833800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T08:30:00-08:00 (1796833800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };

// N-3: the v2 API reports some failures as a 2xx body carrying errorCode (Art-of-WiFi treats a
// /v2/api/ body with errorCode as a failure).
describe("a v2 2xx answer carrying errorCode is a failure", () => {
	test("admins.list throws ApiError with the errorCode", async () => {
		const failing = { path: /\/v2\/api\/site\/default\/user$/, body: { errorCode: 400, message: "api.err.Invalid" } };
		const fetch = mockFetch([failing, ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await expect(unifi.admins.list()).rejects.toMatchObject({ code: "API_ERROR", status: 200, controllerCode: "400" });
		await unifi.slothlet.shutdown();
	});

	test("a non-v2 body with an errorCode field is not treated as a failure", async () => {
		const odd = { path: /\/rest\/portconf$/, body: { errorCode: 1, meta: { rc: "ok" }, data: [] } };
		const fetch = mockFetch([odd, ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		expect(await unifi.switching.ports.list()).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});
