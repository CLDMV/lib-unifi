/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/radius-users-sync.test.vitest.mjs
 *	@Date: 2026-12-09T15:24:32-08:00 (1796858672)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T15:24:55-08:00 (1796858695)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { inspect } from "node:util";
import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

/**
 * radius.users.sync.plan / apply (lib-unifi #6): a plan and apply port of unifi-cli's radius-sync. Hand-written
 * rows, made-up user names and obviously fake passwords only.
 */

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const LANES = {
	v2: { options: {}, create: /\/radius\/users\/batch_add$/, update: /\/radius\/users\/batch_update$/ },
	v1: { options: { sysinfo: "sysinfo-7.3" }, create: /\/rest\/radiususer$/, update: /\/rest\/radiususer\/[^/]+$/ },
	legacy: { options: { login: "legacy", sysinfo: null, sites: false }, create: /\/rest\/account$/, update: /\/rest\/account\/[^/]+$/ }
};
const PASSWORDS = ["example-pass-a", "example-pass-b", "example-pass-new", "example-pass-old", "example-pass-changed", "example-pass-x"];

const id = (n) => `r1a2b3c4d5e6f7a8b9c0d1${String(n).padStart(2, "0")}`;
const existing = (n, name, extra = {}) => ({
	_id: id(n),
	name,
	x_password: `example-pass-${name.split("-")[1]}`,
	tunnel_type: 13,
	tunnel_medium_type: 6,
	vlan: 20,
	...extra
});
const EXISTING = [
	existing(1, "user-a"),
	existing(2, "user-b", { vlan: 30, filter_ids: ["f-1"], group_policy: "gp-1" }),
	existing(3, "user-old", { x_password: "example-pass-old" })
];
const wanted = (name, extra = {}) => ({
	name,
	password: `example-pass-${name.split("-")[1]}`,
	vlan: 20,
	tunnelType: 13,
	tunnelMediumType: 6,
	...extra
});

const listRoute = (rows) => ({
	method: "GET",
	path: /\/(radius\/users|rest\/(radiususer|account))$/,
	body: { meta: { rc: "ok" }, data: rows }
});

async function open(lane, { rows = EXISTING, extraRoutes = [], wrap } = {}) {
	const base = mockFetch([...extraRoutes, listRoute(rows), ...legacyRoutes(LANES[lane].options)]);
	const fetch = wrap ? wrap(base) : base;
	fetch.calls = base.calls;
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	return { unifi, fetch };
}
const writes = (fetch) => fetch.calls.filter((call) => call.method !== "GET" && !call.pathname.includes("/login"));
const everywhere = (value) => `${JSON.stringify(value)}\n${inspect(value, { showHidden: true, depth: null })}`;
const expectNoPasswords = (value) => {
	const text = everywhere(value);
	for (const password of PASSWORDS) expect(text).not.toContain(password);
};
const byName = (plan, name) => plan.entries.find((entry) => entry.name === name);

describe.each(Object.keys(LANES))("radius.users.sync.plan on the %s lane", (lane) => {
	test("diffs creates, updates, unchanged and extras, and writes nothing", async () => {
		const { unifi, fetch } = await open(lane);
		const plan = await unifi.radius.users.sync.plan([wanted("user-a"), wanted("user-b", { vlan: 40 }), wanted("user-new")]);
		expect(plan).toMatchObject({
			version: 1,
			prune: false,
			summary: { create: 1, update: 1, unchanged: 1, delete: 0, extra: 1, skip: 0, total: 4 }
		});
		expect(byName(plan, "user-a")).toMatchObject({ action: "unchanged", id: id(1), passwordChanged: false, changes: [] });
		expect(byName(plan, "user-b")).toMatchObject({
			action: "update",
			id: id(2),
			changes: ["vlan"],
			passwordChanged: false,
			current: { vlan: 30, tunnelType: 13, tunnelMediumType: 6 },
			desired: { vlan: 40, tunnelType: 13, tunnelMediumType: 6 }
		});
		expect(byName(plan, "user-new")).toMatchObject({
			action: "create",
			id: null,
			current: null,
			desired: { vlan: 20, tunnelType: 13, tunnelMediumType: 6 }
		});
		expect(byName(plan, "user-old")).toMatchObject({ action: "extra", id: id(3), reason: "not-desired" });
		expect(writes(fetch)).toEqual([]);
		expectNoPasswords(plan);
		await unifi.slothlet.shutdown();
	});
});

