/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/walk.test.vitest.mjs
 *	@Date: 2026-12-09T23:58:17-08:00 (1796889497)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:02:31-08:00 (1796889751)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The refusal walk: order and reasons, refusal walks on and terminal never does, the per-instance row cache and its
 * invalidation, payload forms, batches, inconclusive empty answers, exhausted-walk errors, attempt records and dry runs. Every send is
 * a fake send function over hand-written rows; nothing here touches a network or a controller.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { walk } from "../src/lib/walk.mjs";
import { ApiError, BatchError, CapabilityError, TlsPinError, TransportError } from "../src/lib/errors.mjs";
import { bumpEpoch, epochToken, rowCache } from "../src/lib/session.mjs";

const ANY = { min: null, max: null };

/** A hand-written row: only what the walk reads. */
const mk = (id, over = {}) => {
	const [opAndLane] = id.split(":");
	const [op, lane] = opAndLane.split("@");
	return {
		id,
		op,
		lane,
		family: "f",
		derived: false,
		kind: "read",
		method: "GET",
		path: "api/s/{site}/stat/x",
		prefix: lane === "official" ? "official-site" : "session",
		surface: "any",
		network: ANY,
		os: null,
		forms: [],
		batch: false,
		empty: "conclusive",
		ready: true,
		blockedBy: null,
		...over
	};
};

/** The three-row table most tests use: an official row, then two legacy families. Newest first. */
const OFF = mk("x.list@official:new", { family: "x", network: { min: "9.0", max: null }, path: "x" });
const LEG_A = mk("x.list@legacy:a", { family: "a", network: { min: "7.0", max: "9.0" } });
const LEG_B = mk("x.list@legacy:b", { family: "b", network: { min: "6.0", max: "7.0" } });
const TABLE = [OFF, LEG_A, LEG_B];

const UNKNOWN = { surface: null, network: { version: null }, os: { version: null } };
const EIGHT = { surface: "unifi-os", network: { version: "8.1.0" }, os: { version: null } };

/** An error from a row's own request. */
const fail = (row, status, code = null) =>
	Object.assign(new ApiError(status, code, `answered ${status}`, { url: "https://192.0.2.1/proxy/network/api/s/default/stat/x" }), {
		route: row.id
	});
const refused = (row) => fail(row, 404);

/** A fake send: `script` maps a row id to a body, an Error, or a function (row, ctx) -> body | throws. Records every call. */
function fakeSend(script) {
	const calls = [];
	const send = async (row, ctx = {}) => {
		calls.push({ id: row.id, form: ctx.form ?? null, index: ctx.index ?? null });
		const step = script[row.id];
		const value = typeof step === "function" ? step(row, ctx, calls.filter((c) => c.id === row.id).length) : step;
		if (value instanceof Error) throw value;
		return value;
	};
	send.calls = calls;
	return send;
}

const baseOptions = (send, extra = {}) => ({ table: TABLE, controller: UNKNOWN, siteKey: "default", epoch: "e1", send, ...extra });
const idsOf = (attempts) => attempts.map((a) => a.row);

beforeEach(() => rowCache.clear());

describe("order and reasons", () => {
	test("unknown version, nothing cached: the newest row first, reason newest", async () => {
		const send = fakeSend({ [OFF.id]: { data: [1] } });
		const out = await walk("x.list", baseOptions(send));
		expect(send.calls.map((c) => c.id)).toEqual([OFF.id]);
		expect(out.row).toEqual({ id: OFF.id, reason: "newest" });
		expect(out.data).toEqual({ data: [1] });
	});

	test("a covering row goes first, reason range-match; an unknown version covers none of these bounded rows", async () => {
		const send = fakeSend({ [LEG_A.id]: { data: [1] } });
		const out = await walk("x.list", baseOptions(send, { controller: EIGHT }));
		expect(send.calls.map((c) => c.id)).toEqual([LEG_A.id]);
		expect(out.row).toEqual({ id: LEG_A.id, reason: "range-match" });
		expect(out.order).toEqual([LEG_A.id, OFF.id, LEG_B.id]);
	});

	test("the rest follow newest to oldest", async () => {
		const send = fakeSend({ [OFF.id]: refused(OFF), [LEG_A.id]: refused(LEG_A), [LEG_B.id]: { data: [2] } });
		const out = await walk("x.list", baseOptions(send));
		expect(send.calls.map((c) => c.id)).toEqual([OFF.id, LEG_A.id, LEG_B.id]);
		expect(out.order).toEqual([OFF.id, LEG_A.id, LEG_B.id]);
	});

	test("the first attempt carries the order reason, every later one is fallback", async () => {
		const send = fakeSend({ [OFF.id]: refused(OFF), [LEG_A.id]: { data: [1] } });
		const out = await walk("x.list", baseOptions(send));
		expect(out.attempts.map((a) => [a.row, a.outcome, a.reason])).toEqual([
			[OFF.id, "refused", "newest"],
			[LEG_A.id, "answered", "fallback"]
		]);
		expect(out.row).toEqual({ id: LEG_A.id, reason: "fallback" });
	});

	test("rows that are not ready, lane-unavailable or lane-confined are skipped, named, and never sent", async () => {
		const held = mk("x.list@legacy:held", { ready: false, blockedBy: "lib-unifi#38", path: null });
		const send = fakeSend({ [LEG_A.id]: { data: [1] } });
		const out = await walk(
			"x.list",
			baseOptions(send, { table: [OFF, held, LEG_A, LEG_B], lanes: { official: false }, confine: { lane: "legacy", family: "a" } })
		);
		expect(send.calls.map((c) => c.id)).toEqual([LEG_A.id]);
		expect(out.skipped).toEqual([
			{ row: OFF.id, why: "lane-unavailable" },
			{ row: held.id, why: "not-ready", blockedBy: "lib-unifi#38" },
			{ row: LEG_B.id, why: "lane-confined" }
		]);
	});

	test("family confinement never applies to official rows (their families are coarse)", async () => {
		const send = fakeSend({ [OFF.id]: { data: [1] } });
		const out = await walk("x.list", baseOptions(send, { confine: { family: "a" } }));
		expect(out.row.id).toBe(OFF.id);
		expect(out.skipped).toEqual([{ row: LEG_B.id, why: "lane-confined" }]);
	});

	test("a pinned row is the only one tried; its refusal ends the walk with the controller's own error", async () => {
		const error = refused(LEG_B);
		const send = fakeSend({ [LEG_B.id]: error });
		await expect(walk("x.list", baseOptions(send, { pin: LEG_B.id }))).rejects.toBe(error);
		expect(send.calls.map((c) => c.id)).toEqual([LEG_B.id]);
		expect(error.attempts).toHaveLength(1);
	});

	test("a pin naming no candidate is unavailable and sends nothing", async () => {
		const send = fakeSend({});
		await expect(walk("x.list", baseOptions(send, { pin: "x.list@legacy:nope" }))).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE"
		});
		expect(send.calls).toEqual([]);
	});

	test("no candidates at all: CAPABILITY_UNAVAILABLE with no attempts and the skipped rows named", async () => {
		const held = mk("x.list@legacy:held", { ready: false, blockedBy: "lib-unifi#38", path: null });
		const send = fakeSend({});
		const error = await walk("x.list", baseOptions(send, { table: [held] })).catch((e) => e);
		expect(error).toBeInstanceOf(CapabilityError);
		expect(error).toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "x.list", attempts: [] });
		expect(error.skipped).toEqual([{ row: held.id, why: "not-ready", blockedBy: "lib-unifi#38" }]);
		expect(send.calls).toEqual([]);
	});

	test("an op with no rows is unavailable too", async () => {
		await expect(walk("nothing.here", baseOptions(fakeSend({})))).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE", attempts: [] });
	});
});

