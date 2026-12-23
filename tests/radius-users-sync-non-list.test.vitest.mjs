/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/radius-users-sync-non-list.test.vitest.mjs
 *	@Date: 2026-12-23T09:00:00-08:00 (1798045200)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-23T09:00:00-08:00 (1798045200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The RADIUS sync refuses a user-list answer that is not a list (CLDMV/lib-unifi#80). A 2xx body is a list only when it is an
 * array or an envelope whose `data` is an array. An empty body, `null`, a string, a number, `{}` and an envelope with a missing or non-array
 * `data` used to read as "no users", so a plan made every wanted user a create and an apply wrote against nothing. They now refuse with
 * TRANSPORT_BODY_UNPARSEABLE before anything is written, on all three collections. A real empty list is still an empty list, and
 * `radius.users.list` itself is characterized as unchanged. Hand-written rows and made-up names and passwords only.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const LANES = {
	v2: { options: {}, family: "radius:v2" },
	v1: { options: { sysinfo: "sysinfo-7.3" }, family: "radius:radiususer" },
	legacy: { options: { login: "legacy", sysinfo: null, sites: false }, family: "radius:account" }
};
const row = {
	_id: "r1a2b3c4d5e6f7a8b9c0d101",
	name: "user-a",
	x_password: "example-pass-a",
	tunnel_type: 13,
	tunnel_medium_type: 6,
	vlan: 20
};
const wanted = (name) => ({ name, password: `example-pass-${name.split("-")[1]}`, vlan: 20, tunnelType: 13, tunnelMediumType: 6 });

// Every 2xx body that is not a list. `""` is an empty 200 body, which the transport reads as `null`.
const BAD = {
	"an empty body": "",
	"a null body": "null",
	"an empty object": {},
	"an object that is not an envelope": { hello: 1 },
	"an envelope with null data": { data: null },
	"an envelope with an object for data": { data: {} },
	"an envelope with no data": { meta: { rc: "ok" } },
	"a string body": '"not a list"',
	"a number body": "5"
};
const GOOD = {
	"a bare empty array": "[]",
	"an envelope with an empty data array": { data: [] }
};

const REFUSAL = {
	name: "TransportError",
	code: "TRANSPORT_BODY_UNPARSEABLE",
	message: "the RADIUS user list answered with something that is not a list"
};

async function open(lane) {
	const list = { method: "GET", path: /\/(radius\/users|rest\/(radiususer|account))$/, body: { meta: { rc: "ok" }, data: [row] } };
	const fetch = mockFetch([list, ...legacyRoutes(LANES[lane].options)]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	return { unifi, fetch, list };
}
const writes = (fetch) => fetch.calls.filter((call) => call.method !== "GET" && !call.pathname.includes("/login"));
const listReads = (fetch) =>
	fetch.calls.filter((call) => call.method === "GET" && /\/(radius\/users|rest\/(radiususer|account))$/.test(call.pathname));

describe.each(Object.keys(LANES))("the RADIUS sync on the %s lane", (lane) => {
	describe.each(Object.entries(BAD))("the user list read answers %s", (_label, body) => {
		test("plan refuses and sends no write", async () => {
			const { unifi, fetch, list } = await open(lane);
			list.body = body;
			const reads = listReads(fetch).length;
			await expect(unifi.radius.users.sync.plan([wanted("user-a"), wanted("user-new")])).rejects.toMatchObject(REFUSAL);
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
			await expect(unifi.radius.users.sync.apply(plan, users, extra)).rejects.toMatchObject(REFUSAL);
			expect(listReads(fetch).length).toBe(reads + 1);
			expect(writes(fetch)).toHaveLength(0);
			await unifi.slothlet.shutdown();
		});

		test("the refusal quotes nothing of the answer", async () => {
			const { unifi, list } = await open(lane);
			list.body = typeof body === "string" ? body : JSON.stringify({ ...body, marker: "answer-marker-text" });
			const error = await unifi.radius.users.sync.plan([wanted("user-new")]).catch((caught) => caught);
			expect(error.message).toBe(REFUSAL.message);
			expect(JSON.stringify(error)).not.toContain("answer-marker-text");
			await unifi.slothlet.shutdown();
		});
	});

	describe.each(Object.entries(GOOD))("%s is a real empty list", (_label, body) => {
		test("plan creates every wanted user and apply writes them", async () => {
			const { unifi, fetch, list } = await open(lane);
			list.body = body;
			const users = [wanted("user-new")];
			const plan = await unifi.radius.users.sync.plan(users);
			expect(plan.summary).toMatchObject({ create: 1, total: 1 });
			const dry = await unifi.radius.users.sync.apply(plan, users, { dryRun: true });
			expect(dry.requests).toHaveLength(1);
			expect(writes(fetch)).toHaveLength(0);
			const result = await unifi.radius.users.sync.apply(plan, users);
			expect(result).toMatchObject({ ok: true, created: 1, failed: 0, unknown: 0 });
			expect(writes(fetch).length).toBeGreaterThan(0);
			await unifi.slothlet.shutdown();
		});
	});

	test("radius.users.list is unchanged: a null body still reads as no users", async () => {
		const { unifi, list } = await open(lane);
		list.body = "null";
		expect(await unifi.radius.users.list()).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});
