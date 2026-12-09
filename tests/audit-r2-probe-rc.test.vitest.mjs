/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/audit-r2-probe-rc.test.vitest.mjs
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

// S-3: the capability probe sees a 2xx {meta:{rc:"error"}} answer as "not served".
describe("the probe treats a 2xx rc error answer as not served", () => {
	test("static-dns answering rc error yields dns.records none", async () => {
		const failing = { path: /\/static-dns$/, body: { meta: { rc: "error", msg: "api.err.Invalid" }, data: [] } };
		const fetch = mockFetch([failing, ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const caps = await unifi.capabilities();
		expect(caps.dns).toMatchObject({ records: "none", forward: "none" });
		expect(caps.networks).toBe("legacy");
		await unifi.slothlet.shutdown();
	});

	test("rest/networkconf answering rc error yields networks none", async () => {
		const failing = { path: /\/rest\/networkconf$/, body: { meta: { rc: "error", msg: "api.err.Invalid" }, data: [] } };
		const fetch = mockFetch([failing, ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const caps = await unifi.capabilities();
		expect(caps.networks).toBe("none");
		expect(caps.clients).toBe("legacy");
		await unifi.slothlet.shutdown();
	});
});
