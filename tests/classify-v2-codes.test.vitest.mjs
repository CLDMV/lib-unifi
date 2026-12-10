/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/classify-v2-codes.test.vitest.mjs
 *	@Date: 2026-12-10T03:00:00-08:00 (1796900400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T03:00:00-08:00 (1796900400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview lib-unifi#33 stage 9, round 2. (M1) A `/v2/api/` body carries the controller's code in `code` next to a numeric `errorCode`.
 * A permission or session code in it (`api.err.NoPermission`, `api.err.LoginRequired`), or an `errorCode` of 401 or 403, is the controller
 * judging the session, not the route, so the walk stops there on a 2xx and on a 400 alike: on a read, and on a write that would otherwise be
 * sent again to another collection. An `errorCode` of 401 gets the one re-login and replay an HTTP 401 gets. (M2) On a row whose empty
 * answer is inconclusive, any 2xx body that is not a list (`{}`, an error object) counts as empty and is never the answer.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const ADMINS = fixture("legacy/admins");
const ID = "r1a2b3c4d5e6f7a8b9c0d1e2";
const V10 = { sysinfo: "sysinfo-10", admins: false };

const V2_LIST = /\/proxy\/network\/v2\/api\/site\/default\/user$/;
const STAT = /\/proxy\/network\/api\/stat\/admin$/;
const SITEMGR = /\/proxy\/network\/api\/s\/default\/cmd\/sitemgr$/;
const V2_UPDATE = /\/v2\/api\/site\/default\/radius\/users\/batch_update$/;
const REST_UPDATE = /\/rest\/(radiususer|account)\/[^/]+$/;

const calls = (fetch, method, path) => fetch.calls.filter((c) => c.method === method && path.test(c.pathname));
const logins = (fetch) => fetch.calls.filter((c) => c.method === "POST" && c.pathname === "/api/auth/login");

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

async function open(options, routes = []) {
	const fetch = mockFetch([...routes, ...legacyRoutes(options)]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	await unifi.capabilities();
	return { unifi, fetch };
}

const DENIED_BODIES = [
	["a 2xx body with errorCode 403 and the permission code", 200, { errorCode: 403, code: "api.err.NoPermission", message: "no" }],
	["a 2xx body with the permission code and a non-numeric errorCode", 200, { errorCode: "x", code: "api.err.NoPermission" }],
	["a 2xx body with errorCode 403 and no code", 200, { errorCode: 403, message: "no" }],
	["an HTTP 400 carrying the permission code", 400, { code: "api.err.NoPermission", message: "no" }],
	["an HTTP 400 with a v2 errorCode of 403", 400, { errorCode: 403, message: "no" }]
];

describe("M1: admins.list stops on a v2 permission or session answer", () => {
	for (const [name, status, body] of DENIED_BODIES) {
		test(`${name} is the answer: stat/admin is never asked`, async () => {
			const { unifi, fetch } = await open(V10, [
				{ method: "GET", path: STAT, body: ADMINS },
				{ method: "GET", path: V2_LIST, status, body }
			]);
			const error = await unifi.admins.list().catch((caught) => caught);
			expect(error).toMatchObject({ code: "API_ERROR" });
			expect(error.attempts.map((a) => a.outcome)).toEqual(["terminal"]);
			expect(calls(fetch, "GET", STAT)).toHaveLength(0);
			await unifi.slothlet.shutdown();
		});
	}

	test("a 2xx body with errorCode 401 logs in once more and replays; a second one stops the walk", async () => {
		const expired = { method: "GET", path: V2_LIST, status: 200, body: { errorCode: 401, code: "api.err.LoginRequired" } };
		const { unifi, fetch } = await open(V10, [{ method: "GET", path: STAT, body: ADMINS }, expired]);
		const before = logins(fetch).length;
		await expect(unifi.admins.list()).rejects.toMatchObject({ code: "API_ERROR" });
		expect(logins(fetch).length - before).toBe(1);
		expect(calls(fetch, "GET", V2_LIST)).toHaveLength(2);
		expect(calls(fetch, "GET", STAT)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a 2xx v2 body with a refusal-shaped errorCode still walks on", async () => {
		const { unifi } = await open(V10, [
			{ method: "GET", path: STAT, body: ADMINS },
			{ method: "GET", path: V2_LIST, status: 200, body: { errorCode: 400, message: "api.err.Invalid" } }
		]);
		expect(await unifi.admins.list()).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});
});

describe("M1: a RADIUS update is not sent again to another collection after a permission answer", () => {
	for (const [name, status, body] of DENIED_BODIES) {
		test(`${name}: one write`, async () => {
			const { unifi, fetch } = await open({}, [{ method: "PUT", path: V2_UPDATE, status, body }]);
			await expect(unifi.radius.users.update(ID, [{ _id: ID, name: "device-auth-1" }])).rejects.toMatchObject({ code: "API_ERROR" });
			expect(calls(fetch, "PUT", V2_UPDATE)).toHaveLength(1);
			expect(calls(fetch, "PUT", REST_UPDATE)).toHaveLength(0);
			await unifi.slothlet.shutdown();
		});
	}
});

describe("M2: a 2xx body that is not a list is never an admins.list answer", () => {
	for (const body of [{}, { error: { code: 1, message: "no" } }]) {
		test(`${JSON.stringify(body)} from stat/admin counts as empty and the walk goes on`, async () => {
			const { unifi } = await open(V10, [
				{ method: "GET", path: V2_LIST, status: 404, body: {} },
				{ method: "GET", path: STAT, body },
				{ method: "POST", path: SITEMGR, body: ADMINS }
			]);
			expect(await unifi.admins.list()).toHaveLength(1);
			expect((await unifi.capabilities()).operations["admins.list"]).toMatchObject({ row: "admins.list@legacy:cmd-sitemgr" });
			await unifi.slothlet.shutdown();
		});
	}

	test("when no row has a list the call is CAPABILITY_UNAVAILABLE, not that object", async () => {
		const { unifi } = await open(V10, [
			{ method: "GET", path: V2_LIST, body: {} },
			{ method: "GET", path: STAT, body: { error: { code: 1 } } },
			{ method: "POST", path: SITEMGR, body: {} }
		]);
		await expect(unifi.admins.list()).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		await unifi.slothlet.shutdown();
	});
});