describe("refusal walks on, terminal never does", () => {
	test.each([
		["401", () => fail(OFF, 401), "not-applied"],
		["403", () => fail(OFF, 403), "not-applied"],
		["409", () => fail(OFF, 409), "not-applied"],
		["422", () => fail(OFF, 422), "not-applied"],
		["429", () => fail(OFF, 429), "not-applied"],
		["500", () => fail(OFF, 500), "unknown"],
		["503", () => fail(OFF, 503), "unknown"],
		["a timeout", () => Object.assign(new TransportError("TRANSPORT_REQUEST_FAILED", "timed out"), { route: OFF.id }), "unknown"],
		["a TLS pin failure", () => new TlsPinError("TLS_PIN_MISMATCH", "no pin matched", { host: "192.0.2.1", port: 443 }), "not-applied"],
		["the shutdown refusal", () => new TransportError("TRANSPORT_NOT_REGISTERED", "the instance is shut down"), "not-applied"],
		["a 404 with no route tag", () => new ApiError(404, null, "no site matching"), "not-applied"],
		["a 404 tagged for another row", () => fail(LEG_A, 404), "not-applied"],
		["an official 400 .validation.", () => fail(OFF, 400, "api.validation.bad-body"), "not-applied"]
	])("%s stops the walk on the first row and is rethrown as it came", async (_, make, writeState) => {
		const first = make();
		const send = fakeSend({ [OFF.id]: first, [LEG_A.id]: { data: [1] }, [LEG_B.id]: { data: [1] } });
		const options = baseOptions(send, { table: [mk(OFF.id, { ...OFF, kind: "create", method: "POST" }), LEG_A, LEG_B] });
		const caught = await walk("x.list", options).catch((e) => e);
		expect(send.calls.map((c) => c.id)).toEqual([OFF.id]);
		expect(caught).toBe(first);
		expect(caught.attempts).toHaveLength(1);
		expect(caught.attempts[0].outcome).toBe("terminal");
		expect(caught.writeState).toBe(writeState);
	});

	test("a 2xx auth-code envelope on a legacy row is terminal: the walk throws an error built from it and goes no further", async () => {
		const send = fakeSend({
			[LEG_A.id]: { meta: { rc: "error", msg: "api.err.LoginRequired" }, data: [{ x_password: "doc-secret" }] },
			[LEG_B.id]: { data: [1] }
		});
		const caught = await walk(
			"x.list",
			baseOptions(send, { table: [mk(LEG_A.id, { ...LEG_A, kind: "update", method: "PUT" }), LEG_B] })
		).catch((e) => e);
		expect(send.calls.map((c) => c.id)).toEqual([LEG_A.id]);
		expect(caught).toBeInstanceOf(ApiError);
		expect(caught).toMatchObject({ controllerCode: "api.err.LoginRequired", writeState: "not-applied" });
		expect(JSON.stringify(caught.attempts)).not.toContain("doc-secret");
	});

	test("a terminal error on a read carries attempts but no writeState", async () => {
		const send = fakeSend({ [OFF.id]: fail(OFF, 500) });
		const caught = await walk("x.list", baseOptions(send)).catch((e) => e);
		expect(caught.attempts).toHaveLength(1);
		expect(caught).not.toHaveProperty("writeState");
	});

	test("a terminal error after earlier refusals reports them all", async () => {
		const send = fakeSend({ [OFF.id]: refused(OFF), [LEG_A.id]: fail(LEG_A, 503) });
		const caught = await walk("x.list", baseOptions(send)).catch((e) => e);
		expect(idsOf(caught.attempts)).toEqual([OFF.id, LEG_A.id]);
		expect(caught.attempts.map((a) => a.outcome)).toEqual(["refused", "terminal"]);
		expect(send.calls).toHaveLength(2);
	});

	test.each([
		["404", () => refused(OFF)],
		["405", () => fail(OFF, 405)],
		["400", () => fail(OFF, 400)],
		["a legacy 2xx rc error", () => ({ meta: { rc: "error", msg: "api.err.Invalid" } })]
	])("a refusal (%s) walks to the next row", async (_, make) => {
		const send = fakeSend({ [OFF.id]: make(), [LEG_A.id]: { data: [1] } });
		const out = await walk("x.list", baseOptions(send, { table: [mk(OFF.id, { ...OFF, lane: "legacy", family: "z" }), LEG_A, LEG_B] }));
		expect(out.row.id).toBe(LEG_A.id);
	});

	test("a refusal on a write walks on too, and the answering row is reported", async () => {
		const create = (row) => ({ ...row, kind: "create", method: "POST" });
		const send = fakeSend({ [OFF.id]: refused(OFF), [LEG_A.id]: { data: [{ _id: "doc-1" }] } });
		const out = await walk("x.list", baseOptions(send, { table: [create(OFF), create(LEG_A), create(LEG_B)] }));
		expect(out.row.id).toBe(LEG_A.id);
		expect(send.calls).toHaveLength(2);
	});
});

