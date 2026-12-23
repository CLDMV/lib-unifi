/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/radius-users-sync-bad-rows.test.vitest.mjs
 *	@Date: 2026-12-23T12:00:00-08:00 (1798056000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-23T12:00:00-08:00 (1798056000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The RADIUS sync refuses a user list that holds a row it cannot read (CLDMV/lib-unifi#82). A list in which any row is not an
 * object, or has no `name` string, used to read as "no users" for that row: a plan made the wanted user a create, and an apply sent it, or
 * read a live row as `gone`. Such a list now refuses with TRANSPORT_BODY_UNPARSEABLE before anything is written, on all three collections,
 * for plan, apply and apply dry run. A row with a name but no `_id` and a row with an invalid or empty name are still reported as `skip`.
 * The two paths the #80 review named are held here too: a first collection that answers 404 and a second that answers `{}` refuses without
 * going on to the third, and a pinned apply holding an update and a delete refuses on a bad read. `radius.users.list` is characterized as
 * unchanged. Hand-written rows and made-up names and passwords only.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const LANES = {
	v2: { options: {}, family: "radius:v2" },
	v1: { options: { sysinfo: "sysinfo-7.3" }, family: "radius:radiususer" },
	legacy: { options: { login: "legacy", sysinfo: null, sites: false }, family: "radius:account" }
};
const row = (n, name, extra = {}) => ({
	_id: `r1a2b3c4d5e6f7a8b9c0d1${String(n).padStart(2, "0")}`,
	name,
	x_password: `example-pass-${name.split("-")[1]}`,
	tunnel_type: 13,
	tunnel_medium_type: 6,
	vlan: 20,
	...extra
});
const wanted = (name, extra = {}) => ({
	name,
	password: `example-pass-${name.split("-")[1]}`,
	vlan: 20,
	tunnelType: 13,
	tunnelMediumType: 6,
	...extra
});

// Every list that holds a row the sync cannot read. Each is a real list, so the refusal comes from the row.
const BAD_ROWS = {
	"a null row": { data: [null] },
	"a row with no name": [{ _id: "r1" }],
	"a row whose name is a number": { data: [{ _id: "r1", name: 5 }] },
	"a row whose name is null": { data: [{ _id: "r1", name: null }] },
	"an array as a row": { data: [["user-a"]] },
	"a string as a row": { data: ["user-a"] },
	"one bad row among good ones": { data: [row(1, "user-a"), row(2, "user-b"), null] }
};

const ROW_REFUSAL = {
	name: "TransportError",
	code: "TRANSPORT_BODY_UNPARSEABLE",
	message: "the RADIUS user list holds a row that is not a user"
};
const LIST_REFUSAL = {
	name: "TransportError",
	code: "TRANSPORT_BODY_UNPARSEABLE",
	message: "the RADIUS user list answered with something that is not a list"
};

const LIST_PATH = /\/(radius\/users|rest\/(radiususer|account))$/;

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

async function open(lane, rows = [row(1, "user-a")]) {
	const list = { method: "GET", path: LIST_PATH, body: { meta: { rc: "ok" }, data: rows } };
	const fetch = mockFetch([list, ...legacyRoutes(LANES[lane].options)]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	return { unifi, fetch, list };
}
const writes = (fetch) => fetch.calls.filter((call) => call.method !== "GET" && !call.pathname.includes("/login"));
const listReads = (fetch) => fetch.calls.filter((call) => call.method === "GET" && LIST_PATH.test(call.pathname));

describe.each(Object.keys(LANES))("the RADIUS sync on the %s lane", (lane) => {
	describe.each(Object.entries(BAD_ROWS))("the user list holds %s", (_label, body) => {
		test("plan refuses and sends no write", async () => {
			const { unifi, fetch, list } = await open(lane);
			list.body = body;
			const reads = listReads(fetch).length;
			await expect(unifi.radius.users.sync.plan([wanted("user-a"), wanted("user-new")])).rejects.toMatchObject(ROW_REFUSAL);
			expect(listReads(fetch).length).toBe(reads + 1);
			expect(writes(fetch)).toHaveLength(0);
			await unifi.slothlet.shutdown();
		});

		test.each([
			["apply", {}],
			["apply with continueOnError", { continueOnError: true }],
			["apply dry run", { dryRun: true }]
		])("%s throws the refusal as thrown, reads once and sends no write", async (_name, extra) => {
			const { unifi, fetch, list } = await open(lane);
			const users = [wanted("user-a"), wanted("user-new")];
			const plan = await unifi.radius.users.sync.plan(users);
			expect(plan.family).toBe(LANES[lane].family);
			expect(plan.summary).toMatchObject({ create: 1, unchanged: 1 });
			list.body = body;
			const reads = listReads(fetch).length;
			await expect(unifi.radius.users.sync.apply(plan, users, extra)).rejects.toMatchObject(ROW_REFUSAL);
			expect(listReads(fetch).length).toBe(reads + 1);
			expect(writes(fetch)).toHaveLength(0);
			await unifi.slothlet.shutdown();
		});

		test("a pinned apply with an update and a delete refuses and sends no write (no false gone)", async () => {
			const { unifi, fetch, list } = await open(lane, [row(1, "user-a"), row(3, "user-old")]);
			const users = [wanted("user-a", { password: "example-pass-changed" })];
			const plan = await unifi.radius.users.sync.plan(users, { prune: true });
			expect(plan.summary).toMatchObject({ update: 1, delete: 1 });
			list.body = body;
			await expect(unifi.radius.users.sync.apply(plan, users)).rejects.toMatchObject(ROW_REFUSAL);
			expect(writes(fetch)).toHaveLength(0);
			await unifi.slothlet.shutdown();
		});
	});

	test("the refusal quotes nothing of the row", async () => {
		const { unifi, list } = await open(lane);
		list.body = { data: [{ _id: "r1", name: 5, x_password: "answer-marker-text" }] };
		const error = await unifi.radius.users.sync.plan([wanted("user-new")]).catch((caught) => caught);
		expect(error.message).toBe(ROW_REFUSAL.message);
		expect(JSON.stringify(error)).not.toContain("answer-marker-text");
		await unifi.slothlet.shutdown();
	});

	test("a pinned apply with an update and a delete refuses a body that is not a list, as before", async () => {
		const { unifi, fetch, list } = await open(lane, [row(1, "user-a"), row(3, "user-old")]);
		const users = [wanted("user-a", { password: "example-pass-changed" })];
		const plan = await unifi.radius.users.sync.plan(users, { prune: true });
		list.body = {};
		await expect(unifi.radius.users.sync.apply(plan, users)).rejects.toMatchObject(LIST_REFUSAL);
		expect(writes(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a row with a name and no id, and rows with an invalid or empty name, are still skipped and the list is accepted", async () => {
		const rows = [
			row(1, "user-a"),
			{ name: "user-c", x_password: "example-pass-c" },
			row(2, "has space"),
			row(3, ""),
			{ _id: "r1a2b3c4d5e6f7a8b9c0d104", name: 'q"uote' }
		];
		const { unifi, fetch } = await open(lane, rows);
		const users = [wanted("user-a"), wanted("user-c"), wanted("user-new")];
		const plan = await unifi.radius.users.sync.plan(users, { prune: true });
		const entry = (name) => plan.entries.find((candidate) => candidate.name === name);
		expect(entry("user-c")).toMatchObject({ action: "skip", reason: "no-id" });
		expect(entry("user-new")).toMatchObject({ action: "create", reason: "missing" });
		expect(
			plan.entries.filter((candidate) => candidate.reason === "name-invalid").map((candidate) => [candidate.name, candidate.action])
		).toEqual([
			["has space", "skip"],
			["", "skip"],
			['q"uote', "skip"]
		]);
		const result = await unifi.radius.users.sync.apply(plan, users);
		expect(result).toMatchObject({ ok: true, created: 1, deleted: 0, failed: 0, unknown: 0 });
		expect(writes(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("radius.users.list is unchanged: rows it cannot use come back as the controller sent them", async () => {
		const { unifi, list } = await open(lane);
		list.body = { data: [null, { _id: "r1", name: 5 }, row(1, "user-a")] };
		expect(await unifi.radius.users.list()).toEqual([null, { _id: "r1", name: 5 }, row(1, "user-a")]);
		await unifi.slothlet.shutdown();
	});
});

describe("the walk does not go past an answer that is not a list", () => {
	test("rest/account 404, v2 answers {}: plan refuses and rest/radiususer is never read", async () => {
		const refusals = [
			{ method: "GET", path: /\/rest\/account$/, status: 404, body: { statusCode: 404, code: "api.not-found", message: "gone" } },
			{ method: "GET", path: /\/v2\/api\/site\/default\/radius\/users$/, body: {} },
			{ method: "GET", path: /\/rest\/radiususer$/, body: { meta: { rc: "ok" }, data: [row(1, "user-a")] } }
		];
		const fetch = mockFetch([...refusals, ...legacyRoutes(LANES.legacy.options)]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await expect(unifi.radius.users.sync.plan([wanted("user-a"), wanted("user-new")])).rejects.toMatchObject(LIST_REFUSAL);
		const reads = fetch.calls.filter((call) => call.method === "GET" && LIST_PATH.test(call.pathname)).map((call) => call.pathname);
		expect(reads.some((path) => /\/rest\/account$/.test(path))).toBe(true);
		expect(reads.some((path) => /\/radius\/users$/.test(path))).toBe(true);
		expect(reads.some((path) => /\/rest\/radiususer$/.test(path))).toBe(false);
		expect(writes(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});
