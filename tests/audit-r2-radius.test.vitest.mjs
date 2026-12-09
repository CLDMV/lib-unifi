/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/audit-r2-radius.test.vitest.mjs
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

import { radiusUserBody } from "../src/lib/normalize/radius.mjs";
import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };

const ROW = { name: "device-auth-2", x_password: "doc-radius-pass-2" };

// N-6
describe("radiusUserBody", () => {
	test("the standalone legacy endpointVersion takes one object", () => {
		expect(radiusUserBody([ROW], "legacy")).toEqual(ROW);
		expect(radiusUserBody(ROW, "legacy")).toEqual(ROW);
		expect(() => radiusUserBody([ROW, ROW], "legacy")).toThrow(/one row per request/);
	});

	test("the UniFi OS surfaces keep a batch array", () => {
		expect(radiusUserBody(ROW, "unifi_os_v2")).toEqual([ROW]);
		expect(radiusUserBody([ROW], "unifi_os_v1")).toEqual([ROW]);
		expect(radiusUserBody([ROW, ROW], "unifi_os_v1")).toHaveLength(2);
	});
});

describe("radius.users.create validates its rows", () => {
	test.each([[null], [[]], [[null]], [["x"]]])("refuses %j with VALIDATION_BODY and sends nothing", async (bad) => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		const before = fetch.calls.length;
		await expect(unifi.radius.users.create(bad)).rejects.toMatchObject({ code: "VALIDATION_BODY" });
		expect(fetch.calls.length).toBe(before);
		await unifi.slothlet.shutdown();
	});
});

describe("radius.users.update checks the row _id against the id argument", () => {
	test("a row whose _id differs is refused before anything is sent (unifi_os_v1, where the path carries {id})", async () => {
		const fetch = mockFetch(legacyRoutes({ sysinfo: "sysinfo-7.3" }));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		const before = fetch.calls.length;
		await expect(unifi.radius.users.update("r1a2b3c4d5e6f7a8b9c0d1e2", [{ ...ROW, _id: "r9999999999999999999999" }])).rejects.toMatchObject(
			{
				code: "VALIDATION_BODY"
			}
		);
		expect(fetch.calls.length).toBe(before);
		await unifi.slothlet.shutdown();
	});

	test("a row with the matching _id, or none, goes through", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const matching = await unifi.radius.users.update("r1a2b3c4d5e6f7a8b9c0d1e2", [{ ...ROW, _id: "r1a2b3c4d5e6f7a8b9c0d1e2" }]);
		expect(matching.ok).toBe(true);
		const bare = await unifi.radius.users.update("r1a2b3c4d5e6f7a8b9c0d1e2", ROW);
		expect(bare.ok).toBe(true);
		await unifi.slothlet.shutdown();
	});
});