describe("the per-instance row cache", () => {
	test("an answer is cached against the op and site, row only", async () => {
		await walk("x.list", baseOptions(fakeSend({ [OFF.id]: refused(OFF), [LEG_A.id]: { data: [1] } })));
		const entry = rowCache.get("default", "x.list", "e1");
		expect(entry).toMatchObject({ rowId: LEG_A.id, epoch: "e1", reason: "fallback" });
		expect(Object.keys(entry).sort()).toEqual(["at", "attempts", "epoch", "reason", "rowId"]);
		expect(JSON.stringify(entry)).not.toContain("data");
	});

	test("the cached row goes first on the next call, reason cached, and nothing else is sent", async () => {
		await walk("x.list", baseOptions(fakeSend({ [OFF.id]: refused(OFF), [LEG_A.id]: { data: [1] } })));
		const send = fakeSend({ [LEG_A.id]: { data: [2] } });
		const out = await walk("x.list", baseOptions(send));
		expect(send.calls.map((c) => c.id)).toEqual([LEG_A.id]);
		expect(out.row).toEqual({ id: LEG_A.id, reason: "cached" });
	});

	test("the cache is per site and per op", async () => {
		await walk("x.list", baseOptions(fakeSend({ [OFF.id]: refused(OFF), [LEG_A.id]: { data: [1] } })));
		const send = fakeSend({ [OFF.id]: { data: [1] } });
		const out = await walk("x.list", baseOptions(send, { siteKey: "example-site" }));
		expect(out.row.reason).toBe("newest");
		expect(rowCache.get("default", "x.list", "e1")).not.toBe(null);
	});

	test("a refusal from the cached row evicts it before the walk continues, and the answering row replaces it", async () => {
		await walk("x.list", baseOptions(fakeSend({ [OFF.id]: refused(OFF), [LEG_A.id]: { data: [1] } })));
		const send = fakeSend({ [LEG_A.id]: refused(LEG_A), [OFF.id]: refused(OFF), [LEG_B.id]: { data: [3] } });
		const out = await walk("x.list", baseOptions(send));
		expect(send.calls.map((c) => c.id)).toEqual([LEG_A.id, OFF.id, LEG_B.id]);
		expect(out.attempts[0].reason).toBe("cached");
		expect(rowCache.get("default", "x.list", "e1").rowId).toBe(LEG_B.id);
	});

	test("an eviction on a refusal holds even when nothing answers afterwards", async () => {
		await walk("x.list", baseOptions(fakeSend({ [LEG_A.id]: { data: [1] }, [OFF.id]: refused(OFF) })));
		expect(rowCache.get("default", "x.list", "e1").rowId).toBe(LEG_A.id);
		const send = fakeSend({ [LEG_A.id]: refused(LEG_A), [OFF.id]: refused(OFF), [LEG_B.id]: refused(LEG_B) });
		await walk("x.list", baseOptions(send)).catch(() => {});
		expect(rowCache.get("default", "x.list", "e1")).toBe(null);
	});

	test.each([
		["a 500", () => fail(LEG_A, 500)],
		["a timeout", () => Object.assign(new TransportError("TRANSPORT_REQUEST_FAILED", "timed out"), { route: LEG_A.id })],
		["a TLS pin failure", () => new TlsPinError("TLS_PIN_MISMATCH", "no pin matched")],
		["a 401", () => fail(LEG_A, 401)]
	])("a terminal error (%s) does not touch the cache", async (_, make) => {
		await walk("x.list", baseOptions(fakeSend({ [LEG_A.id]: { data: [1] }, [OFF.id]: refused(OFF) })));
		const send = fakeSend({ [LEG_A.id]: make() });
		await walk("x.list", baseOptions(send)).catch(() => {});
		expect(rowCache.get("default", "x.list", "e1")?.rowId).toBe(LEG_A.id);
	});

	test("a different epoch token ignores the entry and deletes it, even when the walk then fails", async () => {
		await walk("x.list", baseOptions(fakeSend({ [OFF.id]: refused(OFF), [LEG_A.id]: { data: [1] } })));
		const send = fakeSend({ [OFF.id]: fail(OFF, 500) });
		await walk("x.list", baseOptions(send, { epoch: "e2" })).catch(() => {});
		expect(send.calls.map((c) => c.id)).toEqual([OFF.id]);
		expect(rowCache.get("default", "x.list")).toBe(null);
	});

	test("a different epoch token starts over, and the new answer is cached under the new token", async () => {
		await walk("x.list", baseOptions(fakeSend({ [OFF.id]: refused(OFF), [LEG_A.id]: { data: [1] } })));
		const out = await walk("x.list", baseOptions(fakeSend({ [OFF.id]: { data: [1] } }), { epoch: "e2" }));
		expect(out.row.reason).toBe("newest");
		expect(rowCache.get("default", "x.list", "e1")).toBe(null);
		expect(rowCache.get("default", "x.list", "e2").rowId).toBe(OFF.id);
	});

	test("a refresh or re-login (the epoch token changes) invalidates, through the real token", async () => {
		const before = epochToken(1);
		await walk("x.list", baseOptions(fakeSend({ [OFF.id]: refused(OFF), [LEG_A.id]: { data: [1] } }), { epoch: before }));
		expect(await walk("x.list", baseOptions(fakeSend({ [LEG_A.id]: { data: [1] } }), { epoch: epochToken(1) }))).toMatchObject({
			row: { reason: "cached" }
		});
		const afterLogin = epochToken(2);
		const out = await walk("x.list", baseOptions(fakeSend({ [OFF.id]: { data: [1] } }), { epoch: afterLogin }));
		expect(out.row.reason).toBe("newest");
		bumpEpoch();
		const out2 = await walk("x.list", baseOptions(fakeSend({ [OFF.id]: { data: [1] } }), { epoch: epochToken(2) }));
		expect(out2.row.reason).toBe("newest");
	});

	test("a cached row that is no longer a candidate is ignored (confined, not ready) and the walk proceeds", async () => {
		await walk("x.list", baseOptions(fakeSend({ [OFF.id]: refused(OFF), [LEG_B.id]: { data: [1] } }), { table: [OFF, LEG_B, LEG_A] }));
		const send = fakeSend({ [LEG_A.id]: { data: [1] } });
		const out = await walk("x.list", baseOptions(send, { confine: { lane: "legacy", family: "a" } }));
		expect(out.row.id).toBe(LEG_A.id);
		expect(out.row.reason).not.toBe("cached");
	});

	test("a cached row id the table no longer has is dropped", async () => {
		rowCache.set("default", "x.list", {
			rowId: "x.list@legacy:gone",
			epoch: "e1",
			reason: "newest",
			attempts: [],
			at: "2026-01-01T00:00:00.000Z"
		});
		const out = await walk("x.list", baseOptions(fakeSend({ [OFF.id]: { data: [1] } })));
		expect(out.row.reason).toBe("newest");
	});

	test("an empty answer from the cached row is not a refusal: it is not evicted", async () => {
		const inconclusive = (row) => ({ ...row, empty: "inconclusive" });
		const table = [inconclusive(OFF), inconclusive(LEG_A)];
		await walk("x.list", baseOptions(fakeSend({ [OFF.id]: refused(OFF), [LEG_A.id]: { data: [1] } }), { table }));
		const send = fakeSend({ [LEG_A.id]: { data: [] }, [OFF.id]: { data: [] } });
		await expect(walk("x.list", baseOptions(send, { table }))).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		expect(send.calls.map((c) => c.id)).toEqual([LEG_A.id, OFF.id]);
		expect(rowCache.get("default", "x.list", "e1")?.rowId).toBe(LEG_A.id);
	});

	test("an injected cache is used instead of the session one", async () => {
		const store = new Map();
		const cache = {
			get: (site, op) => store.get(`${site}|${op}`) ?? null,
			set: (site, op, entry) => store.set(`${site}|${op}`, entry),
			delete: (site, op) => store.delete(`${site}|${op}`),
			entries: (site) =>
				[...store.entries()].filter(([key]) => key.startsWith(`${site}|`)).map(([key, entry]) => [key.slice(site.length + 1), entry])
		};
		await walk("x.list", baseOptions(fakeSend({ [OFF.id]: { data: [1] } }), { cache }));
		expect(store.get("default|x.list").rowId).toBe(OFF.id);
		expect(rowCache.get("default", "x.list", "e1")).toBe(null);
	});

	/** The x.list rows as id-bearing rows: only id-bearing, write and confined ops use family affinity (Q6). */
	const idRows = (rows) => rows.map((r) => ({ ...r, path: `${r.path}/{id}` }));
	const sibling = (id, over = {}) => mk(id, { op: "r.get", family: "b", path: "api/s/{site}/rest/r/{id}", ...over });
	const entryFor = (row, over = {}) => ({
		rowId: row.id,
		epoch: "e1",
		reason: "newest",
		attempts: [],
		at: "2026-01-01T00:00:00.000Z",
		...over
	});

	test("family affinity: a legacy sibling op's cached row sets the first row of an id-bearing op, reason family-affinity", async () => {
		const radius = sibling("r.get@legacy:b");
		rowCache.set("default", "r.get", entryFor(radius));
		const send = fakeSend({ [LEG_B.id]: { data: [1] } });
		const out = await walk("x.list", baseOptions(send, { table: [...idRows(TABLE), radius] }));
		expect(send.calls.map((c) => c.id)).toEqual([LEG_B.id]);
		expect(out.row).toEqual({ id: LEG_B.id, reason: "family-affinity" });
	});

	test("a list read ignores family affinity: an unrelated legacy answer does not move it off official-first (Q6)", async () => {
		const stats = mk("s.list@legacy:b", { op: "s.list", family: "b" });
		rowCache.set("default", "s.list", entryFor(stats));
		const send = fakeSend({ [OFF.id]: { data: [1] } });
		const out = await walk("x.list", baseOptions(send, { table: [...TABLE, stats] }));
		expect(send.calls.map((c) => c.id)).toEqual([OFF.id]);
		expect(out.row).toEqual({ id: OFF.id, reason: "newest" });
	});

	test("a write op with no id in its path takes no family affinity", async () => {
		const radius = sibling("r.get@legacy:b");
		rowCache.set("default", "r.get", entryFor(radius));
		const write = (r) => ({ ...r, kind: "create", method: "POST" });
		const send = fakeSend({ [LEG_B.id]: { data: [1] } });
		const out = await walk("x.list", baseOptions(send, { table: [...TABLE.map(write), radius] }));
		expect(out.row).toEqual({ id: "x.list@official:new", reason: "newest" });
	});

	test("a confined op with no id in its path takes no family affinity", async () => {
		const radius = sibling("r.get@legacy:b");
		rowCache.set("default", "r.get", entryFor(radius));
		const send = fakeSend({ [LEG_B.id]: { data: [1] } });
		const out = await walk("x.list", baseOptions(send, { table: [...TABLE, radius], confine: { lane: "legacy" } }));
		expect(out.row).toEqual({ id: LEG_A.id, reason: "newest" });
	});

	test("affinity follows the newest matching sibling entry by time", async () => {
		const a = sibling("r.get@legacy:a", { family: "a" });
		const b = sibling("r.get@legacy:b2", { op: "r.put", family: "b" });
		rowCache.set("default", "r.get", entryFor(a, { at: "2026-01-02T00:00:00.000Z" }));
		rowCache.set("default", "r.put", entryFor(b, { at: "2026-01-03T00:00:00.000Z" }));
		const send = fakeSend({ [LEG_B.id]: { data: [1] } });
		const out = await walk("x.list", baseOptions(send, { table: [...idRows(TABLE), a, b] }));
		expect(out.row).toEqual({ id: LEG_B.id, reason: "family-affinity" });
		rowCache.set("default", "r.get", entryFor(a, { at: "2026-01-04T00:00:00.000Z" }));
		rowCache.delete("default", "x.list");
		const send2 = fakeSend({ [LEG_A.id]: { data: [1] } });
		const out2 = await walk("x.list", baseOptions(send2, { table: [...idRows(TABLE), a, b] }));
		expect(out2.row).toEqual({ id: LEG_A.id, reason: "family-affinity" });
	});

	test("a sibling's cached official row never creates affinity (official families are coarse)", async () => {
		const official = sibling("r.get@official:x", { family: "x", lane: "official" });
		rowCache.set("default", "r.get", entryFor(official));
		const send = fakeSend({ [LEG_A.id]: { data: [1] }, [OFF.id]: refused(OFF) });
		const out = await walk("x.list", baseOptions(send, { table: [...idRows([LEG_A, OFF]), official] }));
		expect(out.row.reason).not.toBe("family-affinity");
	});

	test("a stale-epoch sibling gives no affinity", async () => {
		const radius = sibling("r.get@legacy:b");
		rowCache.set("default", "r.get", entryFor(radius, { epoch: "old" }));
		const out = await walk("x.list", baseOptions(fakeSend({ [OFF.id]: { data: [1] } }), { table: [...idRows(TABLE), radius] }));
		expect(out.row.reason).toBe("newest");
	});
});

