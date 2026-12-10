/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/classify.test.vitest.mjs
 *	@Date: 2026-12-09T23:54:47-08:00 (1796889287)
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
 * @fileoverview The refusal classifier: the one place that decides whether an answer means "this route is not served here, try the next
 * row" (refused), "the controller judged the request" (terminal), or "answered". Every row of the design's classification table, both
 * lanes, plus the origin check, the empty-answer rule and the attempt-record fields.
 */

import { describe, expect, test } from "vitest";
import { classify, envelopeError, AUTH_CODES } from "../src/lib/classify.mjs";
import { ApiError, AuthError, CapabilityError, TlsPinError, TransportError, ValidationError } from "../src/lib/errors.mjs";
import { ROWS, ROWS_BY_ID } from "../src/lib/rows/table.mjs";

const LEGACY = { id: "x.list@legacy:a", op: "x.list", lane: "legacy", kind: "read", empty: "conclusive", path: "api/s/{site}/stat/x" };
const V2 = { ...LEGACY, id: "x.list@legacy:v2", path: "v2/api/site/{site}/x" };
const OFFICIAL = { id: "x.list@official:a", op: "x.list", lane: "official", kind: "read", empty: "conclusive", path: "x" };
const ADMINS = { ...LEGACY, id: "admins.list@legacy:a", op: "admins.list", empty: "inconclusive" };

/** An ApiError tagged as coming from `row`'s own request. */
const api = (status, controllerCode = null, row = LEGACY) =>
	Object.assign(new ApiError(status, controllerCode, `answered ${status}`), { route: row.id });
const err = (error, row = LEGACY) => classify({ error }, { row });

describe("answers", () => {
	test.each([
		["a normal object", { data: [{ a: 1 }] }],
		["a bare array", [{ a: 1 }]],
		["an envelope with rc ok", { meta: { rc: "ok" }, data: [{ a: 1 }] }],
		["null (an empty 2xx body)", null],
		["a v2 body without errorCode", { items: [] }]
	])("%s is answered", (_, body) => {
		expect(classify({ body }, { row: V2 })).toMatchObject({ outcome: "answered", writeState: null });
	});

	test.each(AUTH_CODES)("a 2xx meta.rc error with %s is terminal, not applied", (code) => {
		expect(classify({ body: { meta: { rc: "error", msg: code } } }, { row: LEGACY })).toMatchObject({
			outcome: "terminal",
			writeState: "not-applied",
			controllerCode: code
		});
	});

	test("a 2xx meta.rc error with NoSiteContext is terminal: every row would say the same", () => {
		expect(classify({ body: { meta: { rc: "error", msg: "api.err.NoSiteContext" } } }, { row: LEGACY })).toMatchObject({
			outcome: "terminal",
			writeState: "not-applied"
		});
	});

	test.each([["api.err.Invalid"], ["api.err.InvalidObject"], [undefined]])("a 2xx meta.rc error with %s is a refusal (#34)", (msg) => {
		expect(classify({ body: { meta: { rc: "error", msg } } }, { row: LEGACY })).toMatchObject({
			outcome: "refused",
			writeState: "not-applied"
		});
	});

	test("a 2xx v2 body carrying errorCode is a refusal, read the same way as the envelope", () => {
		expect(classify({ body: { errorCode: 404, message: "no such route" } }, { row: V2 })).toMatchObject({
			outcome: "refused",
			writeState: "not-applied"
		});
	});

	test("errorCode in a non-v2 body is data, not an error", () => {
		expect(classify({ body: { errorCode: 1 } }, { row: LEGACY }).outcome).toBe("answered");
	});

	test("an official answer is never read as an envelope", () => {
		expect(classify({ body: { meta: { rc: "error", msg: "api.err.Invalid" } } }, { row: OFFICIAL }).outcome).toBe("answered");
	});

	test("envelopeError builds the ApiError the walk throws, tagged with the row and carrying no body", () => {
		const e = envelopeError({ meta: { rc: "error", msg: "api.err.Invalid" }, data: [{ x_password: "doc-secret" }] }, LEGACY);
		expect(e).toBeInstanceOf(ApiError);
		expect(e).toMatchObject({ status: 200, controllerCode: "api.err.Invalid", route: LEGACY.id });
		expect(JSON.stringify(e)).not.toContain("doc-secret");
		expect(e.message).not.toContain("doc-secret");
		expect(envelopeError({ data: [] }, LEGACY)).toBe(null);
		expect(envelopeError({ meta: { rc: "error" } }, OFFICIAL)).toBe(null);
	});
});

describe("HTTP statuses, both lanes", () => {
	test.each([
		[404, "refused", "not-applied"],
		[405, "refused", "not-applied"],
		[400, "refused", "not-applied"],
		[401, "terminal", "not-applied"],
		[403, "terminal", "not-applied"],
		[409, "terminal", "not-applied"],
		[422, "terminal", "not-applied"],
		[429, "terminal", "not-applied"],
		[418, "terminal", "not-applied"],
		[301, "terminal", "unknown"],
		[307, "terminal", "unknown"],
		[500, "terminal", "unknown"],
		[502, "terminal", "unknown"],
		[503, "terminal", "unknown"],
		[504, "terminal", "unknown"]
	])("%i is %s with writeState %s", (status, outcome, writeState) => {
		for (const row of [LEGACY, OFFICIAL]) expect(err(api(status, null, row), row)).toMatchObject({ outcome, writeState, status });
	});

	test("an ApiError with no status at all is terminal and unknown", () => {
		expect(err(api(null))).toMatchObject({ outcome: "terminal", writeState: "unknown" });
	});
});

