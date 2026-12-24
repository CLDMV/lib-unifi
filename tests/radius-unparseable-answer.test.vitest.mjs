/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/radius-unparseable-answer.test.vitest.mjs
 *	@Date: 2026-12-13T00:00:00-08:00 (1797139200)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-13T00:00:00-08:00 (1797139200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A non-JSON answer to a RADIUS write (lib-unifi#68): the console's text never reaches a message, toString, stack, plain
 * inspect, JSON or a structuredClone — the raw text and the status ride the error's non-enumerable `body`, and `sync.apply` answers such an
 * entry with `answer: { status, body }` because an answer did arrive. An applied entry's `answer.status` is the console's own status, and no
 * answer body object is shared between entries, the error and `answers`. Hand-written rows and made-up names; obviously fake passwords only.
 */

import { inspect } from "node:util";
import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const LANES = {
	v2: { options: {} },
	v1: { options: { sysinfo: "sysinfo-7.3" } },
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

const HTML = "<html><body>oops CTRLTEXT example-pass-a</body></html>";
const CONSOLE_ENVELOPE = { meta: { rc: "error", msg: "CTRLTEXT example-pass-a" }, data: [] };
const listRoute = (rows) => ({
	method: "GET",
	path: /\/(radius\/users|rest\/(radiususer|account))$/,
	body: { meta: { rc: "ok" }, data: rows }
});
/** Any write request to a RADIUS path fails with this answer (`raw` serves a body that is not JSON). */
const writeFail = ({ status = 400, body, raw } = {}) => ({
	path: /\/(radius\/users|rest\/(radiususer|account))/,
	match: ({ init }) => ["POST", "PUT", "DELETE"].includes((init?.method ?? "GET").toUpperCase()),
	status,
	...(raw !== undefined ? { body: raw } : { body: body ?? CONSOLE_ENVELOPE })
});
/** The standalone lane's one-POST-per-row create: a per-name answer (`fail` makes that row's request fail). */
const rowRoute = (name, answer) => ({
	method: "POST",
	path: /\/rest\/account$/,
	match: ({ init }) => JSON.parse(init.body).name === name,
	...(answer.fail ? { status: answer.status, body: answer.raw ?? answer.body } : { status: 200, body: answer.body })
});
const rowAnswer = (n) => ({ status: 200, body: { meta: { rc: "ok" }, data: [{ _id: id(n), name: `row-${n}` }] } });
const CREATE_ROWS = [
	{ name: "row-1", x_password: "example-pass-a" },
	{ name: "row-2", x_password: "example-pass-b" },
	{ name: "row-3", x_password: "example-pass-x" },
	{ name: "row-4", x_password: "example-pass-d" }
];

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

/** The console's text surfaces nowhere on the error: message, toString, stack, plain inspect, JSON and the clone. */
const expectClean = (err, status) => {
	expect(err.message).not.toContain("CTRLTEXT");
	expect(err.message).not.toContain("example-pass-a");
	expect(err.message).toMatch(new RegExp(`answered ${status}\\b`));
	expect(String(err)).not.toContain("CTRLTEXT");
	expect(err.stack).not.toContain("CTRLTEXT");
	expect(inspect(err)).not.toContain("CTRLTEXT");
	expect(JSON.stringify(err)).not.toContain("CTRLTEXT");
	expect(structuredClone(err).message).toBe(err.message);
};

describe.each(["v2", "v1", "legacy"])("a non-JSON answer to a RADIUS write on the %s lane", (lane) => {
	test("radius.users.create with one row answers a clean error that carries the raw text", async () => {
		const { unifi } = await open(lane, { extraRoutes: [writeFail({ raw: HTML })] });
		const err = await unifi.radius.users.create([{ name: "row-1", x_password: "example-pass-a" }]).catch((caught) => caught);
		expect(err).toMatchObject({ code: "TRANSPORT_BODY_UNPARSEABLE", status: 400 });
		expectClean(err, 400);
		expect(err.body).toBe(HTML);
		expect(Object.keys(err)).not.toContain("body");
		await unifi.slothlet.shutdown();
	});

	test("radius.users.create with several rows fails the same way", async () => {
		const { unifi } = await open(lane, { extraRoutes: [writeFail({ raw: HTML })] });
		const err = await unifi.radius.users.create(CREATE_ROWS).catch((caught) => caught);
		expect(err).toMatchObject({ code: "TRANSPORT_BODY_UNPARSEABLE", status: 400 });
		expectClean(err, 400);
		expect(err.body).toBe(HTML);
		await unifi.slothlet.shutdown();
	});

	test("an update and a delete with console text in the answer name the request, not the text", async () => {
		// A 403 is terminal for a legacy write (a 400 is a refusal that walks on), so the error is the console's own answer.
		const { unifi } = await open(lane, { extraRoutes: [writeFail({ status: 403 })] });
		const updateErr = await unifi.radius.users.update(id(1), [{ name: "user-a", x_password: "example-pass-a" }]).catch((caught) => caught);
		expect(updateErr).toMatchObject({ code: "API_ERROR", status: 403 });
		expectClean(updateErr, 403);
		expect(updateErr.body).toEqual(CONSOLE_ENVELOPE);
		const deleteErr = await unifi.radius.users.delete(id(3)).catch((caught) => caught);
		expect(deleteErr).toMatchObject({ code: "API_ERROR", status: 403 });
		expectClean(deleteErr, 403);
		await unifi.slothlet.shutdown();
	});

	test("a list whose answer is not JSON answers a clean error too", async () => {
		const { unifi } = await open(lane, {
			extraRoutes: [{ method: "GET", path: /\/(radius\/users|rest\/(radiususer|account))$/, status: 200, body: HTML }]
		});
		const err = await unifi.radius.users.list().catch((caught) => caught);
		expect(err).toMatchObject({ code: "TRANSPORT_BODY_UNPARSEABLE", status: 200 });
		expectClean(err, 200);
		expect(err.body).toBe(HTML);
		await unifi.slothlet.shutdown();
	});

	test("sync.apply answers a non-JSON create failure with the console's answer", async () => {
		const { unifi } = await open(lane, { extraRoutes: [writeFail({ raw: HTML })] });
		const list = [wanted("user-new")];
		const result = await unifi.radius.users.sync.apply(await unifi.radius.users.sync.plan(list), list);
		expect(result.results[0]).toMatchObject({ status: "unknown", answer: { status: 400, body: HTML } });
		expect(result.results[0].error.message).not.toContain("CTRLTEXT");
		await unifi.slothlet.shutdown();
	});
});

describe("the answers a RADIUS batch reports (lib-unifi#68)", () => {
	test("a stopped standalone create reports each applied row's own answer, and the failed one's too", async () => {
		const routes = [
			rowRoute("row-1", rowAnswer(1)),
			rowRoute("row-2", rowAnswer(2)),
			rowRoute("row-3", { fail: true, status: 502, body: CONSOLE_ENVELOPE })
		];
		const { unifi } = await open("legacy", { extraRoutes: routes });
		const err = await unifi.radius.users.create(CREATE_ROWS).catch((caught) => caught);
		expect(err).toMatchObject({ code: "BATCH_PARTIAL", failedIndex: 2, total: 4 });
		expect(err.message).not.toContain("CTRLTEXT");
		expect(err.cause.message).not.toContain("CTRLTEXT");
		expect(err.cause.message).toMatch(/answered 502\b/);
		expect(err.cause.stack).not.toContain("CTRLTEXT");
		expect(err.answers).toHaveLength(3);
		expect(err.answers[0]).toEqual(rowAnswer(1));
		expect(err.answers[1]).toEqual(rowAnswer(2));
		expect(err.answers[2]).toEqual({ status: 502, body: CONSOLE_ENVELOPE });
		// No answer body object is shared: each entry holds its own copy.
		expect(err.answers[0].body).not.toBe(err.answers[1].body);
		expect(err.answers[2].body).not.toBe(err.cause.body);
		await unifi.slothlet.shutdown();
	});

	test("a standalone batch stopped by a non-JSON answer has a clean cause, and the failed entry's answer carries the raw text", async () => {
		const routes = [
			rowRoute("row-1", rowAnswer(1)),
			rowRoute("row-2", { fail: true, status: 400, raw: HTML }),
			rowRoute("row-3", rowAnswer(3)),
			rowRoute("row-4", rowAnswer(4))
		];
		const { unifi } = await open("legacy", { extraRoutes: routes });
		const err = await unifi.radius.users.create(CREATE_ROWS).catch((caught) => caught);
		expect(err).toMatchObject({ code: "BATCH_PARTIAL", failedIndex: 1, total: 4 });
		expect(err.message).not.toContain("CTRLTEXT");
		expect(err.cause.message).not.toContain("CTRLTEXT");
		expect(err.cause.message).toMatch(/answered 400, response body is not JSON: a web page, \d+ characters \(not shown\)/);
		expect(err.cause.stack).not.toContain("CTRLTEXT");
		expect(inspect(err.cause, { showHidden: true, depth: 6 })).not.toContain("CTRLTEXT");
		expect(err.answers).toHaveLength(2);
		expect(err.answers[0]).toEqual(rowAnswer(1));
		expect(err.answers[1]).toEqual({ status: 400, body: HTML });
		await unifi.slothlet.shutdown();
	});

	test("a full standalone apply batch answers each entry with its own row's answer", async () => {
		const routes = [rowRoute("row-1", rowAnswer(1)), rowRoute("row-2", rowAnswer(2)), rowRoute("row-3", rowAnswer(3))];
		const { unifi } = await open("legacy", { extraRoutes: routes });
		const list = [
			{ name: "row-1", password: "example-pass-a" },
			{ name: "row-2", password: "example-pass-b" },
			{ name: "row-3", password: "example-pass-x" }
		];
		const result = await unifi.radius.users.sync.apply(await unifi.radius.users.sync.plan(list), list);
		expect(result.results[0]).toMatchObject({ status: "applied", answer: rowAnswer(1) });
		expect(result.results[1]).toMatchObject({ status: "applied", answer: rowAnswer(2) });
		expect(result.results[2]).toMatchObject({ status: "applied", answer: rowAnswer(3) });
		expect(result.results[0].answer.body).not.toBe(result.results[1].answer.body);
		await unifi.slothlet.shutdown();
	});

	test("a standalone apply batch that stops reports each applied entry's own answer, and the failed one's", async () => {
		const routes = [
			rowRoute("row-1", rowAnswer(1)),
			rowRoute("row-2", rowAnswer(2)),
			rowRoute("row-3", { fail: true, status: 502, body: CONSOLE_ENVELOPE })
		];
		const { unifi } = await open("legacy", { extraRoutes: routes });
		const list = [
			{ name: "row-1", password: "example-pass-a" },
			{ name: "row-2", password: "example-pass-b" },
			{ name: "row-3", password: "example-pass-x" },
			{ name: "row-4", password: "example-pass-d" }
		];
		const result = await unifi.radius.users.sync.apply(await unifi.radius.users.sync.plan(list), list);
		expect(result.results[0]).toMatchObject({ status: "applied", answer: rowAnswer(1) });
		expect(result.results[1]).toMatchObject({ status: "applied", answer: rowAnswer(2) });
		expect(result.results[2]).toMatchObject({ status: "failed", answer: { status: 502, body: CONSOLE_ENVELOPE } });
		expect(result.results[3]).toMatchObject({ status: "not-attempted", reason: "batch-stopped" });
		await unifi.slothlet.shutdown();
	});

	test("an applied create answers the console's own status, 201 included", async () => {
		const created = { meta: { rc: "ok" }, data: [{ _id: id(9), name: "user-new" }] };
		const route = { method: "POST", path: /\/radius\/users\/batch_add$/, status: 201, body: created };
		const { unifi } = await open("v2", { extraRoutes: [route] });
		const list = [wanted("user-new")];
		const result = await unifi.radius.users.sync.apply(await unifi.radius.users.sync.plan(list), list);
		expect(result.results[0]).toMatchObject({ status: "applied", answer: { status: 201, body: created } });
		await unifi.slothlet.shutdown();
	});

	test("a failed update answers the status the console sent, 502 included", async () => {
		const route = {
			method: "PUT",
			path: /\/radius\/users\/batch_update$/,
			status: 502,
			body: { meta: { rc: "error", msg: "no" }, data: [] }
		};
		const { unifi } = await open("v2", { extraRoutes: [route] });
		const list = [wanted("user-a", { vlan: 40 })];
		const result = await unifi.radius.users.sync.apply(await unifi.radius.users.sync.plan(list), list);
		expect(result.results[0]).toMatchObject({
			status: "failed",
			answer: { status: 502, body: { meta: { rc: "error", msg: "no" }, data: [] } }
		});
		await unifi.slothlet.shutdown();
	});

	test("a 200 meta.rc error envelope is a clean error that carries its body, and the entry's answer too", async () => {
		const { unifi } = await open("v2", { extraRoutes: [writeFail({ status: 200 })] });
		const err = await unifi.radius.users.create([{ name: "row-1", x_password: "example-pass-a" }]).catch((caught) => caught);
		expect(err).toMatchObject({ code: "API_ERROR", status: 200 });
		expectClean(err, 200);
		expect(err.body).toEqual(CONSOLE_ENVELOPE);
		const { unifi: second } = await open("v2", { extraRoutes: [writeFail({ status: 200 })] });
		const list = [wanted("user-new")];
		const result = await second.radius.users.sync.apply(await second.radius.users.sync.plan(list), list);
		expect(result.results[0].status).toBe("failed");
		expect(result.results[0].answer.body).toEqual(CONSOLE_ENVELOPE);
		await unifi.slothlet.shutdown();
		await second.slothlet.shutdown();
	});

	test("a 200 v2 errorCode body is a clean error that carries its body", async () => {
		const codeBody = { errorCode: 400, message: "CTRLTEXT example-pass-a" };
		const route = { method: "POST", path: /\/radius\/users\/batch_add$/, status: 200, body: codeBody };
		const { unifi } = await open("v2", { extraRoutes: [route] });
		const err = await unifi.radius.users.create([{ name: "row-1", x_password: "example-pass-a" }]).catch((caught) => caught);
		expect(err).toMatchObject({ code: "API_ERROR", status: 200 });
		expectClean(err, 200);
		expect(err.body).toEqual(codeBody);
		await unifi.slothlet.shutdown();
	});

	test("no answer body object is shared between entries of one answer", async () => {
		const route = { method: "POST", path: /\/radius\/users\/batch_add$/, status: 200, body: answerBody("legacy/radius-user-created") };
		const { unifi } = await open("v2", { extraRoutes: [route] });
		const list = [wanted("user-new"), wanted("user-n2")];
		const result = await unifi.radius.users.sync.apply(await unifi.radius.users.sync.plan(list), list);
		expect(result.results[0].answer.body).toEqual(result.results[1].answer.body);
		expect(result.results[0].answer.body).not.toBe(result.results[1].answer.body);
		await unifi.slothlet.shutdown();
	});
});
