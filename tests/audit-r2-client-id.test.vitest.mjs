/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/audit-r2-client-id.test.vitest.mjs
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
const ok = (body = {}) => ({ meta: { rc: "ok" }, data: [], ...body });

// S-1: the stat/sta fallback must name the rest/user record (user_id), as unifi-cli's
// `c.user_id || c._id` mapping does.
describe("clients.fixed.ip.set: the stat/sta fallback id", () => {
	test("uses user_id, not the row _id, when rest/user answers 404", async () => {
		const staRow = { _id: "aaaaaaaaaaaaaaaaaaaaaaaa", user_id: "bbbbbbbbbbbbbbbbbbbbbbbb", mac: "00:00:5e:00:53:07", ip: "192.0.2.77" };
		const sta = { path: /\/stat\/sta$/, body: ok({ data: [staRow] }) };
		const fetch = mockFetch([sta, ...legacyRoutes({ userRecords: false })]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const plan = await unifi.clients.fixed.ip.set("00:00:5e:00:53:07", "192.0.2.70", { dryRun: true });
		expect(plan.id).toBe("bbbbbbbbbbbbbbbbbbbbbbbb");
		expect(plan.request.url).toContain("/rest/user/bbbbbbbbbbbbbbbbbbbbbbbb");
		await unifi.slothlet.shutdown();
	});

	test("falls back to _id when the row has no user_id", async () => {
		const staRow = { _id: "aaaaaaaaaaaaaaaaaaaaaaaa", mac: "00:00:5e:00:53:07", ip: "192.0.2.77" };
		const sta = { path: /\/stat\/sta$/, body: ok({ data: [staRow] }) };
		const fetch = mockFetch([sta, ...legacyRoutes({ userRecords: false })]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const plan = await unifi.clients.fixed.ip.set("00:00:5e:00:53:07", "192.0.2.70", { dryRun: true });
		expect(plan.id).toBe("aaaaaaaaaaaaaaaaaaaaaaaa");
		await unifi.slothlet.shutdown();
	});
});
