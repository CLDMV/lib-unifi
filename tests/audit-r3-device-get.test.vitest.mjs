/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/audit-r3-device-get.test.vitest.mjs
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

// N-3 / N-2: devices.get passes a string that is neither a MAC nor a known _id through to
// stat/device/{x}, like clients.get; a non-array list answer cannot throw a TypeError.
describe("legacy devices.get pass-through", () => {
	test("an unknown string reaches stat/device/{x} as given", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const device = await unifi.devices.get("ffffffffffffffffffffffff");
		expect(device.port_table[0].port_idx).toBe(1);
		const detail = fetch.calls.find((call) => /\/stat\/device\/[^/]+$/.test(call.pathname));
		expect(detail.pathname.endsWith("/stat/device/ffffffffffffffffffffffff")).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("a list answer that is not an array falls through instead of throwing", async () => {
		const odd = { path: /\/stat\/device$/, body: { meta: { rc: "ok" } } };
		const fetch = mockFetch([odd, ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const device = await unifi.devices.get("b1a2b3c4d5e6f7a8b9c0d1e2");
		expect(device.port_table[0].port_idx).toBe(1);
		const detail = fetch.calls.find((call) => /\/stat\/device\/[^/]+$/.test(call.pathname));
		expect(detail.pathname.endsWith("/stat/device/b1a2b3c4d5e6f7a8b9c0d1e2")).toBe(true);
		await unifi.slothlet.shutdown();
	});
});
