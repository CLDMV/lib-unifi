/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/audit-r4-radius-batch.test.vitest.mjs
 *	@Date: 2026-12-09T10:30:00-08:00 (1796841000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T10:30:00-08:00 (1796841000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const STANDALONE = { login: "legacy", sysinfo: null, sites: false };
const ROWS = [
	{ name: "device-auth-1", x_password: "doc-radius-pass-1", vlan: 20 },
	{ name: "device-auth-2", x_password: "doc-radius-pass-2", vlan: 30 },
	{ name: "device-auth-3", x_password: "doc-radius-pass-3", vlan: 40 }
];
const accountPosts = (fetch) => fetch.calls.filter((call) => call.method === "POST" && call.pathname.endsWith("/rest/account"));

// Round 4, M-1: on the standalone legacy surface rest/account takes one object per request, so a
// batch create sends one POST per row, in order (origin/dev accepted a batch there).
describe("radius.users.create on the standalone legacy surface sends one POST per row", () => {
	test("a three-row create sends three single-object POSTs in order and reports per-row results", async () => {
		const fetch = mockFetch(legacyRoutes(STANDALONE));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const caps = await unifi.capabilities();
		expect(caps.endpointVersion).toBe("legacy");
		const result = await unifi.radius.users.create(ROWS);
		const posts = accountPosts(fetch);
		expect(posts.map((call) => JSON.parse(call.body))).toEqual(ROWS);
		expect(result).toMatchObject({ ok: true, capability: "legacy" });
		expect(result.results.map((entry) => entry.index)).toEqual([0, 1, 2]);
		await unifi.slothlet.shutdown();
	});

	test("a dry run answers every request it would send and sends nothing", async () => {
		const fetch = mockFetch(legacyRoutes(STANDALONE));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		const before = fetch.calls.length;
		const plan = await unifi.radius.users.create(ROWS, { dryRun: true });
		expect(plan).toMatchObject({ dryRun: true, capability: "legacy" });
		expect(plan.requests).toHaveLength(3);
		expect(plan.requests.map((request) => request.body)).toEqual(ROWS);
		expect(plan.requests.every((request) => request.method === "POST" && request.url.endsWith("/rest/account"))).toBe(true);
		expect(fetch.calls.length).toBe(before);
		await unifi.slothlet.shutdown();
	});

	test("a failure partway throws a BatchError naming the created rows and the failed one; later rows are not sent", async () => {
		const failing = {
			method: "POST",
			path: /\/rest\/account$/,
			status: 400,
			body: { meta: { rc: "error", msg: "api.err.Invalid" }, data: [] },
			match: ({ init }) => JSON.parse(init.body).name === "device-auth-2"
		};
		const fetch = mockFetch([failing, ...legacyRoutes(STANDALONE)]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		const err = await unifi.radius.users.create(ROWS).catch((caught) => caught);
		expect(err).toMatchObject({
			code: "BATCH_PARTIAL",
			failedIndex: 1,
			total: 3,
			// Index, name and the controller's _id only: the created-row answers echo x_password.
			created: [{ index: 0, name: "device-auth-1", _id: "r1a2b3c4d5e6f7a8b9c0d1e2" }],
			cause: expect.objectContaining({ code: "API_ERROR", status: 400 })
		});
		expect(JSON.stringify(err)).not.toContain("doc-radius-pass-");
		expect(accountPosts(fetch).map((call) => JSON.parse(call.body).name)).toEqual(["device-auth-1", "device-auth-2"]);
		await unifi.slothlet.shutdown();
	});

	test("a failure on the first row rethrows the plain error (nothing was created)", async () => {
		const failing = {
			method: "POST",
			path: /\/rest\/account$/,
			status: 400,
			body: { meta: { rc: "error", msg: "api.err.Invalid" }, data: [] }
		};
		const fetch = mockFetch([failing, ...legacyRoutes(STANDALONE)]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await expect(unifi.radius.users.create(ROWS)).rejects.toMatchObject({ code: "API_ERROR" });
		expect(accountPosts(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("unifi_os_v1 and unifi_os_v2 keep one array POST for a batch", async () => {
		for (const [options, suffix] of [
			[{ sysinfo: "sysinfo-7.3" }, "/rest/radiususer"],
			[{}, "/radius/users/batch_add"]
		]) {
			const fetch = mockFetch(legacyRoutes(options));
			const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
			await unifi.capabilities();
			await unifi.radius.users.create(ROWS);
			const posts = fetch.calls.filter((call) => call.method === "POST" && call.pathname.endsWith(suffix));
			expect(posts).toHaveLength(1);
			expect(JSON.parse(posts[0].body)).toEqual(ROWS);
			await unifi.slothlet.shutdown();
		}
	});
});

// N-1: a single object is wrapped as [obj] on the UniFi OS surfaces (as unifi-cli sends), and sent
// as the object on the standalone surface. N-2: the _id/id check also runs on the standalone surface.
describe("radius.users.update bodies and the _id check per surface", () => {
	const ID = "r1a2b3c4d5e6f7a8b9c0d1e2";
	const ROW = { _id: ID, name: "device-auth-1", x_password: "doc-radius-pass-1" };

	test.each([
		["unifi_os_v2", {}, "/radius/users/batch_update", [ROW]],
		["unifi_os_v1", { sysinfo: "sysinfo-7.3" }, `/rest/radiususer/${ID}`, [ROW]],
		["legacy", STANDALONE, `/rest/account/${ID}`, ROW]
	])("a single object on %s", async (_name, options, suffix, expected) => {
		const fetch = mockFetch(legacyRoutes(options));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		await unifi.radius.users.update(ID, ROW);
		const put = fetch.calls.find((call) => call.method === "PUT" && call.pathname.endsWith(suffix));
		expect(JSON.parse(put.body)).toEqual(expected);
		await unifi.slothlet.shutdown();
	});

	test("the standalone surface refuses a row whose _id differs from the id argument", async () => {
		const fetch = mockFetch(legacyRoutes(STANDALONE));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		const before = fetch.calls.length;
		await expect(unifi.radius.users.update(ID, { ...ROW, _id: "r9999999999999999999999" })).rejects.toMatchObject({
			code: "VALIDATION_BODY"
		});
		expect(fetch.calls.length).toBe(before);
		await unifi.slothlet.shutdown();
	});
});