describe("400 edge cases (Q4)", () => {
	test("an official 400 whose ProblemDetails code contains .validation. is terminal: the route judged the body", () => {
		expect(err(api(400, "api.validation.invalid-body", OFFICIAL), OFFICIAL)).toMatchObject({
			outcome: "terminal",
			writeState: "not-applied"
		});
	});

	test("an official 400 with any other code, or none, is a refusal", () => {
		expect(err(api(400, "api.bad-request", OFFICIAL), OFFICIAL).outcome).toBe("refused");
		expect(err(api(400, null, OFFICIAL), OFFICIAL).outcome).toBe("refused");
	});

	test("the .validation. rule is official-only: a legacy 400 carrying that text still walks", () => {
		expect(err(api(400, "api.validation.x")).outcome).toBe("refused");
	});

	test.each([...AUTH_CODES, "api.err.NoSiteContext"])("a legacy 400 whose envelope code is %s is terminal", (code) => {
		expect(err(api(400, code))).toMatchObject({ outcome: "terminal", writeState: "not-applied" });
	});

	test("a legacy 400 with any other code is a refusal", () => {
		expect(err(api(400, "api.err.Invalid")).outcome).toBe("refused");
	});

	test.each([404, 405])("a legacy %i carrying an auth code or NoSiteContext is terminal, not a refusal (S3)", (status) => {
		for (const code of [...AUTH_CODES, "api.err.NoSiteContext"]) {
			expect(err(api(status, code)), `${status} ${code}`).toMatchObject({ outcome: "terminal", writeState: "not-applied" });
		}
	});

	test("a legacy 404 or 405 with any other code is still a refusal", () => {
		expect(err(api(404, "api.err.NotFound")).outcome).toBe("refused");
		expect(err(api(405, null)).outcome).toBe("refused");
	});

	test("the session-code rule is legacy-only: an official 404 with that text still walks", () => {
		expect(err(api(404, "api.err.LoginRequired", OFFICIAL), OFFICIAL).outcome).toBe("refused");
	});

	test("a session code on a 5xx keeps writeState unknown", () => {
		expect(err(api(503, "api.err.LoginRequired"))).toMatchObject({ outcome: "terminal", writeState: "unknown" });
	});
});

describe("errors that are never refusals", () => {
	test("a TransportError (network failure, timeout, unparseable body) is terminal and unknown", () => {
		const timeout = Object.assign(new TransportError("TRANSPORT_REQUEST_FAILED", "timed out"), { route: LEGACY.id });
		expect(err(timeout)).toMatchObject({ outcome: "terminal", writeState: "unknown", status: null });
	});

	test("a TransportError is terminal even without the row's tag", () => {
		expect(err(new TransportError("TRANSPORT_REQUEST_FAILED", "x"))).toMatchObject({ outcome: "terminal", writeState: "unknown" });
	});

	test("a later-page failure of an official list is terminal, whatever its status", () => {
		const page = Object.assign(new TransportError("TRANSPORT_PAGE_DRIFT", "totalCount changed"), { route: OFFICIAL.id });
		expect(err(page, OFFICIAL)).toMatchObject({ outcome: "terminal" });
		const paged404 = Object.assign(new ApiError(404, null, "page 2 gone"), { page: 2 });
		expect(err(paged404, OFFICIAL).outcome).toBe("terminal");
	});

	test("a TLS pin failure is terminal, and so is one wrapped as a cause", () => {
		const pin = new TlsPinError("TLS_PIN_MISMATCH", "no pin matched", { host: "192.0.2.1", port: 443 });
		expect(err(pin)).toMatchObject({ outcome: "terminal", writeState: "not-applied" });
		expect(err(new TransportError("TRANSPORT_REQUEST_FAILED", "wrapped", { cause: pin }))).toMatchObject({ outcome: "terminal" });
		expect(err(Object.assign(new ApiError(404, null, "x", { cause: pin }), { route: LEGACY.id })).outcome).toBe("terminal");
	});

	test("the shutdown refusal is terminal and nothing was sent", () => {
		const shutdown = new TransportError("TRANSPORT_NOT_REGISTERED", "the instance is shut down");
		expect(err(shutdown)).toMatchObject({ outcome: "terminal", writeState: "not-applied" });
	});

	test.each([
		["ValidationError", new ValidationError("VALIDATION_ID_REQUIRED", "id required")],
		["AuthError", new AuthError("AUTH_LOGIN_FAILED", "login failed")],
		["CapabilityError", new CapabilityError("CAPABILITY_UNAVAILABLE", "nope")]
	])("a %s is terminal and not applied", (_, error) => {
		expect(err(error)).toMatchObject({ outcome: "terminal", writeState: "not-applied" });
	});

	test("an error nobody recognises is terminal and unknown (never guessed to be a refusal)", () => {
		expect(err(new Error("boom"))).toMatchObject({ outcome: "terminal", writeState: "unknown" });
		expect(err("a string")).toMatchObject({ outcome: "terminal", writeState: "unknown" });
		expect(err(null)).toMatchObject({ outcome: "terminal", writeState: "unknown" });
	});
});

