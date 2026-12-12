/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/radius-users-answers.test.vitest.mjs
 *	@Date: 2026-12-12T16:00:00-08:00 (1797117600)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-12T16:00:00-08:00 (1797117600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The RADIUS results return what the console sent (lib-unifi#68): a dry run shows the real requests, a written or failed entry
 * carries `answer: { status, body }`, a request that got no answer carries none, a stopped `radius.users.create` keeps its per-request answers
 * off the enumerable surface, and no error message from a RADIUS write quotes the console's text (the answer stays on `body`). Hand-written
 * rows and made-up names; obviously fake passwords only.
 */

import { inspect } from "node:util";
import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const LANES = {
	v2: { options: {} },
	legacy: { options: { login: "legacy", sysinfo: null, sites: false } }
};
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
const EXISTING = [existing(1, "user-a"), existing(2, "user-b"), existing(3, "user-old")];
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

/** The parsed body of a write answer fixture, as the mock serves it (the `_source` note is provenance, not controller data). */
const answerBody = (name) => {
	const body = { ...fixture(name) };
	delete body._source;
	return body;
};
const CREATED = { status: 200, body: answerBody("legacy/radius-user-created") };
const UPDATED = { status: 200, body: answerBody("legacy/radius-user-updated") };
const DELETED = { status: 200, body: answerBody("legacy/radius-delete-ok") };

describe("radius.users.sync.apply answers carry the console's own answer", () => {
	test("an applied create batch answers every entry with the console's one answer", async () => {
		const { unifi } = await open("v2");
		const list = [wanted("user-new"), wanted("user-n2")];
		const result = await unifi.radius.users.sync.apply(await unifi.radius.users.sync.plan(list), list);
		expect(result.results[0]).toMatchObject({ name: "user-new", status: "applied", answer: CREATED });
		expect(result.results[1].answer).toEqual(CREATED);
		await unifi.slothlet.shutdown();
	});

	test("an applied update and delete carry their own answers", async () => {
		const { unifi } = await open("v2");
		const list = [wanted("user-a", { vlan: 40 }), wanted("user-old")];
		const plan = await unifi.radius.users.sync.plan(list, { prune: true });
		const result = await unifi.radius.users.sync.apply(plan, list);
		expect(result.results.find((entry) => entry.action === "update")).toMatchObject({ status: "applied", answer: UPDATED });
		expect(result.results.find((entry) => entry.action === "delete")).toMatchObject({ status: "applied", answer: DELETED });
		await unifi.slothlet.shutdown();
	});

	test("a failed entry carries the console's answer that failed it", async () => {
		const failing = {
			method: "POST",
			path: /\/radius\/users\/batch_add$/,
			status: 400,
			body: { meta: { rc: "error", msg: "no" }, data: [] }
		};
		const { unifi } = await open("v2", { extraRoutes: [failing] });
		const list = [wanted("user-new")];
		const result = await unifi.radius.users.sync.apply(await unifi.radius.users.sync.plan(list), list);
		expect(result.results[0]).toMatchObject({
			status: "failed",
			answer: { status: 400, body: { meta: { rc: "error", msg: "no" }, data: [] } }
		});
		await unifi.slothlet.shutdown();
	});

	test("an entry whose request got no answer carries none", async () => {
		const wrap = (base) => async (url, init) => {
			if ((init?.method ?? "GET") === "POST" && !String(url).includes("/login")) throw new Error("transport down");
			return base(url, init);
		};
		const { unifi } = await open("v2", { wrap });
		const list = [wanted("user-new")];
		const result = await unifi.radius.users.sync.apply(await unifi.radius.users.sync.plan(list), list);
		expect(result.results[0]).toMatchObject({ status: "unknown" });
		expect("answer" in result.results[0]).toBe(false);
		await unifi.slothlet.shutdown();
	});

	test("a standalone batch that stops partway reports each entry's own answer", async () => {
		const failing = {
			method: "POST",
			path: /\/rest\/account$/,
			status: 400,
			body: { meta: { rc: "error", msg: "no" }, data: [] },
			match: ({ init }) => JSON.parse(init.body).name === "user-n2"
		};
		const { unifi } = await open("legacy", { extraRoutes: [failing] });
		const list = [wanted("user-n1"), wanted("user-n2"), wanted("user-n3")];
		const result = await unifi.radius.users.sync.apply(await unifi.radius.users.sync.plan(list), list);
		expect(result.results[0]).toMatchObject({ name: "user-n1", status: "applied", answer: CREATED });
		expect(result.results[1]).toMatchObject({
			name: "user-n2",
			status: "failed",
			answer: { status: 400, body: { meta: { rc: "error", msg: "no" }, data: [] } }
		});
		expect(result.results[2]).toMatchObject({ status: "not-attempted", reason: "batch-stopped" });
		expect("answer" in result.results[2]).toBe(false);
		await unifi.slothlet.shutdown();
	});

	test("a stopped radius.users.create keeps its answers off the enumerable surface, one per request sent", async () => {
		const failing = {
			method: "POST",
			path: /\/rest\/account$/,
			status: 400,
			body: { meta: { rc: "error", msg: "api.err.No" }, data: [] },
			match: ({ init }) => JSON.parse(init.body).name === "row-2"
		};
		const { unifi } = await open("legacy", { extraRoutes: [failing] });
		const rows = [
			{ name: "row-1", x_password: "example-pass-a" },
			{ name: "row-2", x_password: "example-pass-b" },
			{ name: "row-3", x_password: "example-pass-x" }
		];
		const err = await unifi.radius.users.create(rows).catch((caught) => caught);
		expect(err).toMatchObject({ code: "BATCH_PARTIAL", failedIndex: 1, total: 3 });
		expect(err.answers).toHaveLength(2);
		expect(err.answers[0]).toEqual(CREATED);
		expect(err.answers[1]).toEqual({ status: 400, body: { meta: { rc: "error", msg: "api.err.No" }, data: [] } });
		// Not enumerable: printing, JSON.stringify and a plain inspect never show them.
		expect(Object.keys(err)).not.toContain("answers");
		expect(JSON.stringify(err)).not.toContain("doc-radius-pass");
		expect(inspect(err)).not.toContain("doc-radius-pass");
		await unifi.slothlet.shutdown();
	});

	test("an error from a RADIUS write names the request, never the console's text, and carries the answer on body", async () => {
		const failing = {
			method: "POST",
			path: /\/radius\/users\/batch_add$/,
			status: 400,
			body: { meta: { rc: "error", msg: "CTRLTEXT example-pass-a" }, data: [] }
		};
		const { unifi } = await open("v2", { extraRoutes: [failing] });
		const err = await unifi.radius.users.create([{ name: "row-1", x_password: "example-pass-a" }]).catch((caught) => caught);
		expect(err).toMatchObject({ code: "API_ERROR", status: 400 });
		expect(err.message).not.toContain("CTRLTEXT");
		expect(err.message).toMatch(/answered 400/);
		expect(err.body).toEqual({ meta: { rc: "error", msg: "CTRLTEXT example-pass-a" }, data: [] });
		expect(Object.keys(err)).not.toContain("body");
		expect(JSON.stringify(err)).not.toContain("CTRLTEXT");
		expect(inspect(err)).not.toContain("CTRLTEXT");
		await unifi.slothlet.shutdown();
	});
});