describe("payload forms (#34, moved into the walk)", () => {
	const FORMED = mk("f.set@legacy:rest", {
		kind: "update",
		method: "PUT",
		forms: ["with-network-id", "without-network-id"],
		family: "rest"
	});
	const NEXT = mk("f.set@legacy:other", { kind: "update", method: "PUT", family: "other" });
	const options = (send) => baseOptions(send, { table: [FORMED, NEXT] });

	test("the first form goes first, and the second only after a refusal of the first", async () => {
		const send = fakeSend({ [FORMED.id]: (row, ctx) => (ctx.form === "with-network-id" ? fail(row, 400) : { data: [{ ok: 1 }] }) });
		const out = await walk("f.set", options(send));
		expect(send.calls.map((c) => c.form)).toEqual(["with-network-id", "without-network-id"]);
		expect(out.form).toBe("without-network-id");
		expect(out.attempts.map((a) => [a.form, a.outcome])).toEqual([
			["with-network-id", "refused"],
			["without-network-id", "answered"]
		]);
	});

	test("an answer to the first form never sends the second", async () => {
		const send = fakeSend({ [FORMED.id]: { data: [1] } });
		const out = await walk("f.set", options(send));
		expect(send.calls.map((c) => c.form)).toEqual(["with-network-id"]);
		expect(out.form).toBe("with-network-id");
	});

	test("a rc-error envelope on the first form moves to the second form of the same row", async () => {
		const send = fakeSend({
			[FORMED.id]: (row, ctx) => (ctx.form === "with-network-id" ? { meta: { rc: "error", msg: "api.err.Invalid" } } : { data: [1] })
		});
		const out = await walk("f.set", options(send));
		expect(out.row.id).toBe(FORMED.id);
		expect(out.form).toBe("without-network-id");
	});

	test("a 404 or 405 skips the row's remaining forms and moves to the next row", async () => {
		for (const status of [404, 405]) {
			rowCache.clear();
			const send = fakeSend({ [FORMED.id]: (row) => fail(row, status), [NEXT.id]: { data: [1] } });
			const out = await walk("f.set", options(send));
			expect(send.calls.map((c) => [c.id, c.form])).toEqual([
				[FORMED.id, "with-network-id"],
				[NEXT.id, null]
			]);
			expect(out.row.id).toBe(NEXT.id);
		}
	});

	test("a terminal error on the first form stops everything: no second form, no next row", async () => {
		const send = fakeSend({ [FORMED.id]: (row) => fail(row, 500), [NEXT.id]: { data: [1] } });
		await expect(walk("f.set", options(send))).rejects.toMatchObject({ status: 500, writeState: "unknown" });
		expect(send.calls).toHaveLength(1);
	});

	test("both forms refused, then the next row answers", async () => {
		const send = fakeSend({ [FORMED.id]: (row) => fail(row, 400), [NEXT.id]: { data: [1] } });
		const out = await walk("f.set", options(send));
		expect(send.calls.map((c) => [c.id, c.form])).toEqual([
			[FORMED.id, "with-network-id"],
			[FORMED.id, "without-network-id"],
			[NEXT.id, null]
		]);
		expect(out.attempts).toHaveLength(3);
	});

	test("the form is not cached: after a fallback to the second form, the next write starts at the first again (Q9)", async () => {
		await walk(
			"f.set",
			options(fakeSend({ [FORMED.id]: (row, ctx) => (ctx.form === "with-network-id" ? fail(row, 400) : { data: [1] }) }))
		);
		const send = fakeSend({ [FORMED.id]: { data: [1] } });
		const out = await walk("f.set", options(send));
		expect(out.row.reason).toBe("cached");
		expect(send.calls.map((c) => c.form)).toEqual(["with-network-id"]);
	});

	test("one row, every form refused: that row's own error is rethrown with the attempts (a single row was tried)", async () => {
		const last = { error: null };
		const send = fakeSend({
			[FORMED.id]: (row) => (last.error = fail(row, 400))
		});
		const caught = await walk("f.set", baseOptions(send, { table: [FORMED] })).catch((e) => e);
		expect(caught).toBe(last.error);
		expect(caught.attempts).toHaveLength(2);
		expect(caught.writeState).toBe("not-applied");
	});
});