describe("origin check: only errors from the row's own request count as refusals", () => {
	test("a 404 with no route tag is terminal (a configuration error that happens to be 404-shaped)", () => {
		const untagged = new ApiError(404, null, "no site matching");
		expect(err(untagged)).toMatchObject({ outcome: "terminal", writeState: "not-applied", status: 404 });
	});

	test("a 404 tagged with another row's id is terminal", () => {
		expect(err(api(404, null, { id: "other@legacy:b" }))).toMatchObject({ outcome: "terminal" });
	});

	test("a 400 and a 405 without the tag are terminal too", () => {
		for (const status of [400, 405]) expect(err(new ApiError(status, null, "x")).outcome).toBe("terminal");
	});

	test("a 2xx envelope error built for another row is terminal", () => {
		const foreign = Object.assign(new ApiError(200, "api.err.Invalid", "x"), { route: "other@legacy:b" });
		expect(err(foreign).outcome).toBe("terminal");
	});

	test("the same 404 with the right tag is a refusal", () => {
		expect(err(api(404)).outcome).toBe("refused");
	});
});

describe("empty answers (Q5)", () => {
	test.each([
		["a bare empty array", []],
		["an envelope with empty data", { meta: { rc: "ok" }, data: [] }],
		["a page with empty data", { data: [], totalCount: 0 }]
	])("%s from an inconclusive row is empty", (_, body) => {
		expect(classify({ body }, { row: ADMINS })).toMatchObject({ outcome: "empty", writeState: null });
	});

	test("the same answer from a conclusive row is answered", () => {
		for (const body of [[], { data: [] }]) expect(classify({ body }, { row: LEGACY }).outcome).toBe("answered");
	});

	test("an inconclusive row with any data is answered", () => {
		expect(classify({ body: { data: [{ name: "doc-admin" }] } }, { row: ADMINS }).outcome).toBe("answered");
		expect(classify({ body: [{ name: "doc-admin" }] }, { row: ADMINS }).outcome).toBe("answered");
	});

	test("a body with no readable list from an inconclusive row is empty (S6)", () => {
		for (const body of [null, undefined, { meta: { rc: "ok" } }, { meta: { rc: "ok" }, data: null }, { data: "x" }]) {
			expect(classify({ body }, { row: ADMINS }).outcome, JSON.stringify(body)).toBe("empty");
		}
	});

	test("the same unreadable bodies from a conclusive row are answered", () => {
		for (const body of [null, { meta: { rc: "ok" } }]) expect(classify({ body }, { row: LEGACY }).outcome).toBe("answered");
	});

	test("a non-list object with no envelope keys from an inconclusive row is empty: nothing readable came back", () => {
		expect(classify({ body: { name: "doc-admin" } }, { row: ADMINS }).outcome).toBe("empty");
		expect(classify({ body: {} }, { row: ADMINS }).outcome).toBe("empty");
		expect(classify({ body: { error: { code: 1 } } }, { row: ADMINS }).outcome).toBe("empty");
		// A conclusive row keeps a bare record as its answer.
		expect(classify({ body: { name: "doc-admin" } }, { row: { ...ADMINS, empty: "conclusive" } }).outcome).toBe("answered");
	});

	test("only the admins.list rows of the real table are inconclusive", () => {
		const inconclusive = ROWS.filter((r) => r.empty === "inconclusive");
		expect(inconclusive.length).toBeGreaterThan(0);
		expect([...new Set(inconclusive.map((r) => r.op))]).toEqual(["admins.list"]);
		for (const row of ROWS.filter((r) => r.op === "admins.list")) expect(row.empty, row.id).toBe("inconclusive");
		expect(ROWS_BY_ID["admins.get@legacy:v2-user-id"].empty).toBe("conclusive");
	});
});

describe("attempt fields", () => {
	test("status, controllerCode and errorCode come back as plain data", () => {
		expect(err(api(404, "api.err.NotFound"))).toEqual({
			outcome: "refused",
			writeState: "not-applied",
			status: 404,
			controllerCode: "api.err.NotFound",
			errorCode: "API_ERROR"
		});
	});

	test("a controller message that does not look like a code is dropped, never passed on", () => {
		const out = err(api(404, "user doc-admin@example.com not found, token doc-secret-token"));
		expect(out.controllerCode).toBe(null);
		expect(JSON.stringify(out)).not.toContain("doc-secret-token");
	});

	test("a transport error reports its own code and no status", () => {
		expect(err(new TransportError("TRANSPORT_REQUEST_FAILED", "x"))).toMatchObject({ status: null, errorCode: "TRANSPORT_REQUEST_FAILED" });
	});
});
