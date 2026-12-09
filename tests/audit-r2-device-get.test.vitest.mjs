/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/audit-r2-device-get.test.vitest.mjs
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

// M-2: Art-of-WiFi addresses the legacy device read by the lowercased, trimmed MAC (v1.1.80
// `stat/device/<mac>`; master `stat/device` with a `macs` payload). No source addresses it by _id.
describe("legacy devices.get addresses stat/device/{mac}", () => {
	test("a padded upper-case MAC reaches the wire lowercased, colons kept", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const device = await unifi.devices.get(" 00:00:5E:00:53:0A ");
		expect(device.port_table[0].port_idx).toBe(1);
		const detail = fetch.calls.find((call) => /\/stat\/device\/[^/]+$/.test(call.pathname));
		expect(detail.pathname.endsWith("/stat/device/00:00:5e:00:53:0a")).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("a 24-hex _id is resolved to its MAC through the devices.list rows", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const device = await unifi.devices.get("b1a2b3c4d5e6f7a8b9c0d1e2");
		expect(device.port_table[0].port_idx).toBe(1);
		const detail = fetch.calls.find((call) => /\/stat\/device\/[^/]+$/.test(call.pathname));
		expect(detail.pathname.endsWith("/stat/device/00:00:5e:00:53:0a")).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("an _id no row matches answers null and sends no detail request", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		expect(await unifi.devices.get("ffffffffffffffffffffffff")).toBeNull();
		expect(fetch.calls.some((call) => /\/stat\/device\/[^/]+$/.test(call.pathname))).toBe(false);
		await unifi.slothlet.shutdown();
	});
});