describe("batches", () => {
	const BATCHED = mk("b.create@legacy:account", { kind: "create", method: "POST", batch: true, family: "acct" });
	const OTHER = mk("b.create@legacy:v2", { kind: "create", method: "POST", batch: true, family: "v2" });
	const options = (send, size = 3, extra = {}) => baseOptions(send, { table: [OTHER, BATCHED], batch: { size }, ...extra });

	test("the first request walks; once one answers the row is pinned for the rest", async () => {
		const send = fakeSend({ [OTHER.id]: refused(OTHER), [BATCHED.id]: (row, ctx) => ({ data: [{ _id: `doc-${ctx.index}` }] }) });
		const out = await walk("b.create", options(send));
		expect(send.calls.map((c) => [c.id, c.index])).toEqual([
			[OTHER.id, 0],
			[BATCHED.id, 0],
			[BATCHED.id, 1],
			[BATCHED.id, 2]
		]);
		expect(out.data).toHaveLength(3);
		expect(out.row.id).toBe(BATCHED.id);
	});

	test("a later refusal is a BatchError, never a switch of collection", async () => {
		const send = fakeSend({ [OTHER.id]: { data: [1] }, [BATCHED.id]: (row, ctx) => (ctx.index === 1 ? refused(row) : { data: [1] }) });
		const caught = await walk("b.create", options(send, 3, { table: [BATCHED, OTHER] })).catch((e) => e);
		expect(caught).toBeInstanceOf(BatchError);
		expect(caught).toMatchObject({ failedIndex: 1, total: 3, created: [{ index: 0 }] });
		expect(caught.cause.status).toBe(404);
		expect(send.calls.map((c) => c.id)).toEqual([BATCHED.id, BATCHED.id]);
	});

	test("a terminal failure after the first answer is a BatchError too, cause intact (state unknown)", async () => {
		const timeout = (row) => Object.assign(new TransportError("TRANSPORT_REQUEST_FAILED", "timed out"), { route: row.id });
		const send = fakeSend({ [OTHER.id]: (row, ctx) => (ctx.index === 2 ? timeout(row) : { data: [1] }) });
		const caught = await walk("b.create", options(send)).catch((e) => e);
		expect(caught).toBeInstanceOf(BatchError);
		expect(caught).toMatchObject({ failedIndex: 2, total: 3, created: [{ index: 0 }, { index: 1 }] });
		expect(caught.cause).toBeInstanceOf(TransportError);
		expect(caught.attempts.at(-1).outcome).toBe("terminal");
		expect(caught.writeState).toBe("unknown");
	});

	test("a 5xx mid-batch is a BatchError with writeState unknown; a refusal mid-batch is not-applied", async () => {
		const send5 = fakeSend({ [OTHER.id]: (row, ctx) => (ctx.index === 1 ? fail(row, 502) : { data: [1] }) });
		expect(await walk("b.create", options(send5)).catch((e) => e)).toMatchObject({
			code: "BATCH_PARTIAL",
			writeState: "unknown",
			failedIndex: 1
		});
		rowCache.clear();
		const send4 = fakeSend({ [OTHER.id]: (row, ctx) => (ctx.index === 1 ? refused(row) : { data: [1] }) });
		expect(await walk("b.create", options(send4)).catch((e) => e)).toMatchObject({ code: "BATCH_PARTIAL", writeState: "not-applied" });
	});

	test("a failure on the first request is the plain error, not a BatchError (today's contract)", async () => {
		const send = fakeSend({ [OTHER.id]: (row) => fail(row, 500) });
		const caught = await walk("b.create", options(send)).catch((e) => e);
		expect(caught).not.toBeInstanceOf(BatchError);
		expect(caught.status).toBe(500);
	});

	test("created rows carry only what the summarizer returns, never the controller's answer", async () => {
		const send = fakeSend({
			[OTHER.id]: (row, ctx) => (ctx.index === 1 ? fail(row, 500) : { data: [{ _id: "doc-1", x_password: "doc-secret" }] })
		});
		const caught = await walk("b.create", options(send, 2, { batch: { size: 2, summarize: (body) => ({ _id: body.data[0]._id }) } })).catch(
			(e) => e
		);
		expect(caught.created).toEqual([{ index: 0, _id: "doc-1" }]);
		expect(JSON.stringify(caught.created)).not.toContain("doc-secret");
	});

	test("a batch option on a non-batch row is ignored: one request, one body", async () => {
		const send = fakeSend({ [LEG_A.id]: { data: [1] } });
		const out = await walk("x.list", baseOptions(send, { table: [LEG_A], batch: { size: 3 } }));
		expect(send.calls).toHaveLength(1);
		expect(out.data).toEqual({ data: [1] });
	});

	test("the row is cached when the first request answers", async () => {
		await walk("b.create", options(fakeSend({ [OTHER.id]: refused(OTHER), [BATCHED.id]: { data: [1] } })));
		expect(rowCache.get("default", "b.create", "e1").rowId).toBe(BATCHED.id);
	});
});

