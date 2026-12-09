/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/audit-r2-path-colon.test.vitest.mjs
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

import { resolveEndpoint } from "../src/lib/endpoints.mjs";
import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };

// N-5: ":" is a legal path character and cannot traverse; community clients send MACs raw.
describe("path ids keep ':' unencoded", () => {
	test("resolveEndpoint keeps ':' and still encodes everything else", () => {
		expect(resolveEndpoint("network", "legacy", "client_detail", { site: "default", id: "00:00:5e:00:53:0b" })).toBe(
			"api/s/default/stat/user/00:00:5e:00:53:0b"
		);
		expect(resolveEndpoint("network", "legacy", "client_detail", { site: "default", id: "a/b?c=d#e" })).toBe(
			"api/s/default/stat/user/a%2Fb%3Fc%3Dd%23e"
		);
	});

	test("traversal is still refused", () => {
		expect(() => resolveEndpoint("network", "legacy", "client_detail", { site: "default", id: ".." })).toThrow(/refuses/);
		expect(resolveEndpoint("network", "legacy", "client_detail", { site: "default", id: "..:/x" })).toBe(
			"api/s/default/stat/user/..:%2Fx"
		);
	});

	test("clients.get sends the MAC with raw colons", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.clients.get("00:00:5E:00:53:0B");
		const call = fetch.calls.find((entry) => entry.pathname.includes("/stat/user/"));
		expect(call.pathname.endsWith("/stat/user/00:00:5e:00:53:0b")).toBe(true);
		await unifi.slothlet.shutdown();
	});
});
