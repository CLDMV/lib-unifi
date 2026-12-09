/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/audit-r2-write-ok.test.vitest.mjs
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

// S-2: a legacy write that returns always reports ok: true — a failure (non-2xx, or a 2xx
// whose meta.rc is "error") throws an ApiError instead.
describe("a returned legacy write reports ok: true", () => {
	test("clients.fixed.ip.set: a 2xx answer with no meta", async () => {
		const put = { method: "PUT", path: /\/rest\/user\/[^/]+$/, body: {} };
		const fetch = mockFetch([put, ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const result = await unifi.clients.fixed.ip.set("00:00:5e:00:53:01", "192.0.2.10");
		expect(result.ok).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("networks.update (legacy): a 2xx answer with no meta", async () => {
		const put = { method: "PUT", path: /\/rest\/networkconf\/[^/]+$/, body: {} };
		const fetch = mockFetch([put, ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const result = await unifi.networks.update("66666666777748888999000000000000", { dns: ["192.0.2.53"] });
		expect(result).toMatchObject({ ok: true, capability: "legacy" });
		await unifi.slothlet.shutdown();
	});

	test("radius.users.delete: an empty 2xx body and an rc ok body both answer ok: true", async () => {
		for (const body of ["", { meta: { rc: "ok" }, data: [] }]) {
			const del = { method: "DELETE", path: /\/radius\/users\/[^/]+$/, body };
			const fetch = mockFetch([del, ...legacyRoutes()]);
			const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
			const result = await unifi.radius.users.delete("r1a2b3c4d5e6f7a8b9c0d1e2");
			expect(result.ok).toBe(true);
			await unifi.slothlet.shutdown();
		}
	});

	test("a 2xx rc error write throws instead of answering ok: false", async () => {
		const put = { method: "PUT", path: /\/rest\/networkconf\/[^/]+$/, body: { meta: { rc: "error", msg: "api.err.Invalid" }, data: [] } };
		const fetch = mockFetch([put, ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await expect(unifi.networks.update("66666666777748888999000000000000", { dns: ["192.0.2.53"] })).rejects.toMatchObject({
			code: "API_ERROR",
			status: 200,
			controllerCode: "api.err.Invalid"
		});
		await unifi.slothlet.shutdown();
	});
});
