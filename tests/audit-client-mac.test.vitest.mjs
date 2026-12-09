/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/audit-client-mac.test.vitest.mjs
 *	@Date: 2026-11-28T04:52:01-08:00 (1795870321)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T04:56:08-08:00 (1795870568)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };

// Audit of the ported legacy surface (lib-unifi#3). Sources: the Art-of-WiFi
// UniFi API client (rest/account takes one object per request; a response whose
// meta.rc is "error" is a failure whatever the HTTP status; stat/user takes the
// lowercased MAC).

describe("clients.get on the legacy path addresses stat/user by the lowercased MAC", () => {
	test("an upper-case, padded MAC reaches the wire lowercased", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.clients.get(" 00:00:5E:00:53:0B ");
		const call = fetch.calls.find((entry) => entry.pathname.includes("/stat/user/"));
		expect(call.pathname.endsWith("/stat/user/00%3A00%3A5e%3A00%3A53%3A0b")).toBe(true);
		await unifi.slothlet.shutdown();
	});
});
