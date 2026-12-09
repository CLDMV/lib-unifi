/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/audit-r3-client-id.test.vitest.mjs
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

// N-1: an empty-string user_id falls back to _id, as unifi-cli's `c.user_id || c._id` does.
describe("clients.fixed.ip.set: an empty user_id falls back to _id", () => {
	test("the stat/sta fallback uses _id", async () => {
		const staRow = { _id: "aaaaaaaaaaaaaaaaaaaaaaaa", user_id: "", mac: "00:00:5e:00:53:07", ip: "192.0.2.77" };
		const sta = { path: /\/stat\/sta$/, body: { meta: { rc: "ok" }, data: [staRow] } };
		const fetch = mockFetch([sta, ...legacyRoutes({ userRecords: false })]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const plan = await unifi.clients.fixed.ip.set("00:00:5e:00:53:07", "192.0.2.70", { dryRun: true });
		expect(plan.id).toBe("aaaaaaaaaaaaaaaaaaaaaaaa");
		await unifi.slothlet.shutdown();
	});
});