describe("radius.users.sync.plan details", () => {
	test("a different password is an update with passwordChanged true, and no value in the plan", async () => {
		const { unifi } = await open("v2");
		const plan = await unifi.radius.users.sync.plan([wanted("user-a", { password: "example-pass-changed" })]);
		expect(byName(plan, "user-a")).toMatchObject({ action: "update", changes: ["password"], passwordChanged: true });
		expectNoPasswords(plan);
		await unifi.slothlet.shutdown();
	});

	test("a controller that does not return x_password gives passwordChanged unknown, never a guess", async () => {
		const rows = EXISTING.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => key !== "x_password")));
		const { unifi } = await open("v2", { rows });
		const plan = await unifi.radius.users.sync.plan([wanted("user-a")]);
		expect(plan.passwordsKnown).toBe(false);
		expect(byName(plan, "user-a")).toMatchObject({ action: "unchanged", passwordChanged: "unknown", changes: [] });
		const rewrite = await unifi.radius.users.sync.plan([wanted("user-a")], { rewriteUnknownPasswords: true });
		expect(byName(rewrite, "user-a")).toMatchObject({ action: "update", passwordChanged: "unknown", changes: ["password"] });
		await unifi.slothlet.shutdown();
	});

	test("deletes are opt-in: prune off reports extra, prune on plans delete", async () => {
		const { unifi } = await open("v2");
		const off = await unifi.radius.users.sync.plan([wanted("user-a")]);
		expect(off.entries.filter((entry) => entry.action === "delete")).toEqual([]);
		expect(off.entries.filter((entry) => entry.action === "extra").map((entry) => entry.name)).toEqual(["user-b", "user-old"]);
		const on = await unifi.radius.users.sync.plan([wanted("user-a")], { prune: true });
		expect(on.prune).toBe(true);
		expect(on.entries.filter((entry) => entry.action === "delete").map((entry) => [entry.name, entry.id])).toEqual([
			["user-b", id(2)],
			["user-old", id(3)]
		]);
		expect(on.summary).toMatchObject({ delete: 2, extra: 0 });
		await unifi.slothlet.shutdown();
	});

	test("prune with an empty desired list is refused", async () => {
		const { unifi } = await open("v2");
		await expect(unifi.radius.users.sync.plan([], { prune: true })).rejects.toMatchObject({ code: "VALIDATION_SYNC_INPUT" });
		const plan = await unifi.radius.users.sync.plan([]);
		expect(plan.summary).toMatchObject({ extra: 3, total: 3 });
		await unifi.slothlet.shutdown();
	});

	test("defaults fill what a user leaves out; an omitted attribute is not managed", async () => {
		const { unifi } = await open("v2");
		const plan = await unifi.radius.users.sync.plan(
			[
				{ name: "user-a", password: "example-pass-a" },
				{ name: "user-new", password: "example-pass-new" }
			],
			{ defaults: { tunnelType: 13, tunnelMediumType: 6 } }
		);
		// user-a has no vlan wanted: its vlan 20 stays as it is.
		expect(byName(plan, "user-a")).toMatchObject({ action: "unchanged", desired: { vlan: null, tunnelType: 13, tunnelMediumType: 6 } });
		expect(byName(plan, "user-new").desired).toEqual({ vlan: null, tunnelType: 13, tunnelMediumType: 6 });
		await unifi.slothlet.shutdown();
	});

	test("a row with no id, a duplicate controller name and a name that differs by case are skipped, never written", async () => {
		const rows = [
			existing(1, "user-a"),
			existing(2, "user-b"),
			existing(4, "user-b"),
			{ name: "user-c", x_password: "example-pass-c" },
			existing(5, "User-X", { x_password: "example-pass-x" })
		];
		const { unifi } = await open("v2", { rows });
		const plan = await unifi.radius.users.sync.plan([wanted("user-a"), wanted("user-b"), wanted("user-c"), wanted("user-x")], {
			prune: true
		});
		expect(byName(plan, "user-b")).toMatchObject({ action: "skip", reason: "duplicate-existing" });
		expect(byName(plan, "user-c")).toMatchObject({ action: "skip", reason: "no-id" });
		expect(byName(plan, "user-x")).toMatchObject({ action: "skip", reason: "name-case-differs" });
		// None of them is pruned either.
		expect(plan.entries.filter((entry) => entry.action === "delete")).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("plan data holds no password under any inspection", async () => {
		const { unifi } = await open("v2");
		const plan = await unifi.radius.users.sync.plan([wanted("user-a", { password: "example-pass-changed" }), wanted("user-new")], {
			prune: true
		});
		expectNoPasswords(plan);
		await unifi.slothlet.shutdown();
	});
});

