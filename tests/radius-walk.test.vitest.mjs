/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/radius-walk.test.vitest.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:00:00-08:00 (1796889600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview RADIUS on the shared walk (lib-unifi#33 stage 8). The three user collections (v2 `radius/users`, `rest/radiususer`,
 * `rest/account`) are rows of one family each: the controller's surface and version pick the first row, a clear refusal (404 or 405 for a create; 400 and an error envelope too for an update or a delete)
 * moves to the next, and a 5xx or a timeout stops with `writeState: "unknown"`. A batch pins to its row after the first answer. The
 * plan-based `radius.users.sync.apply` is pinned to the collection its plan was read from and never walks.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const STANDALONE = { login: "legacy", sysinfo: null, sites: false };
const STANDALONE_8 = { login: "legacy", sysinfo: "sysinfo-standalone", sites: false };
const ID = "r1a2b3c4d5e6f7a8b9c0d1e2";
const ROWS = [
	{ name: "device-auth-1", x_password: "doc-radius-pass-1", vlan: 20 },
	{ name: "device-auth-2", x_password: "doc-radius-pass-2", vlan: 30 },
	{ name: "device-auth-3", x_password: "doc-radius-pass-3", vlan: 40 }
];
const BAD = { meta: { rc: "error", msg: "api.err.Invalid" }, data: [] };
const GONE = { statusCode: 404, statusName: "NOT_FOUND", code: "api.not-found", message: "gone" };

const ACCOUNT = /\/rest\/account$/;
const ACCOUNT_ID = /\/rest\/account\/[^/]+$/;
const V2_ADD = /\/v2\/api\/site\/default\/radius\/users\/batch_add$/;
const V2_UPDATE = /\/v2\/api\/site\/default\/radius\/users\/batch_update$/;
const V2_LIST = /\/v2\/api\/site\/default\/radius\/users$/;
const V2_DELETE = /\/v2\/api\/site\/default\/radius\/users\/[^/]+$/;
const sent = (fetch, method, path) => fetch.calls.filter((call) => call.method === method && path.test(call.pathname));
const writes = (fetch) => fetch.calls.filter((call) => call.method !== "GET" && !call.pathname.includes("/login"));

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

async function open(options, refusals = []) {
	const fetch = mockFetch([...refusals, ...legacyRoutes(options)]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	await unifi.capabilities();
	return { unifi, fetch };
}

describe("the surface and version pick the first row", () => {
	test("a standalone login starts at rest/account", async () => {
		const { unifi, fetch } = await open(STANDALONE);
		const rows = await unifi.radius.users.list();
		expect(rows).toHaveLength(1);
		expect(
			fetch.calls.filter((c) => c.method === "GET" && /radius\/users|rest\/(account|radiususer)/.test(c.pathname)).map((c) => c.pathname)
		).toEqual(["/api/s/default/rest/account"]);
		const report = (await unifi.capabilities()).operations["radius.users.list"];
		expect(report).toMatchObject({ status: "answered", row: "radius.users.list@legacy:rest-account", reason: "range-match" });
		await unifi.slothlet.shutdown();
	});

	test("a standalone login on a known version starts at rest/account for a write", async () => {
		const { unifi, fetch } = await open(STANDALONE_8);
		const result = await unifi.radius.users.create(ROWS);
		expect(sent(fetch, "POST", ACCOUNT)).toHaveLength(3);
		expect(result.row).toEqual({ id: "radius.users.create@legacy:rest-account", reason: "range-match" });
		await unifi.slothlet.shutdown();
	});

	test("UniFi OS 7.4 and later starts at the v2 collection, 7.3 at rest/radiususer", async () => {
		for (const [options, list, create] of [
			[{}, "radius.users.list@legacy:v2-radius-users", "radius.users.create@legacy:v2-batch-add"],
			[{ sysinfo: "sysinfo-7.3" }, "radius.users.list@legacy:rest-radiususer", "radius.users.create@legacy:rest-radiususer"]
		]) {
			rowCache.clear();
			const { unifi } = await open(options);
			await unifi.radius.users.list();
			const made = await unifi.radius.users.create(ROWS);
			expect((await unifi.capabilities()).operations["radius.users.list"]).toMatchObject({ row: list, reason: "range-match" });
			expect(made.row).toEqual({ id: create, reason: expect.stringMatching(/range-match|family-affinity|cached/) });
			await unifi.slothlet.shutdown();
		}
	});

	test("a UniFi OS login with no version read starts at the newest row (v2)", async () => {
		const { unifi } = await open({ sysinfo: null, sites: false });
		await unifi.radius.users.list();
		expect((await unifi.capabilities()).operations["radius.users.list"]).toMatchObject({
			row: "radius.users.list@legacy:v2-radius-users",
			reason: "newest"
		});
		await unifi.slothlet.shutdown();
	});

	test("the operations report lists the RADIUS operations as migrated", async () => {
		const { unifi } = await open(STANDALONE);
		const operations = (await unifi.capabilities()).operations;
		for (const op of ["radius.users.list", "radius.users.create", "radius.users.update", "radius.users.delete"]) {
			expect(operations[op].status, op).toBe("untried");
			expect(operations[op].planned.first, op).toMatch(/@legacy:rest-account/);
		}
		await unifi.slothlet.shutdown();
	});
});

describe("a clear refusal on the first request walks to the next row", () => {
	test("a 404 on the first rest/account POST is answered by the v2 batch_add row", async () => {
		const refuse = { method: "POST", path: ACCOUNT, status: 404, body: GONE };
		const { unifi, fetch } = await open(STANDALONE, [refuse]);
		const result = await unifi.radius.users.create(ROWS);
		expect(sent(fetch, "POST", ACCOUNT)).toHaveLength(1);
		expect(sent(fetch, "POST", V2_ADD)).toHaveLength(1);
		expect(JSON.parse(sent(fetch, "POST", V2_ADD)[0].body)).toEqual(ROWS);
		expect(result).toMatchObject({
			ok: true,
			capability: "legacy",
			row: { id: "radius.users.create@legacy:v2-batch-add", reason: "fallback" }
		});
		expect(result.attempts.map((a) => [a.row, a.outcome, a.status])).toEqual([
			["radius.users.create@legacy:rest-account", "refused", 404],
			["radius.users.create@legacy:v2-batch-add", "answered", 200]
		]);
		await unifi.slothlet.shutdown();
	});

	test("a 405 refuses the same way as a 404", async () => {
		const refuse = { method: "POST", path: ACCOUNT, status: 405, body: GONE };
		const { unifi } = await open(STANDALONE, [refuse]);
		const result = await unifi.radius.users.create(ROWS);
		expect(result.row.id).toBe("radius.users.create@legacy:v2-batch-add");
		await unifi.slothlet.shutdown();
	});

	test("every family answering 404 to a create is CAPABILITY_UNAVAILABLE with the three attempts and the first refusal as the cause", async () => {
		const refuse = { method: "POST", path: /\/(rest\/account|rest\/radiususer|radius\/users\/batch_add)$/, status: 404, body: GONE };
		const { unifi } = await open(STANDALONE, [refuse]);
		const err = await unifi.radius.users.create(ROWS).catch((caught) => caught);
		expect(err).toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "radius.users" });
		expect(err.attempts).toHaveLength(3);
		expect(err.cause).toMatchObject({ code: "API_ERROR", status: 404 });
		expect(err.writeState).toBe("not-applied");
		await unifi.slothlet.shutdown();
	});

	test("a 400 on a create is the controller's own answer: ApiError 400, not-applied, one request, no other row", async () => {
		const refuse = { method: "POST", path: ACCOUNT, status: 400, body: BAD };
		const { unifi, fetch } = await open(STANDALONE, [refuse]);
		const err = await unifi.radius.users.create(ROWS).catch((caught) => caught);
		expect(err).toMatchObject({ code: "API_ERROR", status: 400, writeState: "not-applied" });
		expect(writes(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("a 2xx error envelope on a create is terminal too", async () => {
		const envelope = { method: "POST", path: ACCOUNT, status: 200, body: BAD };
		const { unifi, fetch } = await open(STANDALONE, [envelope]);
		const err = await unifi.radius.users.create(ROWS).catch((caught) => caught);
		expect(err).toMatchObject({ code: "API_ERROR", writeState: "not-applied" });
		expect(writes(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("a 400 on an update still walks to the next row", async () => {
		const refuse = { method: "PUT", path: ACCOUNT_ID, status: 400, body: BAD };
		const { unifi, fetch } = await open(STANDALONE, [refuse]);
		const result = await unifi.radius.users.update(ID, [{ _id: ID, name: "device-auth-1" }]);
		expect(result.row).toEqual({ id: "radius.users.update@legacy:v2-batch-update", reason: "fallback" });
		expect(sent(fetch, "PUT", V2_UPDATE)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("a 400 on a delete still walks to the next row", async () => {
		const refuse = { method: "DELETE", path: ACCOUNT_ID, status: 400, body: BAD };
		const { unifi } = await open(STANDALONE, [refuse]);
		const result = await unifi.radius.users.delete(ID);
		expect(result.row.id).toBe("radius.users.delete@legacy:v2-radius-users-id");
		await unifi.slothlet.shutdown();
	});

	test("list, update and delete walk on a 404 and stay on the legacy lane", async () => {
		const refusals = [
			{ method: "GET", path: /\/rest\/account$/, status: 404, body: GONE },
			{ method: "PUT", path: ACCOUNT_ID, status: 404, body: GONE },
			{ method: "DELETE", path: ACCOUNT_ID, status: 404, body: GONE }
		];
		const { unifi, fetch } = await open(STANDALONE, refusals);
		expect(await unifi.radius.users.list()).toHaveLength(1);
		expect(fetch.calls.some((c) => c.method === "GET" && V2_LIST.test(c.pathname))).toBe(true);
		const updated = await unifi.radius.users.update(ID, [{ _id: ID, name: "device-auth-1", x_password: "doc-radius-pass-1" }]);
		expect(updated.row.id).toBe("radius.users.update@legacy:v2-batch-update");
		expect(sent(fetch, "PUT", V2_UPDATE)).toHaveLength(1);
		const deleted = await unifi.radius.users.delete(ID);
		expect(deleted.row.id).toBe("radius.users.delete@legacy:v2-radius-users-id");
		expect(sent(fetch, "DELETE", V2_DELETE)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});
});

describe("a write never retries after anything but a clear refusal", () => {
	test("a 5xx on the first POST stops: one request, writeState unknown, no other row tried", async () => {
		const down = { method: "POST", path: ACCOUNT, status: 503, body: { meta: { rc: "error", msg: "api.err.Down" } } };
		const { unifi, fetch } = await open(STANDALONE, [down]);
		const err = await unifi.radius.users.create(ROWS).catch((caught) => caught);
		expect(err).toMatchObject({ code: "API_ERROR", status: 503, writeState: "unknown" });
		expect(writes(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("a 5xx on a single-row update stops with writeState unknown", async () => {
		const down = { method: "PUT", path: ACCOUNT_ID, status: 500, body: { meta: { rc: "error", msg: "api.err.Down" } } };
		const { unifi, fetch } = await open(STANDALONE, [down]);
		const err = await unifi.radius.users.update(ID, { _id: ID, name: "device-auth-1" }).catch((caught) => caught);
		expect(err).toMatchObject({ status: 500, writeState: "unknown" });
		expect(writes(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});
});

describe("a batch pins to its row after the first answer", () => {
	const second = (status, body) => ({
		method: "POST",
		path: ACCOUNT,
		status,
		body,
		match: ({ init }) => JSON.parse(init.body).name === "device-auth-2"
	});

	test("a refusal on the second row is a BatchError and never moves to the v2 collection", async () => {
		const { unifi, fetch } = await open(STANDALONE, [second(400, BAD)]);
		const err = await unifi.radius.users.create(ROWS).catch((caught) => caught);
		expect(err).toMatchObject({
			code: "BATCH_PARTIAL",
			failedIndex: 1,
			total: 3,
			created: [{ index: 0, name: "device-auth-1", _id: "r1a2b3c4d5e6f7a8b9c0d1e2" }],
			writeState: "not-applied"
		});
		expect(sent(fetch, "POST", V2_ADD)).toHaveLength(0);
		expect(sent(fetch, "POST", ACCOUNT).map((c) => JSON.parse(c.body).name)).toEqual(["device-auth-1", "device-auth-2"]);
		expect(JSON.stringify(err)).not.toContain("doc-radius-pass-");
		await unifi.slothlet.shutdown();
	});

	test("the BatchError message numbers the rows from 1 and names the rows created before the failure", async () => {
		const { unifi } = await open(STANDALONE, [second(400, BAD)]);
		const err = await unifi.radius.users.create(ROWS).catch((caught) => caught);
		expect(err.message).toContain("row 2 of 3");
		expect(err.message).toContain("created before it: device-auth-1");
		expect(err.message).not.toContain("doc-radius-pass-");
		await unifi.slothlet.shutdown();
	});

	test("a 5xx on the second row is a BatchError with writeState unknown", async () => {
		const { unifi } = await open(STANDALONE, [second(502, { meta: { rc: "error", msg: "api.err.Down" } })]);
		const err = await unifi.radius.users.create(ROWS).catch((caught) => caught);
		expect(err).toMatchObject({ code: "BATCH_PARTIAL", failedIndex: 1, writeState: "unknown" });
		await unifi.slothlet.shutdown();
	});

	test("a one-row create answers one response, a many-row create one result per row", async () => {
		const { unifi } = await open(STANDALONE);
		const one = await unifi.radius.users.create([ROWS[0]]);
		expect(one.response).toBeDefined();
		expect(one.results).toBeUndefined();
		const many = await unifi.radius.users.create(ROWS);
		expect(many.results.map((entry) => entry.index)).toEqual([0, 1, 2]);
		await unifi.slothlet.shutdown();
	});
});

describe("dry runs name the row they would try and send nothing", () => {
	test("a batch dry run on the account row answers every request and the walk order", async () => {
		const { unifi, fetch } = await open(STANDALONE);
		const before = fetch.calls.length;
		const plan = await unifi.radius.users.create(ROWS, { dryRun: true });
		expect(plan).toMatchObject({ dryRun: true, capability: "legacy", row: { id: "radius.users.create@legacy:rest-account" } });
		expect(plan.requests).toHaveLength(3);
		expect(plan.requests.map((r) => r.body)).toEqual(ROWS);
		expect(plan.candidates).toEqual([
			"radius.users.create@legacy:rest-account",
			"radius.users.create@legacy:v2-batch-add",
			"radius.users.create@legacy:rest-radiususer"
		]);
		expect(fetch.calls.length).toBe(before);
		await unifi.slothlet.shutdown();
	});

	test("update and delete dry runs carry their row", async () => {
		const { unifi, fetch } = await open(STANDALONE);
		const before = fetch.calls.length;
		const put = await unifi.radius.users.update(ID, { _id: ID, name: "device-auth-1" }, { dryRun: true });
		expect(put).toMatchObject({ dryRun: true, row: { id: "radius.users.update@legacy:rest-account-id" } });
		const del = await unifi.radius.users.delete(ID, { dryRun: true });
		expect(del).toMatchObject({ dryRun: true, row: { id: "radius.users.delete@legacy:rest-account-id" } });
		expect(fetch.calls.length).toBe(before);
		await unifi.slothlet.shutdown();
	});
});

describe("radius.users.sync is pinned to the collection its plan was read from", () => {
	const wanted = [{ name: "device-auth-new", password: "example-pass-new", vlan: 20, tunnelType: 13, tunnelMediumType: 6 }];

	test("the plan names the family that answered its read", async () => {
		const { unifi } = await open(STANDALONE);
		const plan = await unifi.radius.users.sync.plan(wanted);
		expect(plan.family).toBe("radius:account");
		await unifi.slothlet.shutdown();
	});

	test("a plan read from the v2 collection (after rest/account refused) applies to v2 only", async () => {
		const { unifi, fetch } = await open(STANDALONE, [{ method: "GET", path: ACCOUNT, status: 404, body: GONE }]);
		const plan = await unifi.radius.users.sync.plan(wanted);
		expect(plan.family).toBe("radius:v2");
		const done = await unifi.radius.users.sync.apply(plan, wanted);
		expect(done).toMatchObject({ ok: true, created: 1 });
		expect(sent(fetch, "POST", V2_ADD)).toHaveLength(1);
		expect(sent(fetch, "POST", ACCOUNT)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a refused create is reported for the entry and never walks to another collection", async () => {
		const refuse = { method: "POST", path: ACCOUNT, status: 404, body: GONE };
		const { unifi, fetch } = await open(STANDALONE, [refuse]);
		const plan = await unifi.radius.users.sync.plan(wanted);
		const done = await unifi.radius.users.sync.apply(plan, wanted);
		expect(done).toMatchObject({ ok: false, failed: 1, created: 0 });
		expect(sent(fetch, "POST", ACCOUNT)).toHaveLength(1);
		expect(sent(fetch, "POST", V2_ADD)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("the read at apply time stays on the plan's collection too", async () => {
		const flip = { on: false };
		const refuse = { method: "GET", path: ACCOUNT, status: 404, body: GONE, match: () => flip.on };
		const { unifi, fetch } = await open(STANDALONE, [refuse]);
		const plan = await unifi.radius.users.sync.plan(wanted);
		flip.on = true;
		const before = fetch.calls.length;
		await expect(unifi.radius.users.sync.apply(plan, wanted)).rejects.toMatchObject({ status: 404 });
		expect(fetch.calls.slice(before).some((c) => V2_LIST.test(c.pathname))).toBe(false);
		expect(writes(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a plan naming a collection that does not exist is refused before anything is sent", async () => {
		const { unifi, fetch } = await open(STANDALONE);
		const plan = await unifi.radius.users.sync.plan(wanted);
		const before = fetch.calls.length;
		await expect(unifi.radius.users.sync.apply({ ...plan, family: "radius:elsewhere" }, wanted)).rejects.toMatchObject({
			code: "VALIDATION_PLAN_INVALID"
		});
		expect(fetch.calls.length).toBe(before);
		await unifi.slothlet.shutdown();
	});

	test("a plan with no family is pinned to the collection its lane has always read", async () => {
		const { unifi, fetch } = await open({});
		const { family, ...bare } = await unifi.radius.users.sync.plan(wanted);
		expect(family).toBe("radius:v2");
		const done = await unifi.radius.users.sync.apply(bare, wanted);
		expect(done).toMatchObject({ ok: true, created: 1 });
		expect(sent(fetch, "POST", V2_ADD)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("an update and a delete go to the plan's collection (rest/radiususer on 7.3)", async () => {
		const rows = [
			{ _id: ID, name: "device-auth-1", x_password: "example-pass-1", tunnel_type: 13, tunnel_medium_type: 6, vlan: 20 },
			{
				_id: "r1a2b3c4d5e6f7a8b9c0d1e3",
				name: "device-auth-old",
				x_password: "example-pass-old",
				tunnel_type: 13,
				tunnel_medium_type: 6,
				vlan: 20
			}
		];
		const list = { method: "GET", path: /\/rest\/radiususer$/, body: { meta: { rc: "ok" }, data: rows } };
		const { unifi, fetch } = await open({ sysinfo: "sysinfo-7.3" }, [list]);
		const desired = [{ name: "device-auth-1", password: "example-pass-1", vlan: 30, tunnelType: 13, tunnelMediumType: 6 }];
		const plan = await unifi.radius.users.sync.plan(desired, { prune: true });
		expect(plan.family).toBe("radius:radiususer");
		expect(plan.summary).toMatchObject({ update: 1, delete: 1 });
		const done = await unifi.radius.users.sync.apply(plan, desired);
		expect(done).toMatchObject({ ok: true, updated: 1, deleted: 1 });
		expect(writes(fetch).map((c) => [c.method, c.pathname])).toEqual([
			["PUT", `/proxy/network/api/s/default/rest/radiususer/${ID}`],
			["DELETE", "/proxy/network/api/s/default/rest/radiususer/r1a2b3c4d5e6f7a8b9c0d1e3"]
		]);
		await unifi.slothlet.shutdown();
	});
});

describe("dns.forward.list mirrors dns.records.list in the operations report", () => {
	test("the alias carries the same status, row and plan", async () => {
		const fetch = mockFetch([...legacyRoutes({})]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.dns.records.list();
		const operations = (await unifi.capabilities()).operations;
		expect(operations["dns.records.list"].status).toBe("answered");
		expect(operations["dns.forward.list"]).toEqual(operations["dns.records.list"]);
		await unifi.slothlet.shutdown();
	});
});

describe("one refused write does not move the rest of the RADIUS surface", () => {
	test("a 404 on a create falls back once; the next list and sync.plan are back on v2", async () => {
		const state = { calls: 0 };
		const refuseOnce = {
			method: "POST",
			path: V2_ADD,
			status: 404,
			body: GONE,
			match: () => ++state.calls === 1
		};
		const { unifi, fetch } = await open({}, [refuseOnce]);
		const first = await unifi.radius.users.create(ROWS);
		expect(first.row).toEqual({ id: "radius.users.create@legacy:rest-radiususer", reason: "fallback" });
		fetch.calls.length = 0;
		await unifi.radius.users.list();
		await unifi.radius.users.sync.plan([{ name: "device-auth-1", password: "example-pass-a" }]);
		const radiusCalls = fetch.calls
			.filter((c) => /radius\/users|rest\/(radiususer|account)/.test(c.pathname))
			.map((c) => `${c.method} ${c.pathname}`);
		expect(radiusCalls).toHaveLength(2);
		expect(radiusCalls.every((call) => /\/v2\/api\/site\/default\/radius\/users/.test(call))).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("an update that walked past a 400 is not remembered: the next update starts at v2 again", async () => {
		const state = { calls: 0 };
		const refuseOnce = { method: "PUT", path: V2_UPDATE, status: 400, body: BAD, match: () => ++state.calls === 1 };
		const { unifi } = await open({}, [refuseOnce]);
		const row = [{ _id: ID, name: "device-auth-1" }];
		const first = await unifi.radius.users.update(ID, row);
		expect(first.row).toEqual({ id: "radius.users.update@legacy:rest-radiususer-id", reason: "fallback" });
		const second = await unifi.radius.users.update(ID, row);
		expect(second.row.id).toBe("radius.users.update@legacy:v2-batch-update");
		await unifi.slothlet.shutdown();
	});

	test("a 404 fallback of a write is still remembered for the next write", async () => {
		const gone = { method: "POST", path: V2_ADD, status: 404, body: GONE };
		const { unifi } = await open({}, [gone]);
		await unifi.radius.users.create(ROWS);
		const second = await unifi.radius.users.create(ROWS);
		expect(second.row).toMatchObject({ id: "radius.users.create@legacy:rest-radiususer", reason: "cached" });
		await unifi.slothlet.shutdown();
	});
});

describe("sync.apply refuses a plan.family that is present but not a string", () => {
	test.each([42, {}, ["radius:v2"], true])("%j", async (family) => {
		const { unifi, fetch } = await open(STANDALONE);
		const wanted = [{ name: "device-auth-new", password: "example-pass-new", vlan: 20, tunnelType: 13, tunnelMediumType: 6 }];
		const plan = await unifi.radius.users.sync.plan(wanted);
		const before = fetch.calls.length;
		await expect(unifi.radius.users.sync.apply({ ...plan, family }, wanted)).rejects.toMatchObject({ code: "VALIDATION_PLAN_INVALID" });
		expect(fetch.calls.length).toBe(before);
		await unifi.slothlet.shutdown();
	});
});
