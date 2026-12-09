/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/audit-r3-error-code.test.vitest.mjs
 *	@Date: 2026-12-09T09:30:00-08:00 (1796837400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T09:30:00-08:00 (1796837400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };

// N-5: errorCode is tested for presence (Art-of-WiFi isset), so errorCode 0 is a failure too.
describe("a v2 2xx answer with errorCode 0 is a failure", () => {
	test("admins.list throws ApiError", async () => {
		const failing = { path: /\/v2\/api\/site\/default\/user$/, body: { errorCode: 0, message: "api.err.Invalid" } };
		const fetch = mockFetch([failing, ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await expect(unifi.admins.list()).rejects.toMatchObject({ code: "API_ERROR", controllerCode: "0" });
		await unifi.slothlet.shutdown();
	});
});
