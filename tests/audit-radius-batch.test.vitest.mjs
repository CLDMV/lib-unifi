/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/audit-radius-batch.test.vitest.mjs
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
const ROW = { name: "device-auth-2", x_password: "doc-radius-pass-2", tunnel_type: 13, tunnel_medium_type: 6, vlan: 30 };

// Audit of the ported legacy surface (lib-unifi#3). Sources: the Art-of-WiFi
// UniFi API client (rest/account takes one object per request; a response whose
// meta.rc is "error" is a failure whatever the HTTP status; stat/user takes the
// lowercased MAC).

describe("radius.users on the standalone legacy surface take one object, not the batch array", () => {
	test("create unwraps a single-row batch to the object rest/account takes", async () => {
		const fetch = mockFetch(legacyRoutes({ sysinfo: null, sites: false }));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const caps = await unifi.capabilities();
		expect(caps.endpointVersion).toBe("legacy");
		await unifi.radius.users.create([ROW]);
		const post = fetch.calls.find((call) => call.method === "POST" && call.pathname.includes("/rest/"));
		expect(post.pathname).toBe("/proxy/network/api/s/default/rest/account");
		expect(JSON.parse(post.body)).toEqual(ROW);
		await unifi.slothlet.shutdown();
	});

	test("create refuses a multi-row batch there instead of sending an array", async () => {
		const fetch = mockFetch(legacyRoutes({ sysinfo: null, sites: false }));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		const before = fetch.calls.length;
		await expect(unifi.radius.users.create([ROW, { ...ROW, name: "device-auth-3" }])).rejects.toMatchObject({
			code: "VALIDATION_BODY"
		});
		expect(fetch.calls.length).toBe(before);
		await unifi.slothlet.shutdown();
	});

	test("update PUTs the object to rest/account/{id}", async () => {
		const fetch = mockFetch(legacyRoutes({ sysinfo: null, sites: false }));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		await unifi.radius.users.update("r1a2b3c4d5e6f7a8b9c0d1e2", [{ _id: "r1a2b3c4d5e6f7a8b9c0d1e2", ...ROW }]);
		const put = fetch.calls.find((call) => call.method === "PUT" && call.pathname.includes("/rest/"));
		expect(put.pathname).toBe("/proxy/network/api/s/default/rest/account/r1a2b3c4d5e6f7a8b9c0d1e2");
		expect(JSON.parse(put.body)).toEqual({ _id: "r1a2b3c4d5e6f7a8b9c0d1e2", ...ROW });
		await unifi.slothlet.shutdown();
	});

	test("the dry-run plan shows the object, and sends nothing", async () => {
		const fetch = mockFetch(legacyRoutes({ sysinfo: null, sites: false }));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		const before = fetch.calls.length;
		const plan = await unifi.radius.users.create([ROW], { dryRun: true });
		expect(plan.request.body).toEqual(ROW);
		expect(fetch.calls.length).toBe(before);
		await unifi.slothlet.shutdown();
	});

	test("the v2 surface keeps the batch array", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		await unifi.radius.users.create([ROW]);
		const post = fetch.calls.find((call) => call.method === "POST" && call.pathname.endsWith("batch_add"));
		expect(JSON.parse(post.body)).toEqual([ROW]);
		await unifi.slothlet.shutdown();
	});
});

// The unifi_os_v1 rest/radiususer path and its array body are UNVERIFIED (no public source) and
// stay as unifi-cli's working lane.
describe("radius.users on unifi_os_v1 keep unifi-cli's rest/radiususer path and array body", () => {
	test("create sends the array to rest/radiususer", async () => {
		const fetch = mockFetch(legacyRoutes({ sysinfo: "sysinfo-7.3" }));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const caps = await unifi.capabilities();
		expect(caps.endpointVersion).toBe("unifi_os_v1");
		await unifi.radius.users.create([ROW]);
		const post = fetch.calls.find((call) => call.method === "POST" && call.pathname.includes("/rest/"));
		expect(post.pathname).toBe("/proxy/network/api/s/default/rest/radiususer");
		expect(JSON.parse(post.body)).toEqual([ROW]);
		await unifi.slothlet.shutdown();
	});

	test("update PUTs the array to rest/radiususer/{id}", async () => {
		const fetch = mockFetch(legacyRoutes({ sysinfo: "sysinfo-7.3" }));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		await unifi.radius.users.update("r1a2b3c4d5e6f7a8b9c0d1e2", [{ _id: "r1a2b3c4d5e6f7a8b9c0d1e2", ...ROW }]);
		const put = fetch.calls.find((call) => call.method === "PUT" && call.pathname.includes("/rest/"));
		expect(put.pathname).toBe("/proxy/network/api/s/default/rest/radiususer/r1a2b3c4d5e6f7a8b9c0d1e2");
		expect(JSON.parse(put.body)).toEqual([{ _id: "r1a2b3c4d5e6f7a8b9c0d1e2", ...ROW }]);
		await unifi.slothlet.shutdown();
	});

	test("a multi-row batch goes through as unifi-cli sends it", async () => {
		const fetch = mockFetch(legacyRoutes({ sysinfo: "sysinfo-7.3" }));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		await unifi.radius.users.create([ROW, { ...ROW, name: "device-auth-3" }]);
		const post = fetch.calls.find((call) => call.method === "POST" && call.pathname.includes("/rest/"));
		expect(JSON.parse(post.body)).toHaveLength(2);
		await unifi.slothlet.shutdown();
	});
});
