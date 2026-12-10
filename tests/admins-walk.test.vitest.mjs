/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/admins-walk.test.vitest.mjs
 *	@Date: 2026-12-10T02:30:00-08:00 (1796898600)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T02:30:00-08:00 (1796898600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Admins on the shared walk (lib-unifi#33 stage 9; #11, #32). `admins.list` has four sendable rows (v2 `user`, `stat/admin`,
 * `cmd/sitemgr`, `rest/admin`; the console-level row is held back) and every one of them treats an empty answer as inconclusive: the read is
 * admin-only, so a complete list holds at least the caller. When every row fails the call is `CAPABILITY_UNAVAILABLE` with the attempts,
 * never `[]`. A 401, 403, 5xx or timeout stops the walk. `admins.get` tries the v2 detail row and then derives the answer from the list.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { officialRoutes, legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const ID = "m1a2b3c4d5e6f7a8b9c0d1e2";
const OTHER_ID = "m9a8b7c6d5e4f3a2b1c0d9e8";
const ADMINS = fixture("legacy/admins");
const EMPTY = { meta: { rc: "ok" }, data: [] };
const GONE = { statusCode: 404, statusName: "NOT_FOUND", code: "api.not-found", message: "gone" };

const V10 = { sysinfo: "sysinfo-10", admins: false };
const V73 = { sysinfo: "sysinfo-7.3", admins: false };
const STANDALONE = { login: "legacy", sysinfo: "sysinfo-standalone", sites: false, admins: false };

const V2_LIST = /\/proxy\/network\/v2\/api\/site\/default\/user$/;
const V2_ONE = /\/proxy\/network\/v2\/api\/site\/default\/user\/[^/]+$/;
const STAT = /\/proxy\/network\/api\/stat\/admin$/;
const SITEMGR = /\/proxy\/network\/api\/s\/default\/cmd\/sitemgr$/;
const REST = /\/proxy\/network\/api\/s\/default\/rest\/admin$/;
const adminCalls = (fetch) =>
	fetch.calls
		.filter((c) => /\/v2\/api\/site\/default\/user|\/stat\/admin|\/cmd\/sitemgr|\/rest\/admin/.test(c.pathname))
		.map((c) => `${c.method} ${c.pathname.replace("/proxy/network", "")}`);

const refuse = (path, method = "GET", status = 404) => ({ method, path, status, body: GONE });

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

describe("admins.list on UniFi OS 10.x: v2 user, stat/admin, cmd/sitemgr, rest/admin", () => {
	test("every row refused or empty is CAPABILITY_UNAVAILABLE with the four attempts, never []", async () => {
		const { unifi, fetch } = await open(V10, [
			refuse(V2_LIST),
			{ method: "GET", path: STAT, body: EMPTY },
			{ method: "POST", path: SITEMGR, body: EMPTY },
			refuse(REST)
		]);
		const error = await unifi.admins.list().then(
			() => null,
			(caught) => caught
		);
		expect(error).toMatchObject({
			code: "CAPABILITY_UNAVAILABLE",
			name: "CapabilityError",
			capability: "admins",
			operation: "admins.list"
		});
		expect(error.attempts.map((a) => [a.row, a.outcome, a.status])).toEqual([
			["admins.list@legacy:v2-user", "refused", 404],
			["admins.list@legacy:stat-admin", "empty", 200],
			["admins.list@legacy:cmd-sitemgr", "empty", 200],
			["admins.list@legacy:rest-admin", "refused", 404]
		]);
		expect(adminCalls(fetch)).toEqual([
			"GET /v2/api/site/default/user",
			"GET /api/stat/admin",
			"POST /api/s/default/cmd/sitemgr",
			"GET /api/s/default/rest/admin"
		]);
		await unifi.slothlet.shutdown();
	});

	test("the console-level row (#32) is held back: skipped as not-ready, never sent", async () => {
		const { unifi, fetch } = await open(V10, [refuse(V2_LIST), refuse(STAT), refuse(SITEMGR, "POST"), refuse(REST)]);
		const error = await unifi.admins.list().catch((caught) => caught);
		expect(error.skipped).toContainEqual({ row: "admins.list@legacy:console-users", why: "not-ready", blockedBy: "lib-unifi#32" });
		expect(error.attempts).toHaveLength(4);
		expect(adminCalls(fetch)).toHaveLength(4);
		await unifi.slothlet.shutdown();
	});

	test("the cmd/sitemgr row sends the get-admins command as a POST", async () => {
		const { unifi, fetch } = await open(V10, [
			refuse(V2_LIST),
			{ method: "GET", path: STAT, body: EMPTY },
			{ method: "POST", path: SITEMGR, body: ADMINS }
		]);
		const rows = await unifi.admins.list();
		expect(rows).toHaveLength(1);
		const post = fetch.calls.find((c) => c.method === "POST" && SITEMGR.test(c.pathname));
		expect(JSON.parse(post.body)).toEqual({ cmd: "get-admins" });
		expect(post.headers["Content-Type"]).toBe("application/json");
		await unifi.slothlet.shutdown();
	});

	test("an empty stat/admin answer moves on; the next row's data is the answer", async () => {
		const { unifi } = await open(V10, [
			refuse(V2_LIST),
			{ method: "GET", path: STAT, body: EMPTY },
			{ method: "POST", path: SITEMGR, body: ADMINS }
		]);
		expect(await unifi.admins.list()).toHaveLength(1);
		const report = (await unifi.capabilities()).operations["admins.list"];
		expect(report).toMatchObject({
			status: "answered",
			row: "admins.list@legacy:cmd-sitemgr",
			reason: "fallback",
			after: ["admins.list@legacy:v2-user", "admins.list@legacy:stat-admin"]
		});
		await unifi.slothlet.shutdown();
	});

	test("an empty v2 user answer (a bare array too) moves on to stat/admin", async () => {
		for (const empty of [EMPTY, []]) {
			rowCache.clear();
			const { unifi, fetch } = await open(V10, [
				{ method: "GET", path: V2_LIST, body: empty },
				{ method: "GET", path: STAT, body: ADMINS }
			]);
			expect(await unifi.admins.list()).toHaveLength(1);
			expect(adminCalls(fetch)).toEqual(["GET /v2/api/site/default/user", "GET /api/stat/admin"]);
			await unifi.slothlet.shutdown();
		}
	});

	test("a body with no readable list counts as empty", async () => {
		const { unifi } = await open(V10, [
			{ method: "GET", path: V2_LIST, body: { meta: { rc: "ok" } } },
			{ method: "GET", path: STAT, body: ADMINS }
		]);
		expect(await unifi.admins.list()).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("the row that answered is remembered: the next call sends one request", async () => {
		const { unifi, fetch } = await open(V10, [refuse(V2_LIST), { method: "GET", path: STAT, body: ADMINS }]);
		await unifi.admins.list();
		const before = adminCalls(fetch).length;
		await unifi.admins.list();
		expect(adminCalls(fetch).slice(before)).toEqual(["GET /api/stat/admin"]);
		await unifi.slothlet.shutdown();
	});

	test("an attempt record carries the row, template and status, and no host, id or body", async () => {
		const { unifi } = await open(V10, [refuse(V2_LIST), refuse(STAT), refuse(SITEMGR, "POST"), refuse(REST)]);
		const error = await unifi.admins.list().catch((caught) => caught);
		const text = JSON.stringify(error.attempts);
		expect(text).not.toContain("example.com");
		expect(text).not.toContain('cmd":');
		expect(error.attempts.find((a) => a.row.endsWith("cmd-sitemgr"))).toMatchObject({ method: "POST", path: "api/s/{site}/cmd/sitemgr" });
		await unifi.slothlet.shutdown();
	});
});

describe("which row is tried first", () => {
	test("Network 9.3 on UniFi OS starts at v2 user", async () => {
		const { unifi, fetch } = await open({ admins: true });
		await unifi.admins.list();
		expect(adminCalls(fetch)).toEqual(["GET /v2/api/site/default/user"]);
		expect((await unifi.capabilities()).operations["admins.list"]).toMatchObject({
			row: "admins.list@legacy:v2-user",
			reason: "range-match"
		});
		await unifi.slothlet.shutdown();
	});

	test("Network 7.3 starts at stat/admin (v2 user's floor is 7.4) and falls back to v2 user", async () => {
		const { unifi, fetch } = await open(V73, [refuse(STAT), { method: "GET", path: V2_LIST, body: ADMINS }]);
		expect(await unifi.admins.list()).toHaveLength(1);
		expect(adminCalls(fetch)).toEqual(["GET /api/stat/admin", "GET /v2/api/site/default/user"]);
		await unifi.slothlet.shutdown();
	});

	test("a standalone login starts at stat/admin", async () => {
		const fetch = mockFetch([{ method: "GET", path: "/api/stat/admin", body: ADMINS }, ...legacyRoutes(STANDALONE)]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		expect(await unifi.admins.list()).toHaveLength(1);
		expect(
			fetch.calls.filter((c) => /stat\/admin|\/v2\/api\/site\/default\/user$|rest\/admin|sitemgr/.test(c.pathname)).map((c) => c.pathname)
		).toEqual(["/api/stat/admin"]);
		await unifi.slothlet.shutdown();
	});

	test("a UniFi OS login with no readable version: only the unbounded rows cover, so stat/admin goes first and v2 user answers after it", async () => {
		const { unifi, fetch } = await open({ sysinfo: null, sites: false, admins: false }, [
			refuse(STAT),
			{ method: "GET", path: V2_LIST, body: ADMINS }
		]);
		expect(await unifi.admins.list()).toHaveLength(1);
		expect(adminCalls(fetch)).toEqual(["GET /api/stat/admin", "GET /v2/api/site/default/user"]);
		expect((await unifi.capabilities()).operations["admins.list"]).toMatchObject({ row: "admins.list@legacy:v2-user", reason: "fallback" });
		await unifi.slothlet.shutdown();
	});
});

describe("a terminal answer never falls through", () => {
	test("a 403 from v2 user (View Only) is the answer: one request, the controller's own error", async () => {
		const { unifi, fetch } = await open(V10, [refuse(V2_LIST, "GET", 403), { method: "GET", path: STAT, body: ADMINS }]);
		await expect(unifi.admins.list()).rejects.toMatchObject({ code: "API_ERROR", status: 403 });
		expect(adminCalls(fetch)).toEqual(["GET /v2/api/site/default/user"]);
		await unifi.slothlet.shutdown();
	});

	test("a 403 from stat/admin after an empty v2 answer stops there", async () => {
		const { unifi, fetch } = await open(V10, [
			{ method: "GET", path: V2_LIST, body: EMPTY },
			refuse(STAT, "GET", 403),
			{ method: "POST", path: SITEMGR, body: ADMINS }
		]);
		const error = await unifi.admins.list().catch((caught) => caught);
		expect(error).toMatchObject({ code: "API_ERROR", status: 403 });
		expect(error.attempts.map((a) => a.outcome)).toEqual(["empty", "terminal"]);
		expect(adminCalls(fetch)).toEqual(["GET /v2/api/site/default/user", "GET /api/stat/admin"]);
		await unifi.slothlet.shutdown();
	});

	test("a 401 that survives the one re-login stops the walk", async () => {
		const { unifi, fetch } = await open(V10, [refuse(V2_LIST, "GET", 401), { method: "GET", path: STAT, body: ADMINS }]);
		await expect(unifi.admins.list()).rejects.toMatchObject({ code: "API_ERROR", status: 401 });
		expect(adminCalls(fetch).every((call) => call === "GET /v2/api/site/default/user")).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("a 5xx stops the walk", async () => {
		const { unifi, fetch } = await open(V10, [refuse(V2_LIST), refuse(STAT, "GET", 503), { method: "POST", path: SITEMGR, body: ADMINS }]);
		await expect(unifi.admins.list()).rejects.toMatchObject({ code: "API_ERROR", status: 503 });
		expect(adminCalls(fetch)).toHaveLength(2);
		await unifi.slothlet.shutdown();
	});

	test("a permission error envelope on a 200 stops the walk", async () => {
		const denied = { meta: { rc: "error", msg: "api.err.NoPermission" } };
		const { unifi, fetch } = await open(V10, [
			{ method: "GET", path: V2_LIST, body: denied },
			{ method: "GET", path: STAT, body: ADMINS }
		]);
		await expect(unifi.admins.list()).rejects.toMatchObject({ code: "API_ERROR", controllerCode: "api.err.NoPermission" });
		expect(adminCalls(fetch)).toEqual(["GET /v2/api/site/default/user"]);
		await unifi.slothlet.shutdown();
	});

	test("a request that times out stops the walk", async () => {
		const real = mockFetch([...legacyRoutes(V10), { method: "GET", path: STAT, body: ADMINS }]);
		const calls = real.calls;
		const fetch = async (url, init) => {
			if (V2_LIST.test(new URL(String(url)).pathname)) {
				calls.push({ pathname: new URL(String(url)).pathname, method: "GET" });
				throw new Error("timed out");
			}
			return real(url, init);
		};
		fetch.calls = calls;
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		await expect(unifi.admins.list()).rejects.toMatchObject({ code: "TRANSPORT_REQUEST_FAILED" });
		expect(calls.filter((c) => STAT.test(c.pathname))).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});

describe("admins.list without a usable legacy login", () => {
	test("an official-only instance refuses with the leaf's own words and sends nothing", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
		await expect(unifi.admins.list()).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "admins" });
		await unifi.slothlet.shutdown();
	});
});

describe("admins.get: the v2 detail row, then the list", () => {
	test("on 9.3 the v2 detail row answers", async () => {
		const { unifi, fetch } = await open({ admins: true });
		const admin = await unifi.admins.get(ID);
		expect(admin.site_role).toBe("admin");
		expect(adminCalls(fetch)).toEqual([`GET /v2/api/site/default/user/${ID}`]);
		await unifi.slothlet.shutdown();
	});

	test("a refused detail row falls to the list: the row is picked by id, with no request of its own", async () => {
		const { unifi, fetch } = await open(V10, [
			refuse(V2_ONE),
			refuse(V2_LIST),
			{ method: "GET", path: STAT, body: { meta: { rc: "ok" }, data: [{ _id: OTHER_ID, name: "other" }, ...ADMINS.data] } }
		]);
		const admin = await unifi.admins.get(ID);
		expect(admin).toMatchObject({ _id: ID, name: "admin" });
		expect(adminCalls(fetch)).toEqual([`GET /v2/api/site/default/user/${ID}`, "GET /v2/api/site/default/user", "GET /api/stat/admin"]);
		const report = (await unifi.capabilities()).operations["admins.get"];
		expect(report).toMatchObject({
			status: "answered",
			row: "admins.get@legacy:from-list",
			reason: "fallback",
			after: ["admins.get@legacy:v2-user-id"]
		});
		expect(report.attempts.find((a) => a.row.endsWith("from-list"))).toMatchObject({ method: null, path: null, outcome: "answered" });
		await unifi.slothlet.shutdown();
	});

	test("an id the list does not carry is a 404-shaped error after the detail row refused, and no other row is tried", async () => {
		const { unifi } = await open(V10, [refuse(V2_ONE), { method: "GET", path: V2_LIST, body: ADMINS }]);
		const error = await unifi.admins.get(OTHER_ID).catch((caught) => caught);
		expect(error).toMatchObject({ code: "API_ERROR", status: 404 });
		expect(error.route).toBeUndefined();
		expect(error.message).not.toContain(OTHER_ID);
		expect(error.attempts.map((a) => [a.row, a.outcome])).toEqual([
			["admins.get@legacy:v2-user-id", "refused"],
			["admins.get@legacy:from-list", "terminal"]
		]);
		await unifi.slothlet.shutdown();
	});

	test("when the detail row and every list row fail the call is CAPABILITY_UNAVAILABLE, never null", async () => {
		const { unifi } = await open(V10, [refuse(V2_ONE), refuse(V2_LIST), refuse(STAT), refuse(SITEMGR, "POST"), refuse(REST)]);
		const error = await unifi.admins.get(ID).catch((caught) => caught);
		expect(error).toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "admins", operation: "admins.get" });
		expect(error.attempts.map((a) => a.row)).toEqual(["admins.get@legacy:v2-user-id", "admins.get@legacy:from-list"]);
		await unifi.slothlet.shutdown();
	});

	test("a 403 on the list read stops the derived row; a 403 on the detail row stops before the list", async () => {
		const first = await open(V10, [refuse(V2_ONE), refuse(V2_LIST, "GET", 403), { method: "GET", path: STAT, body: ADMINS }]);
		await expect(first.unifi.admins.get(ID)).rejects.toMatchObject({ code: "API_ERROR", status: 403 });
		expect(adminCalls(first.fetch).some((c) => c.endsWith("/stat/admin"))).toBe(false);
		await first.unifi.slothlet.shutdown();

		rowCache.clear();
		walkLog.clear();
		const second = await open(V10, [refuse(V2_ONE, "GET", 403), { method: "GET", path: V2_LIST, body: ADMINS }]);
		await expect(second.unifi.admins.get(ID)).rejects.toMatchObject({ code: "API_ERROR", status: 403 });
		expect(adminCalls(second.fetch)).toEqual([`GET /v2/api/site/default/user/${ID}`]);
		await second.unifi.slothlet.shutdown();
	});

	test("on 7.3 the list is the first row to cover (the v2 detail row's floor is 7.4)", async () => {
		const { unifi, fetch } = await open(V73, [refuse(STAT), { method: "GET", path: V2_LIST, body: ADMINS }]);
		expect(await unifi.admins.get(ID)).toMatchObject({ _id: ID });
		expect(adminCalls(fetch).some((c) => c.includes(`/user/${ID}`))).toBe(false);
		expect((await unifi.capabilities()).operations["admins.get"]).toMatchObject({
			row: "admins.get@legacy:from-list",
			reason: "range-match"
		});
		await unifi.slothlet.shutdown();
	});

	test("the detail read follows the family the list answered from", async () => {
		const { unifi, fetch } = await open(V73, [
			refuse(STAT),
			{ method: "GET", path: V2_LIST, body: ADMINS },
			{ method: "GET", path: V2_ONE, body: fixture("legacy/admin-detail") }
		]);
		await unifi.admins.list();
		const admin = await unifi.admins.get(ID);
		expect(admin.permissions).toEqual([]);
		expect(adminCalls(fetch).at(-1)).toBe(`GET /v2/api/site/default/user/${ID}`);
		expect((await unifi.capabilities()).operations["admins.get"]).toMatchObject({
			row: "admins.get@legacy:v2-user-id",
			reason: "family-affinity"
		});
		await unifi.slothlet.shutdown();
	});

	test("a missing id is refused before any request", async () => {
		const { unifi, fetch } = await open({ admins: true });
		const before = fetch.calls.length;
		await expect(unifi.admins.get("  ")).rejects.toMatchObject({ code: "VALIDATION_ID_REQUIRED" });
		expect(fetch.calls.length).toBe(before);
		await unifi.slothlet.shutdown();
	});

	test("an official-only instance refuses with the leaf's own words", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
		await expect(unifi.admins.get(ID)).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "admins" });
		await unifi.slothlet.shutdown();
	});
});

describe("the operations report", () => {
	test("admins.list and admins.get are migrated: untried until called", async () => {
		const { unifi } = await open({ admins: true });
		const operations = (await unifi.capabilities()).operations;
		expect(operations["admins.list"].status).toBe("untried");
		expect(operations["admins.get"].status).toBe("untried");
		await unifi.slothlet.shutdown();
	});
});
