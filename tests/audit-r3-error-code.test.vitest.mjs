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
	test("admins.list: a v2 2xx errorCode 0 body is a refusal of the v2 row, and the walk goes on to the next row", async () => {
		const failing = { path: /\/v2\/api\/site\/default\/user$/, body: { errorCode: 0, message: "api.err.Invalid" } };
		const fetch = mockFetch([failing, ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		expect(await unifi.admins.list()).toHaveLength(1);
		const [first] = (await unifi.capabilities()).operations["admins.list"].attempts;
		expect(first).toMatchObject({ row: "admins.list@legacy:v2-user", status: 200, outcome: "refused", errorCode: "API_ERROR" });
		await unifi.slothlet.shutdown();
	});
});