describe("inconclusive empty answers (Q5, #32)", () => {
	const empties = (rows) => rows.map((r) => ({ ...r, empty: "inconclusive" }));
	const table = empties([OFF, LEG_A, LEG_B]);

	test("an empty list from an inconclusive row walks on, and the later row's data is returned", async () => {
		const send = fakeSend({
			[OFF.id]: { meta: { rc: "ok" }, data: [] },
			[LEG_A.id]: refused(LEG_A),
			[LEG_B.id]: { data: [{ name: "doc-admin" }] }
		});
		const out = await walk("x.list", baseOptions(send, { table }));
		expect(out.row.id).toBe(LEG_B.id);
		expect(out.attempts.map((a) => a.outcome)).toEqual(["empty", "refused", "answered"]);
	});

	test("every row empty or refused: unavailable, never the empty list", async () => {
		const send = fakeSend({ [OFF.id]: { data: [] }, [LEG_A.id]: [], [LEG_B.id]: refused(LEG_B) });
		const caught = await walk("x.list", baseOptions(send, { table })).catch((e) => e);
		expect(caught).toBeInstanceOf(CapabilityError);
		expect(caught.code).toBe("CAPABILITY_UNAVAILABLE");
		expect(caught.attempts.map((a) => a.outcome)).toEqual(["empty", "empty", "refused"]);
	});

	test("a single inconclusive row that answers empty is unavailable (there is no error to rethrow)", async () => {
		const send = fakeSend({ [LEG_A.id]: { data: [] } });
		const caught = await walk("x.list", baseOptions(send, { table: empties([LEG_A]) })).catch((e) => e);
		expect(caught).toBeInstanceOf(CapabilityError);
		expect(caught.attempts).toHaveLength(1);
	});

	test("an empty list from a conclusive row is the answer", async () => {
		const send = fakeSend({ [OFF.id]: { data: [] } });
		const out = await walk("x.list", baseOptions(send));
		expect(out.data).toEqual({ data: [] });
		expect(send.calls).toHaveLength(1);
	});

	test("an empty answer is never cached", async () => {
		await walk("x.list", baseOptions(fakeSend({ [OFF.id]: { data: [] }, [LEG_A.id]: { data: [1] } }), { table: empties([OFF, LEG_A]) }));
		expect(rowCache.get("default", "x.list", "e1").rowId).toBe(LEG_A.id);
	});
});

describe("exhausted walks (Q1)", () => {
	test("two or more rows tried, none answered: CAPABILITY_UNAVAILABLE with the attempts and the first error as cause", async () => {
		const first = fail(OFF, 404);
		const send = fakeSend({ [OFF.id]: first, [LEG_A.id]: fail(LEG_A, 400), [LEG_B.id]: refused(LEG_B) });
		const caught = await walk("x.list", baseOptions(send)).catch((e) => e);
		expect(caught).toBeInstanceOf(CapabilityError);
		expect(caught).toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "x.list" });
		expect(caught.cause).toBe(first);
		expect(caught.attempts.map((a) => [a.row, a.status])).toEqual([
			[OFF.id, 404],
			[LEG_A.id, 400],
			[LEG_B.id, 404]
		]);
		for (const attempt of caught.attempts) expect(caught.message).toContain(`${attempt.row} (${attempt.status})`);
	});

	test("exactly one row tried: the controller's own error is rethrown as it is, plus the attempts", async () => {
		const error = fail(LEG_A, 400, "api.err.Invalid");
		const send = fakeSend({ [LEG_A.id]: error });
		const caught = await walk("x.list", baseOptions(send, { table: [LEG_A] })).catch((e) => e);
		expect(caught).toBe(error);
		expect(caught.status).toBe(400);
		expect(caught.attempts).toHaveLength(1);
	});

	test("one row tried because the others were skipped is still a single attempt", async () => {
		const send = fakeSend({ [LEG_B.id]: refused(LEG_B) });
		const caught = await walk("x.list", baseOptions(send, { confine: { lane: "legacy", family: "b" } })).catch((e) => e);
		expect(caught).toBeInstanceOf(ApiError);
	});

	test("an id route where every attempt was a 404 says the record may not exist", async () => {
		const byId = (row) => ({ ...row, lane: "legacy", path: `${row.path}/{id}` });
		const send = fakeSend({ [OFF.id]: refused(OFF), [LEG_A.id]: refused(LEG_A), [LEG_B.id]: refused(LEG_B) });
		const caught = await walk("x.list", baseOptions(send, { table: [OFF, LEG_A, LEG_B].map(byId) })).catch((e) => e);
		expect(caught.hint).toMatch(/record may not exist/i);
	});

	test("an id route that saw a 400 among the 404s gives no such hint", async () => {
		const byId = (row) => ({ ...row, lane: "legacy", path: `${row.path}/{id}` });
		const send = fakeSend({ [OFF.id]: refused(OFF), [LEG_A.id]: fail(LEG_A, 400), [LEG_B.id]: refused(LEG_B) });
		const caught = await walk("x.list", baseOptions(send, { table: [OFF, LEG_A, LEG_B].map(byId) })).catch((e) => e);
		expect(caught.hint ?? "").not.toMatch(/record may not exist/i);
	});

	test("a list route that 404s everywhere gives no record hint", async () => {
		const send = fakeSend({ [OFF.id]: refused(OFF), [LEG_A.id]: refused(LEG_A), [LEG_B.id]: refused(LEG_B) });
		const caught = await walk("x.list", baseOptions(send)).catch((e) => e);
		expect(caught.hint ?? "").not.toMatch(/record may not exist/i);
	});

	test("an exhausted write walk says nothing was applied", async () => {
		const write = (row) => ({ ...row, kind: "update", method: "PUT" });
		const send = fakeSend({ [OFF.id]: refused(OFF), [LEG_A.id]: refused(LEG_A) });
		const caught = await walk("x.list", baseOptions(send, { table: [write(OFF), write(LEG_A)] })).catch((e) => e);
		expect(caught.code).toBe("CAPABILITY_UNAVAILABLE");
		expect(caught.writeState).toBe("not-applied");
	});

	test("an exhausted read walk carries no writeState", async () => {
		const caught = await walk(
			"x.list",
			baseOptions(fakeSend({ [OFF.id]: refused(OFF), [LEG_A.id]: refused(LEG_A), [LEG_B.id]: refused(LEG_B) }))
		).catch((e) => e);
		expect(caught).not.toHaveProperty("writeState");
	});
});