describe("radius.users.sync.plan validation", () => {
	const cases = {
		"not an array": [{}, "VALIDATION_SYNC_INPUT"],
		"a row that is not an object": [["user-a"], "VALIDATION_SYNC_INPUT"],
		"no name": [[{ password: "example-pass-x" }], "VALIDATION_SYNC_INPUT"],
		"a name with a space": [[wanted("user x")], "VALIDATION_SYNC_INPUT"],
		"a name with a quote": [[wanted("user-'x")], "VALIDATION_SYNC_INPUT"],
		"no password": [[{ name: "user-x" }], "VALIDATION_SYNC_INPUT"],
		"an empty password": [[{ name: "user-x", password: "" }], "VALIDATION_SYNC_INPUT"],
		"a numeric password": [[{ name: "user-x", password: 1234 }], "VALIDATION_SYNC_INPUT"],
		"a vlan of 1": [[wanted("user-x", { vlan: 1 })], "VALIDATION_SYNC_INPUT"],
		"a vlan above 4009": [[wanted("user-x", { vlan: 4010 })], "VALIDATION_SYNC_INPUT"],
		"a vlan that is a string": [[wanted("user-x", { vlan: "20" })], "VALIDATION_SYNC_INPUT"],
		"a tunnel type of 14": [[wanted("user-x", { tunnelType: 14 })], "VALIDATION_SYNC_INPUT"],
		"a tunnel medium of 16": [[wanted("user-x", { tunnelMediumType: 16 })], "VALIDATION_SYNC_INPUT"],
		"only one tunnel attribute": [[{ name: "user-x", password: "example-pass-x", tunnelType: 13 }], "VALIDATION_SYNC_INPUT"],
		"a vlan with no tunnel attributes": [[{ name: "user-x", password: "example-pass-x", vlan: 20 }], "VALIDATION_SYNC_INPUT"],
		"an unknown field": [[wanted("user-x", { group: "g" })], "VALIDATION_SYNC_INPUT"],
		"a duplicate name": [[wanted("user-x"), wanted("user-x")], "VALIDATION_SYNC_INPUT"],
		"a name duplicated by case": [[wanted("user-x"), wanted("User-X")], "VALIDATION_SYNC_INPUT"]
	};
	test.each(Object.entries(cases))("%s is refused without echoing a password", async (_label, [input, code]) => {
		const { unifi, fetch } = await open("v2");
		const err = await unifi.radius.users.sync.plan(input).catch((caught) => caught);
		expect(err).toMatchObject({ code });
		expectNoPasswords({ message: err.message, code: err.code });
		expect(fetch.calls.filter((call) => call.pathname.includes("/radius/users"))).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("bad options are refused", async () => {
		const { unifi } = await open("v2");
		for (const options of [
			{ prune: "yes" },
			{ nope: 1 },
			{ defaults: { vlan: 1 } },
			{ defaults: { password: "example-pass-x" } },
			{ rewriteUnknownPasswords: 1 },
			[]
		]) {
			await expect(unifi.radius.users.sync.plan([wanted("user-a")], options)).rejects.toMatchObject({ code: "VALIDATION_SYNC_OPTIONS" });
		}
		await unifi.slothlet.shutdown();
	});
});

describe.each(Object.keys(LANES))("radius.users.sync.apply on the %s lane", (lane) => {
	const desired = () => [wanted("user-a", { password: "example-pass-changed" }), wanted("user-b", { vlan: 40 }), wanted("user-new")];

	test("creates, updates and deletes through the radius.users leaves with the right bodies", async () => {
		const { unifi, fetch } = await open(lane);
		const plan = await unifi.radius.users.sync.plan(desired(), { prune: true });
		const result = await unifi.radius.users.sync.apply(plan, desired());
		expect(result).toMatchObject({ ok: true, created: 1, updated: 2, deleted: 1, failed: 0, stale: 0, unknown: 0, notAttempted: 0 });
		expect(result.results.map((entry) => [entry.name, entry.action, entry.status])).toEqual([
			["user-a", "update", "applied"],
			["user-b", "update", "applied"],
			["user-new", "create", "applied"],
			["user-old", "delete", "applied"]
		]);
		const sent = writes(fetch);
		const create = sent.find((call) => call.method === "POST");
		expect(create.pathname).toMatch(LANES[lane].create);
		const created = JSON.parse(create.body);
		expect(created).toEqual(
			lane === "legacy"
				? { name: "user-new", x_password: "example-pass-new", tunnel_type: 13, tunnel_medium_type: 6, vlan: 20 }
				: [{ name: "user-new", x_password: "example-pass-new", tunnel_type: 13, tunnel_medium_type: 6, vlan: 20 }]
		);
		const updates = sent.filter((call) => call.method === "PUT");
		expect(updates).toHaveLength(2);
		for (const call of updates) expect(call.pathname).toMatch(LANES[lane].update);
		const rowOf = (call) => [JSON.parse(call.body)].flat()[0];
		expect(rowOf(updates[0])).toEqual({
			_id: id(1),
			name: "user-a",
			x_password: "example-pass-changed",
			tunnel_type: 13,
			tunnel_medium_type: 6,
			vlan: 20
		});
		// filter_ids and group_policy ride along from the existing row, as unifi-cli sent them.
		expect(rowOf(updates[1])).toEqual({
			_id: id(2),
			name: "user-b",
			x_password: "example-pass-b",
			tunnel_type: 13,
			tunnel_medium_type: 6,
			vlan: 40,
			filter_ids: ["f-1"],
			group_policy: "gp-1"
		});
		const del = sent.find((call) => call.method === "DELETE");
		expect(del.pathname.endsWith(`/${id(3)}`)).toBe(true);
		expectNoPasswords(result);
		await unifi.slothlet.shutdown();
	});

	test("a dry run sends nothing, returns the plan and the real requests, passwords included", async () => {
		const { unifi, fetch } = await open(lane);
		const plan = await unifi.radius.users.sync.plan(desired(), { prune: true });
		const result = await unifi.radius.users.sync.apply(plan, desired(), { dryRun: true });
		expect(writes(fetch)).toEqual([]);
		expect(result.dryRun).toBe(true);
		expect(result.plan).toBe(plan);
		expect(result.requests.length).toBeGreaterThanOrEqual(4);
		const methods = result.requests
			.flatMap((entry) => [entry.request, ...(entry.requests ?? [])])
			.filter(Boolean)
			.map((request) => request.method);
		expect(methods.sort()).toEqual(["DELETE", "POST", "PUT", "PUT"]);
		expect(everywhere(result.requests)).not.toContain("[redacted]");
		for (const password of ["example-pass-new", "example-pass-changed", "example-pass-b"])
			expect(everywhere(result.requests)).toContain(password);
		expectNoPasswords(result.plan);
		await unifi.slothlet.shutdown();
	});
});

describe("radius.users.sync.apply behaviour", () => {
	test("an empty change set sends and reads nothing", async () => {
		const { unifi, fetch } = await open("v2");
		const plan = await unifi.radius.users.sync.plan([wanted("user-a")]);
		const before = fetch.calls.length;
		const result = await unifi.radius.users.sync.apply(plan, [wanted("user-a")]);
		expect(result).toMatchObject({ ok: true, created: 0, updated: 0, deleted: 0, results: [] });
		expect(fetch.calls.length).toBe(before);
		await unifi.slothlet.shutdown();
	});

	test("an error carries name, code, status and a token-shaped controllerCode, never controller text", async () => {
		const failing = (msg) => ({
			method: "POST",
			path: /\/radius\/users\/batch_add$/,
			status: 400,
			body: { meta: { rc: "error", msg }, data: [] }
		});
		for (const [msg, expected] of [
			["api.err.Invalid", "api.err.Invalid"],
			["rejected example-pass-new CTRLTEXT", null]
		]) {
			const { unifi } = await open("v2", { extraRoutes: [failing(msg)] });
			const plan = await unifi.radius.users.sync.plan([wanted("user-new")]);
			const result = await unifi.radius.users.sync.apply(plan, [wanted("user-new")]);
			expect(result).toMatchObject({ ok: false, failed: 1 });
			expect(result.results[0]).toMatchObject({
				name: "user-new",
				status: "failed",
				error: { name: "ApiError", code: "API_ERROR", status: 400, controllerCode: expected }
			});
			expect(Object.keys(result.results[0].error).sort()).toEqual(["code", "controllerCode", "message", "name", "status"]);
			expect(result.results[0].error.message).not.toContain("CTRLTEXT");
			expectNoPasswords(result.results[0].error);
			await unifi.slothlet.shutdown();
		}
	});

	// Passwords chosen so that none of their 4-character pieces occurs in the library's own text.
	const grams = (passwords) => passwords.flatMap((p) => Array.from({ length: Math.max(0, p.length - 3) }, (_, i) => p.slice(i, i + 4)));
	const SCENARIOS = {
		"overlapping passwords": {
			users: [
				{ name: "user-p1", password: "fakeA" },
				{ name: "user-p2", password: "fakeAB-longer" }
			],
			failure: { status: 400, body: { meta: { rc: "error", msg: "CTRLTEXT fakeA and fakeAB-longer" } } }
		},
		"a password straddling the 120-character cut": {
			users: [{ name: "user-p1", password: "fake-secret-0123456789" }],
			failure: { status: 502, body: `<html>${"x".repeat(106)}fake-secret-0123456789 CTRLTEXT` }
		},
		"an html-escaped and url-encoded echo": {
			users: [{ name: "user-p1", password: "fake&pw<1>" }],
			failure: { status: 400, body: { meta: { rc: "error", msg: "CTRLTEXT fake&amp;pw&lt;1&gt; fake%26pw%3C1%3E" } } }
		},
		"a one-character password": {
			users: [{ name: "user-p1", password: "a" }],
			failure: { status: 400, body: { meta: { rc: "error", msg: "CTRLTEXT a" } } }
		}
	};
	test.each(Object.entries(SCENARIOS))(
		"no part of a password is in the error of a failed write: %s",
		async (_label, { users, failure }) => {
			for (const lane of ["v2", "v1", "legacy"]) {
				const failing = { method: "POST", path: /\/(radius\/users\/batch_add|rest\/(radiususer|account))$/, ...failure };
				const { unifi } = await open(lane, { extraRoutes: [failing] });
				const plan = await unifi.radius.users.sync.plan(users);
				const result = await unifi.radius.users.sync.apply(plan, users, { continueOnError: true });
				expect(result.failed + result.unknown).toBeGreaterThan(0);
				const text = everywhere(result.results.map((entry) => entry.error));
				expect(text).not.toContain("CTRLTEXT");
				for (const piece of grams(users.map((user) => user.password))) expect(text).not.toContain(piece);
				// The fixed text names only what failed.
				for (const entry of result.results.filter((item) => item.error)) {
					expect(entry.error.controllerCode).toBeNull();
					expect(entry.error.message).toMatch(/^[A-Za-z]+ [A-Z_]+( \(status \d+\))?$/);
				}
				await unifi.slothlet.shutdown();
			}
		}
	);

	test("a failed create batch on the array lanes fails every row of that batch and halts the rest", async () => {
		const failing = {
			method: "POST",
			path: /\/radius\/users\/batch_add$/,
			status: 400,
			body: { meta: { rc: "error", msg: "no" }, data: [] }
		};
		const { unifi, fetch } = await open("v2", { extraRoutes: [failing] });
		const list = [wanted("user-new"), wanted("user-n2"), wanted("user-b", { vlan: 40 })];
		const plan = await unifi.radius.users.sync.plan(list);
		const result = await unifi.radius.users.sync.apply(plan, list);
		expect(result.results.map((entry) => [entry.name, entry.status, entry.reason ?? null])).toEqual([
			["user-new", "failed", null],
			["user-n2", "failed", null],
			["user-b", "not-attempted", "halted"]
		]);
		expect(writes(fetch).filter((call) => call.method === "PUT")).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("continueOnError keeps going past a failed entry", async () => {
		const failing = {
			method: "POST",
			path: /\/radius\/users\/batch_add$/,
			status: 400,
			body: { meta: { rc: "error", msg: "no" }, data: [] }
		};
		const { unifi, fetch } = await open("v2", { extraRoutes: [failing] });
		const list = [wanted("user-new"), wanted("user-b", { vlan: 40 })];
		const plan = await unifi.radius.users.sync.plan(list);
		const result = await unifi.radius.users.sync.apply(plan, list, { continueOnError: true });
		expect(result).toMatchObject({ ok: false, failed: 1, updated: 1 });
		expect(writes(fetch).filter((call) => call.method === "PUT")).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("a standalone legacy batch that fails partway reports applied, failed and not-attempted rows", async () => {
		const failing = {
			method: "POST",
			path: /\/rest\/account$/,
			status: 400,
			body: { meta: { rc: "error", msg: "no" }, data: [] },
			match: ({ init }) => JSON.parse(init.body).name === "user-n2"
		};
		const { unifi, fetch } = await open("legacy", { extraRoutes: [failing] });
		const list = [wanted("user-n1"), wanted("user-n2"), wanted("user-n3")];
		const plan = await unifi.radius.users.sync.plan(list);
		const result = await unifi.radius.users.sync.apply(plan, list);
		expect(result.results.map((entry) => [entry.name, entry.status, entry.reason ?? null])).toEqual([
			["user-n1", "applied", null],
			["user-n2", "failed", null],
			["user-n3", "not-attempted", "batch-stopped"]
		]);
		expect(
			writes(fetch)
				.filter((call) => call.method === "POST")
				.map((call) => JSON.parse(call.body).name)
		).toEqual(["user-n1", "user-n2"]);
		expectNoPasswords(result);
		await unifi.slothlet.shutdown();
	});

	test("a transport error is unknown, not failed, and is never retried", async () => {
		let attempts = 0;
		const wrap = (base) => async (url, init) => {
			if ((init?.method ?? "GET") === "PUT" && String(url).includes("/batch_update")) {
				attempts += 1;
				throw new TypeError("socket hang up");
			}
			return base(url, init);
		};
		const { unifi } = await open("v2", { wrap });
		const list = [wanted("user-b", { vlan: 40 })];
		const plan = await unifi.radius.users.sync.plan(list);
		const result = await unifi.radius.users.sync.apply(plan, list);
		expect(result).toMatchObject({ ok: false, unknown: 1, failed: 0 });
		expect(result.results[0]).toMatchObject({ name: "user-b", status: "unknown" });
		expect(attempts).toBe(1);
		await unifi.slothlet.shutdown();
	});

	test("an entry whose row changed since the plan is stale and not written", async () => {
		const first = await open("v2");
		const list = [wanted("user-a", { vlan: 25 }), wanted("user-new"), wanted("user-b", { vlan: 40 })];
		const plan = await first.unifi.radius.users.sync.plan(list, { prune: true });
		await first.unifi.slothlet.shutdown();
		// Now: user-new exists, user-a's vlan moved, user-b is gone, user-old is gone.
		const rows = [existing(1, "user-a", { vlan: 22 }), existing(9, "user-new")];
		const { unifi, fetch } = await open("v2", { rows });
		const result = await unifi.radius.users.sync.apply(plan, list);
		expect(result.results.map((entry) => [entry.name, entry.status, entry.reason ?? null])).toEqual([
			["user-a", "stale", "current-changed"],
			["user-new", "stale", "name-exists"],
			["user-b", "stale", "gone"],
			["user-old", "stale", "gone"]
		]);
		expect(writes(fetch)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a password that was known equal at plan time but differs now is stale", async () => {
		const first = await open("v2");
		const list = [wanted("user-a", { vlan: 25 })];
		const plan = await first.unifi.radius.users.sync.plan(list);
		await first.unifi.slothlet.shutdown();
		const { unifi, fetch } = await open("v2", { rows: [existing(1, "user-a", { x_password: "example-pass-x" })] });
		const result = await unifi.radius.users.sync.apply(plan, list);
		expect(result.results[0]).toMatchObject({ status: "stale", reason: "current-changed" });
		expect(writes(fetch)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("the desired list must cover every create and update, with valid passwords", async () => {
		const { unifi, fetch } = await open("v2");
		const list = [wanted("user-b", { vlan: 40 }), wanted("user-new")];
		const plan = await unifi.radius.users.sync.plan(list);
		await expect(unifi.radius.users.sync.apply(plan, [wanted("user-b", { vlan: 40 })])).rejects.toMatchObject({
			code: "VALIDATION_SYNC_INPUT"
		});
		await expect(
			unifi.radius.users.sync.apply(plan, [wanted("user-b", { vlan: 40 }), { name: "user-new", password: "" }])
		).rejects.toMatchObject({ code: "VALIDATION_SYNC_INPUT" });
		await expect(unifi.radius.users.sync.apply(plan, "nope")).rejects.toMatchObject({ code: "VALIDATION_SYNC_INPUT" });
		expect(writes(fetch)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a plan that does not check out is refused before anything is sent", async () => {
		const { unifi, fetch } = await open("v2");
		const list = [wanted("user-b", { vlan: 40 })];
		const plan = await unifi.radius.users.sync.plan(list);
		const clone = () => JSON.parse(JSON.stringify(plan));
		const bad = [];
		bad.push(null, "plan", { ...clone(), version: 2 }, { ...clone(), entries: "x" });
		const badAction = clone();
		badAction.entries[0].action = "obliterate";
		bad.push(badAction);
		// A delete in a plan that was not made with prune.
		const sneaky = clone();
		sneaky.entries.push({
			name: "user-old",
			id: id(3),
			action: "delete",
			reason: "not-desired",
			changes: [],
			passwordChanged: false,
			current: null,
			desired: null
		});
		bad.push(sneaky);
		const twice = clone();
		twice.entries.push({ ...twice.entries[0] });
		bad.push(twice);
		const badDesired = clone();
		badDesired.entries[0].desired.vlan = 1;
		bad.push(badDesired);
		const noId = clone();
		noId.entries[0].id = null;
		bad.push(noId);
		for (const candidate of bad) {
			await expect(unifi.radius.users.sync.apply(candidate, list)).rejects.toMatchObject({ code: "VALIDATION_PLAN_INVALID" });
		}
		await expect(unifi.radius.users.sync.apply(plan, list, { batchSize: 0 })).rejects.toMatchObject({ code: "VALIDATION_PLAN_OPTIONS" });
		await expect(unifi.radius.users.sync.apply(plan, list, { dryRun: true, continueOnError: "y" })).rejects.toMatchObject({
			code: "VALIDATION_PLAN_OPTIONS"
		});
		expect(writes(fetch)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("the plan's attributes, not the desired list's, decide what is written", async () => {
		const { unifi, fetch } = await open("v2");
		const plan = await unifi.radius.users.sync.plan([wanted("user-b", { vlan: 40 })]);
		await unifi.radius.users.sync.apply(plan, [wanted("user-b", { vlan: 99 })]);
		const body = JSON.parse(writes(fetch)[0].body)[0];
		expect(body).toMatchObject({ vlan: 40, x_password: "example-pass-b" });
		await unifi.slothlet.shutdown();
	});
});

describe("radius.users.sync case variants (M-2)", () => {
	test("rows that differ from a wanted name only by case are their own skips, even beside an exact match, and are never pruned", async () => {
		const rows = [existing(1, "user-a"), existing(2, "User-A"), existing(3, "USER-A"), existing(4, "user-old")];
		const { unifi } = await open("v2", { rows });
		const plan = await unifi.radius.users.sync.plan([wanted("user-a")], { prune: true });
		expect(plan.entries.map((entry) => [entry.name, entry.action, entry.reason])).toEqual([
			["user-a", "unchanged", "same"],
			["User-A", "skip", "name-case-differs"],
			["USER-A", "skip", "name-case-differs"],
			["user-old", "delete", "not-desired"]
		]);
		expect(byName(plan, "User-A").id).toBe(id(2));
		await unifi.slothlet.shutdown();
	});

	test("with only case variants the wanted name and each variant are all skips, and nothing is pruned", async () => {
		const rows = [existing(1, "user-a"), existing(2, "User-A")];
		const { unifi } = await open("v2", { rows });
		const plan = await unifi.radius.users.sync.plan([wanted("USER-A")], { prune: true });
		expect(plan.entries.map((entry) => [entry.name, entry.action, entry.reason])).toEqual([
			["USER-A", "skip", "name-case-differs"],
			["user-a", "skip", "name-case-differs"],
			["User-A", "skip", "name-case-differs"]
		]);
		expect(plan.summary).toMatchObject({ skip: 3, delete: 0, total: 3 });
		await unifi.slothlet.shutdown();
	});
});

describe("radius.users.sync unknown passwords and consistency (S-1, S-2, N-2, N-3)", () => {
	const noPasswords = () => EXISTING.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => key !== "x_password")));

	test("an update whose password is unknown lists password in changes, because the write carries it", async () => {
		const { unifi, fetch } = await open("v2", { rows: noPasswords() });
		const list = [wanted("user-b", { vlan: 40, password: "example-pass-changed" })];
		const plan = await unifi.radius.users.sync.plan(list);
		expect(byName(plan, "user-b")).toMatchObject({ action: "update", passwordChanged: "unknown", changes: ["password", "vlan"] });
		await unifi.radius.users.sync.apply(plan, list);
		expect(JSON.parse(writes(fetch)[0].body)[0]).toMatchObject({ vlan: 40, x_password: "example-pass-changed" });
		// Nothing else differs and rewriting is off: not written.
		const quiet = await unifi.radius.users.sync.plan([wanted("user-a", { password: "example-pass-changed" })]);
		expect(byName(quiet, "user-a")).toMatchObject({ action: "unchanged", changes: [] });
		await unifi.slothlet.shutdown();
	});

	test("a row that now lists its password is stale against a plan that could not compare", async () => {
		const first = await open("v2", { rows: noPasswords() });
		const list = [wanted("user-b", { vlan: 40 })];
		const plan = await first.unifi.radius.users.sync.plan(list);
		await first.unifi.slothlet.shutdown();
		const { unifi, fetch } = await open("v2");
		const result = await unifi.radius.users.sync.apply(plan, list);
		expect(result.results[0]).toMatchObject({ status: "stale", reason: "current-changed" });
		expect(writes(fetch)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("forged plans are refused: changes that do not match current and desired", async () => {
		const { unifi, fetch } = await open("v2");
		const list = [wanted("user-a", { password: "example-pass-changed" })];
		const plan = await unifi.radius.users.sync.plan(list);
		const forge = (edit) => {
			const copy = JSON.parse(JSON.stringify(plan));
			edit(copy.entries[0]);
			return copy;
		};
		const forgeries = [
			forge((entry) => (entry.desired.vlan = 999)),
			forge((entry) => entry.changes.push("vlan")),
			forge((entry) => (entry.changes = ["vlan"])),
			forge((entry) => (entry.passwordChanged = false)),
			forge((entry) => (entry.current = null))
		];
		for (const candidate of forgeries)
			await expect(unifi.radius.users.sync.apply(candidate, list)).rejects.toMatchObject({ code: "VALIDATION_PLAN_INVALID" });
		expect(writes(fetch)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("the apply list goes through the same checks: duplicates and case collisions are refused", async () => {
		const { unifi, fetch } = await open("v2");
		const list = [wanted("user-a", { password: "example-pass-changed" })];
		const plan = await unifi.radius.users.sync.plan(list);
		for (const bad of [
			[...list, { ...list[0], password: "example-pass-x" }],
			[...list, wanted("USER-A")]
		]) {
			await expect(unifi.radius.users.sync.apply(plan, bad)).rejects.toMatchObject({ code: "VALIDATION_SYNC_INPUT" });
		}
		expect(writes(fetch)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a delete whose name is in the apply list is refused, whatever its case", async () => {
		const { unifi, fetch } = await open("v2");
		const list = [wanted("user-a")];
		const plan = await unifi.radius.users.sync.plan(list);
		const forged = JSON.parse(JSON.stringify(plan));
		forged.prune = true;
		const extra = forged.entries.find((entry) => entry.name === "user-b");
		extra.action = "delete";
		for (const name of ["user-b", "USER-B"]) {
			const withName = [...list, wanted(name)];
			await expect(unifi.radius.users.sync.apply(forged, withName)).rejects.toMatchObject({ code: "VALIDATION_PLAN_INVALID" });
		}
		expect(writes(fetch)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a plan from another lane is refused", async () => {
		const first = await open("v1");
		const list = [wanted("user-b", { vlan: 40 })];
		const plan = await first.unifi.radius.users.sync.plan(list);
		await first.unifi.slothlet.shutdown();
		const { unifi, fetch } = await open("v2");
		await expect(unifi.radius.users.sync.apply(plan, list)).rejects.toMatchObject({ code: "VALIDATION_PLAN_INVALID" });
		expect(writes(fetch)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("an explicit null vlan means not managed and does not take the default", async () => {
		const { unifi } = await open("v2");
		const plan = await unifi.radius.users.sync.plan([wanted("user-a", { vlan: null }), wanted("user-new", { vlan: undefined })], {
			defaults: { vlan: 50, tunnelType: 13, tunnelMediumType: 6 }
		});
		expect(byName(plan, "user-a")).toMatchObject({ action: "unchanged", desired: { vlan: null } });
		expect(byName(plan, "user-new").desired.vlan).toBe(50);
		await unifi.slothlet.shutdown();
	});
});

describe("radius.users.sync round 3", () => {
	const failingWith = (msg) => ({
		method: "POST",
		path: /\/radius\/users\/batch_add$/,
		status: 400,
		body: { meta: { rc: "error", msg }, data: [] }
	});

	test.each([
		["fakepass9", "api.err.fakepass9"],
		["Hunter2_x", "api.err.InvalidValue.Hunter2_x"],
		["ab", "api.err.ab"],
		["x", "api.err.Invalid.x"]
	])("a controllerCode that holds the password %s is dropped", async (password, msg) => {
		for (const lane of ["v2", "legacy"]) {
			const route = lane === "v2" ? failingWith(msg) : { ...failingWith(msg), path: /\/rest\/account$/ };
			const { unifi } = await open(lane, { extraRoutes: [route] });
			const users = [{ name: "user-t", password }];
			const result = await unifi.radius.users.sync.apply(await unifi.radius.users.sync.plan(users), users);
			expect(result.results[0]).toMatchObject({ status: "failed", error: { code: "API_ERROR", controllerCode: null } });
			expect(everywhere(result.results[0].error)).not.toContain(msg);
			await unifi.slothlet.shutdown();
		}
	});

	test("a short password only drops a code whose dot-separated segment equals it", async () => {
		const { unifi } = await open("v2", { extraRoutes: [failingWith("api.err.abc")] });
		const users = [{ name: "user-t", password: "ab" }];
		const result = await unifi.radius.users.sync.apply(await unifi.radius.users.sync.plan(users), users);
		expect(result.results[0].error.controllerCode).toBe("api.err.abc");
		await unifi.slothlet.shutdown();
	});

	test("an error whose name or code is the password is replaced", async () => {
		for (const [password, shape] of [
			["Fakenonunifi", (error) => (error.name = "Fakenonunifi")],
			["FAKE_NONUNIFI", (error) => (error.code = "FAKE_NONUNIFI")]
		]) {
			const wrap = (base) => async (url, init) => {
				if ((init?.method ?? "GET") === "POST" && String(url).includes("/batch_add")) {
					return {
						ok: false,
						status: 400,
						statusText: "x",
						headers: new Headers(),
						text: async () => {
							const error = new Error("x");
							shape(error);
							throw error;
						}
					};
				}
				return base(url, init);
			};
			const { unifi } = await open("v2", { wrap });
			const users = [{ name: "user-t", password }];
			const result = await unifi.radius.users.sync.apply(await unifi.radius.users.sync.plan(users), users);
			expect(result.failed + result.unknown).toBe(1);
			expect(everywhere(result)).not.toContain(password);
			await unifi.slothlet.shutdown();
		}
	});

	test("rows with names the name rule refuses are skipped, and the plan still applies", async () => {
		const rows = [
			existing(1, "user-a"),
			existing(2, "has space"),
			existing(3, ""),
			{ _id: id(4), name: 'q"uote' },
			existing(5, "has space")
		];
		const { unifi, fetch } = await open("v2", { rows });
		const list = [wanted("user-a", { password: "example-pass-changed" })];
		const plan = await unifi.radius.users.sync.plan(list, { prune: true });
		expect(plan.entries.filter((entry) => entry.reason === "name-invalid").map((entry) => [entry.name, entry.action])).toEqual([
			["has space", "skip"],
			["", "skip"],
			['q"uote', "skip"]
		]);
		expect(plan.entries.filter((entry) => ["delete", "extra"].includes(entry.action))).toEqual([]);
		const result = await unifi.radius.users.sync.apply(plan, list);
		expect(result).toMatchObject({ ok: true, updated: 1, deleted: 0 });
		expect(writes(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("a delete is stale when more than one live row holds the name, case aside", async () => {
		const first = await open("v2");
		const list = [wanted("user-a")];
		const plan = await first.unifi.radius.users.sync.plan(list, { prune: true });
		await first.unifi.slothlet.shutdown();
		const { unifi, fetch } = await open("v2", { rows: [...EXISTING, existing(9, "User-OLD")] });
		const result = await unifi.radius.users.sync.apply(plan, list);
		expect(result.results.map((entry) => [entry.name, entry.status, entry.reason ?? null])).toEqual([
			["user-b", "applied", null],
			["user-old", "stale", "duplicate-existing"]
		]);
		expect(writes(fetch).map((call) => call.pathname.split("/").pop())).toEqual([id(2)]);
		await unifi.slothlet.shutdown();
	});
});