describe("attempt records", () => {
	test("each carries the row, lane, method, path template, form, outcome, status, codes, reason and a duration", async () => {
		const send = fakeSend({ [OFF.id]: fail(OFF, 404, "api.not-found"), [LEG_A.id]: { data: [1] } });
		const out = await walk("x.list", baseOptions(send));
		expect(out.attempts[0]).toEqual({
			row: OFF.id,
			lane: "official",
			method: "GET",
			path: "x",
			form: null,
			outcome: "refused",
			status: 404,
			controllerCode: "api.not-found",
			errorCode: "API_ERROR",
			reason: "newest",
			ms: expect.any(Number)
		});
		expect(out.attempts[1]).toMatchObject({
			row: LEG_A.id,
			outcome: "answered",
			status: 200,
			controllerCode: null,
			errorCode: null,
			reason: "fallback"
		});
	});

	test("the duration comes from the injected clock", async () => {
		let t = 100;
		const out = await walk("x.list", baseOptions(fakeSend({ [OFF.id]: { data: [1] } }), { now: () => (t += 7) }));
		expect(out.attempts[0].ms).toBe(7);
	});

	test("attempts never carry a host, a substituted id, a body, a cookie or a token", async () => {
		const withId = { ...LEG_A, path: "api/s/{site}/rest/user/{id}" };
		const leaky = Object.assign(
			new ApiError(
				404,
				"user doc-admin@example.com, token doc-secret-token",
				"GET https://192.0.2.1/proxy/network/api/s/default/rest/user/00:00:5e:00:53:01 answered 404: doc-secret-token"
			),
			{ route: withId.id }
		);
		const send = fakeSend({ [withId.id]: leaky, [LEG_B.id]: { data: [{ x_password: "doc-secret" }], cookie: "doc-cookie" } });
		const out = await walk("x.list", baseOptions(send, { table: [withId, LEG_B] }));
		const dump = JSON.stringify(out.attempts);
		for (const secret of [
			"192.0.2.1",
			"00:00:5e:00:53:01",
			"doc-secret-token",
			"doc-secret",
			"doc-cookie",
			"doc-admin@example.com",
			"https://"
		]) {
			expect(dump, secret).not.toContain(secret);
		}
		expect(out.attempts[0].path).toBe("api/s/{site}/rest/user/{id}");
		expect(out.attempts[0].controllerCode).toBe(null);
	});

	test("the attempts on a thrown error are the same plain data", async () => {
		const send = fakeSend({ [OFF.id]: fail(OFF, 500, "api.err.Server") });
		const caught = await walk("x.list", baseOptions(send)).catch((e) => e);
		expect(caught.attempts[0]).toMatchObject({ row: OFF.id, outcome: "terminal", status: 500, controllerCode: "api.err.Server" });
	});
});

describe("dry runs", () => {
	test("send is never called; the answer names the row the walk would try first, the reason and the full order", async () => {
		const send = fakeSend({});
		const out = await walk("x.list", baseOptions(send, { dryRun: true }));
		expect(send.calls).toEqual([]);
		expect(out).toMatchObject({ dryRun: true, row: { id: OFF.id, reason: "newest" }, order: [OFF.id, LEG_A.id, LEG_B.id] });
	});

	test("the plan comes from the plan callback, built on the first row", async () => {
		const seen = [];
		const out = await walk(
			"x.list",
			baseOptions(fakeSend({}), {
				dryRun: true,
				plan: (row, ctx) => (seen.push([row.id, ctx.form]), { method: row.method, path: row.path })
			})
		);
		expect(seen).toEqual([[OFF.id, null]]);
		expect(out.plan).toEqual({ method: "GET", path: "x" });
	});

	test("the plan uses the first form of a row that has forms", async () => {
		const formed = mk("f.set@legacy:rest", { kind: "update", method: "PUT", forms: ["with-network-id", "without-network-id"] });
		const seen = [];
		await walk("f.set", baseOptions(fakeSend({}), { table: [formed], dryRun: true, plan: (row, ctx) => seen.push(ctx.form) }));
		expect(seen).toEqual(["with-network-id"]);
	});

	test("a dry run starts at the cached row, and does not write the cache", async () => {
		await walk("x.list", baseOptions(fakeSend({ [OFF.id]: refused(OFF), [LEG_A.id]: { data: [1] } })));
		const before = rowCache.get("default", "x.list", "e1");
		const out = await walk("x.list", baseOptions(fakeSend({}), { dryRun: true }));
		expect(out.row).toEqual({ id: LEG_A.id, reason: "cached" });
		expect(rowCache.get("default", "x.list", "e1")).toBe(before);
	});

	test("a dry run with no candidates is unavailable", async () => {
		await expect(walk("x.list", baseOptions(fakeSend({}), { table: [], dryRun: true }))).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE"
		});
	});
});

describe("derived rows", () => {
	const DETAIL = mk("a.get@legacy:detail", { op: "a.get", family: "d" });
	const DERIVED = mk("a.get@legacy:from-list", { op: "a.get", family: "list", derived: true, path: null });
	const table = [DETAIL, DERIVED];

	test("a derived row never reaches send: the derive callback computes it", async () => {
		const send = fakeSend({ [DETAIL.id]: refused(DETAIL) });
		const derive = async (row) => ({ picked: row.id });
		const out = await walk("a.get", baseOptions(send, { table, derive }));
		expect(send.calls.map((c) => c.id)).toEqual([DETAIL.id]);
		expect(out.data).toEqual({ picked: DERIVED.id });
		expect(out.attempts.at(-1)).toMatchObject({ row: DERIVED.id, method: null, path: null, outcome: "answered" });
	});

	test("without a derive callback the derived row is skipped and named, not attempted", async () => {
		const send = fakeSend({ [DETAIL.id]: refused(DETAIL) });
		const caught = await walk("a.get", baseOptions(send, { table })).catch((e) => e);
		expect(caught).toBeInstanceOf(ApiError);
		expect(caught.attempts).toHaveLength(1);
	});

	test("a derive failure tagged for the derived row follows the same rules; an untagged not-found is terminal", async () => {
		const send = fakeSend({ [DETAIL.id]: refused(DETAIL) });
		const notFound = new ApiError(404, null, "record not found");
		const caught = await walk(
			"a.get",
			baseOptions(send, {
				table,
				derive: async () => {
					throw notFound;
				}
			})
		).catch((e) => e);
		expect(caught).toBe(notFound);
		expect(caught.attempts.at(-1).outcome).toBe("terminal");
	});

	test("derive is never used for a row that is not derived", async () => {
		let called = 0;
		await walk("a.get", baseOptions(fakeSend({ [DETAIL.id]: { data: [1] } }), { table, derive: async () => (called += 1) }));
		expect(called).toBe(0);
	});
});

describe("against the real table", () => {
	const TEN = { surface: "unifi-os", network: { version: "10.0.162" }, os: { version: null } };

	test("admins.list on 10.x walks v2-user, stat-admin, cmd-sitemgr, rest-admin in that order and skips the not-ready console row", async () => {
		const send = fakeSend({
			"admins.list@legacy:v2-user": (row) => fail(row, 404),
			"admins.list@legacy:stat-admin": { meta: { rc: "ok" }, data: [] },
			"admins.list@legacy:cmd-sitemgr": { meta: { rc: "ok" }, data: [] },
			"admins.list@legacy:rest-admin": (row) => fail(row, 404)
		});
		const caught = await walk("admins.list", { controller: TEN, siteKey: "default", epoch: "e1", send }).catch((e) => e);
		expect(send.calls.map((c) => c.id)).toEqual([
			"admins.list@legacy:v2-user",
			"admins.list@legacy:stat-admin",
			"admins.list@legacy:cmd-sitemgr",
			"admins.list@legacy:rest-admin"
		]);
		expect(caught.code).toBe("CAPABILITY_UNAVAILABLE");
		expect(caught.attempts.map((a) => a.outcome)).toEqual(["refused", "empty", "empty", "refused"]);
		expect(caught.skipped).toEqual([{ row: "admins.list@legacy:console-users", why: "not-ready", blockedBy: expect.any(String) }]);
	});

	test("admins.list: a later row with data wins over an earlier empty one", async () => {
		const send = fakeSend({
			"admins.list@legacy:v2-user": (row) => fail(row, 404),
			"admins.list@legacy:stat-admin": { data: [] },
			"admins.list@legacy:cmd-sitemgr": { data: [{ name: "doc-admin" }] }
		});
		const out = await walk("admins.list", { controller: TEN, siteKey: "default", epoch: "e1", send });
		expect(out.row.id).toBe("admins.list@legacy:cmd-sitemgr");
	});

	test("admins.list on Network 9.3: v2-user covers and goes first", async () => {
		const send = fakeSend({ "admins.list@legacy:v2-user": { data: [{ name: "doc-admin" }] } });
		const out = await walk("admins.list", {
			controller: { surface: "unifi-os", network: { version: "9.3.0" }, os: { version: null } },
			siteKey: "default",
			epoch: "e1",
			send
		});
		expect(out.row).toEqual({ id: "admins.list@legacy:v2-user", reason: "range-match" });
	});

	test("networks.list walks official, then legacy (a list read crosses lanes)", async () => {
		const send = fakeSend({
			"networks.list@official:networks": (row) => fail(row, 404),
			"networks.list@legacy:rest-networkconf": { data: [1] }
		});
		const out = await walk("networks.list", { controller: TEN, siteKey: "default", epoch: "e1", send });
		expect(out.attempts.map((a) => a.row)).toEqual(["networks.list@official:networks", "networks.list@legacy:rest-networkconf"]);
	});

	test("a lane-confined id op stays in its lane", async () => {
		const send = fakeSend({ "networks.get@official:networks-id": (row) => fail(row, 404) });
		const caught = await walk("networks.get", {
			controller: TEN,
			siteKey: "default",
			epoch: "e1",
			send,
			confine: { lane: "official" }
		}).catch((e) => e);
		expect(send.calls.map((c) => c.id)).toEqual(["networks.get@official:networks-id"]);
		expect(caught.status).toBe(404);
	});

	test("admins.get's derived row is skipped without a derive callback", async () => {
		const send = fakeSend({ "admins.get@legacy:v2-user-id": (row) => fail(row, 404) });
		const caught = await walk("admins.get", { controller: TEN, siteKey: "default", epoch: "e1", send }).catch((e) => e);
		expect(send.calls).toHaveLength(1);
		expect(caught.status).toBe(404);
	});
});

describe("lane confinement fails closed (S2)", () => {
	const idRow = (id, over = {}) => mk(id, { path: "api/s/{site}/rest/x/{id}", ...over });
	const O = idRow("x.get@official:new", { family: "x", network: { min: "9.0", max: null }, path: "x/{id}" });
	const L1 = idRow("x.get@legacy:a", { family: "a", network: { min: "7.0", max: "9.0" } });
	const L2 = idRow("x.get@legacy:b", { family: "b", network: { min: "6.0", max: "7.0" } });
	const table = [O, L1, L2];
	const opts = (send, extra = {}) => baseOptions(send, { table, ...extra });

	test("an id-bearing op with no confine stays in the lane of the first row tried", async () => {
		const error = fail(O, 404);
		const send = fakeSend({ [O.id]: error, [L1.id]: { data: [1] } });
		const caught = await walk("x.get", opts(send)).catch((e) => e);
		expect(send.calls.map((c) => c.id)).toEqual([O.id]);
		expect(caught).toBe(error);
	});

	test("the lane is the first row's: legacy first stays legacy and walks every family", async () => {
		const send = fakeSend({ [L1.id]: refused(L1), [L2.id]: { data: [1] }, [O.id]: { data: [2] } });
		const out = await walk("x.get", opts(send, { controller: EIGHT }));
		expect(send.calls.map((c) => c.id)).toEqual([L1.id, L2.id]);
		expect(out.skipped).toEqual([{ row: O.id, why: "lane-confined" }]);
		expect(out.order).toEqual([L1.id, L2.id]);
	});

	test("the lane of a cached row decides", async () => {
		rowCache.set("default", "x.get", { rowId: L2.id, epoch: "e1", reason: "newest", attempts: [], at: "2026-01-01T00:00:00.000Z" });
		const send = fakeSend({ [L2.id]: refused(L2), [L1.id]: { data: [1] } });
		await walk("x.get", opts(send));
		expect(send.calls.map((c) => c.id)).toEqual([L2.id, L1.id]);
	});

	test("a read-modify-write op is confined even without an id in its path", async () => {
		const plain = (r) => ({ ...r, path: r.path.replace("/{id}", "") });
		const send = fakeSend({ [O.id]: refused(O), [L1.id]: { data: [1] } });
		await walk("x.get", opts(send, { table: table.map(plain), readModifyWrite: true })).catch(() => {});
		expect(send.calls.map((c) => c.id)).toEqual([O.id]);
	});

	test("a plain list read with no id still crosses lanes", async () => {
		const plain = (r) => ({ ...r, path: r.path.replace("/{id}", "") });
		const send = fakeSend({ [O.id]: refused(O), [L1.id]: { data: [1] } });
		const out = await walk("x.get", opts(send, { table: table.map(plain) }));
		expect(out.row.id).toBe(L1.id);
	});

	test("a caller's confine is not overridden", async () => {
		const send = fakeSend({ [L1.id]: refused(L1), [L2.id]: { data: [1] } });
		const out = await walk("x.get", opts(send, { confine: { lane: "legacy" } }));
		expect(out.row.id).toBe(L2.id);
	});
});

describe("skipped and epoch details", () => {
	test("rows dropped by a pin are listed as skipped with why pinned", async () => {
		const out = await walk("x.list", baseOptions(fakeSend({ [LEG_B.id]: { data: [1] } }), { pin: LEG_B.id }));
		expect(out.skipped).toEqual([
			{ row: OFF.id, why: "pinned" },
			{ row: LEG_A.id, why: "pinned" }
		]);
	});

	test("without an epoch option the walk reads the instance epoch itself, so a refresh invalidates the cache", async () => {
		const rest = baseOptions(fakeSend({ [OFF.id]: refused(OFF), [LEG_A.id]: { data: [1] } }));
		delete rest.epoch;
		await walk("x.list", rest);
		const cached = await walk("x.list", { ...rest, send: fakeSend({ [LEG_A.id]: { data: [1] } }) });
		expect(cached.row.reason).toBe("cached");
		bumpEpoch();
		const fresh = await walk("x.list", { ...rest, send: fakeSend({ [OFF.id]: { data: [1] } }) });
		expect(fresh.row.reason).toBe("newest");
	});
});
