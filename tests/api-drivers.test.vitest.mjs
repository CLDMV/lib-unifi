/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/api-drivers.test.vitest.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T20:10:00-08:00 (1797135000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The per-API files (lib-unifi#63 step 5): what the official Integration API and the controller API do differently —
 * envelope, paging, ids and refusal codes — as one file per API under the drivers, asked by the classifier, the crud helpers and the
 * leaves. The pins here are today's behaviour moved verbatim, and the rule that the old homes keep exporting what they always exported:
 * `classify.mjs` re-exports the refusal codes and the envelope reading, `normalize/dns-record.mjs` the forward type words, and the
 * bounds live in the drivers, nowhere else.
 */

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
	FORWARD_DOMAIN_TYPE,
	ID_KEY as OFFICIAL_ID_KEY,
	isValidationCode,
	OFFICIAL_ID,
	OFFICIAL_TYPES,
	officialPageShape
} from "../src/lib/drivers/official.mjs";
import {
	AUTH_CODES,
	CODE_SHAPE,
	CONTROLLER_ID,
	ID_KEY as CONTROLLER_ID_KEY,
	envelopeError,
	isSessionCode,
	LEGACY_FORWARD_TYPE,
	listAtOf,
	v2CodesOf
} from "../src/lib/drivers/controller.mjs";
import {
	AUTH_CODES as AUTH_CODES_FROM_CLASSIFY,
	CODE_SHAPE as CODE_SHAPE_FROM_CLASSIFY,
	envelopeError as envelopeErrorFromClassify,
	listAtOf as listAtOfFromClassify,
	v2CodesOf as v2CodesOfFromClassify
} from "../src/lib/classify.mjs";
import {
	FORWARD_DOMAIN_TYPE as FORWARD_FROM_DNS_RECORD,
	LEGACY_FORWARD_TYPE as LEGACY_FROM_DNS_RECORD,
	OFFICIAL_TYPES as OFFICIAL_TYPES_FROM_DNS_RECORD
} from "../src/lib/normalize/dns-record.mjs";

/** Source text without its comments, as the source checks read it. */
const codeOnly = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

describe("the official Integration API's rules", () => {
	test("carry its id shape, its id field and its DNS policy types", () => {
		expect(OFFICIAL_ID).toBeInstanceOf(RegExp);
		expect(OFFICIAL_ID.test("11111111-2222-4333-8444-555555555555")).toBe(true);
		expect(OFFICIAL_ID.test("11111111-2222-4333-8444-555555555555".toUpperCase())).toBe(true);
		expect(OFFICIAL_ID.test("5f3ac1d2e3f4a5b6c7d8e9f0")).toBe(false);
		expect(OFFICIAL_ID.test("not an id")).toBe(false);
		expect(OFFICIAL_ID_KEY).toBe("id");
		expect(FORWARD_DOMAIN_TYPE).toBe("FORWARD_DOMAIN");
		expect(OFFICIAL_TYPES).toEqual(["A_RECORD", "AAAA_RECORD", "CNAME_RECORD", "MX_RECORD", "TXT_RECORD", "SRV_RECORD", "FORWARD_DOMAIN"]);
	});

	test("say what a trustworthy paged listing looks like", () => {
		expect(officialPageShape({ data: [], totalCount: 0, count: 0 })).toBe(true);
		expect(officialPageShape({ data: [{ id: "a" }], totalCount: 1, count: 1 })).toBe(true);
		expect(officialPageShape({ data: [], totalCount: 0 })).toBe(false);
		expect(officialPageShape({ data: "no array", totalCount: 0, count: 0 })).toBe(false);
		expect(officialPageShape({ totalCount: 0, count: 0 })).toBe(false);
		expect(officialPageShape([])).toBe(false);
		expect(officialPageShape(null)).toBe(false);
	});

	test("name its validation codes: the controller judged the request, not the route", () => {
		expect(isValidationCode("v2.api.validation.required")).toBe(true);
		expect(isValidationCode("api.err.LoginRequired")).toBe(false);
		expect(isValidationCode(null)).toBe(false);
		expect(isValidationCode(400)).toBe(false);
	});
});

describe("the controller API's rules", () => {
	test("carry its id shape, its id field and its forward type word", () => {
		expect(CONTROLLER_ID).toBeInstanceOf(RegExp);
		expect(CONTROLLER_ID.test("5f3ac1d2e3f4a5b6c7d8e9f0")).toBe(true);
		expect(CONTROLLER_ID.test("5F3AC1D2E3F4A5B6C7D8E9F0")).toBe(true);
		expect(CONTROLLER_ID.test("11111111-2222-4333-8444-555555555555")).toBe(false);
		expect(CONTROLLER_ID_KEY).toBe("_id");
		expect(LEGACY_FORWARD_TYPE).toBe("forward");
	});

	test("carry its refusal codes: the session, the permission, the site", () => {
		expect(AUTH_CODES).toEqual(["api.err.LoginRequired", "api.err.NoPermission", "api.err.Unauthorized"]);
		expect(Object.isFrozen(AUTH_CODES)).toBe(true);
		expect(isSessionCode("api.err.LoginRequired")).toBe(true);
		expect(isSessionCode("api.err.NoSiteContext")).toBe(true);
		expect(isSessionCode("api.err.Unauthorized")).toBe(true);
		expect(isSessionCode("api.err.ServerError")).toBe(false);
		expect(isSessionCode(null)).toBe(false);
		expect(CODE_SHAPE.test("api.err.NoPermission")).toBe(true);
		expect(CODE_SHAPE.test("free text with names")).toBe(false);
	});

	test("read its error envelope out of a 2xx body", () => {
		const error = envelopeError({ meta: { rc: "error", msg: "api.err.NoPermission" } }, { id: "r", lane: "legacy" });
		expect(error).toBeInstanceOf(Error);
		expect(error.route).toBe("r");
		expect(error.controllerCode).toBe("api.err.NoPermission");
		expect(envelopeError({ meta: { rc: "ok" } }, { id: "r", lane: "legacy" })).toBe(null);
	});

	test("read its v2 body's codes, and say where its list hides", () => {
		expect(v2CodesOf({ code: "api.err.NoPermission", errorCode: 401 })).toEqual({
			controllerCode: "api.err.NoPermission",
			v2ErrorCode: 401
		});
		expect(v2CodesOf({ errorCode: "nope" })).toEqual({ controllerCode: "nope", v2ErrorCode: null });
		expect(listAtOf({ data: [1, 2] }, "data")).toEqual([1, 2]);
		expect(listAtOf([1, 2], "$")).toEqual([1, 2]);
		expect(listAtOf({}, "data")).toBe(null);
	});
});

describe("the old homes keep exporting what they always exported", () => {
	test("classify.mjs re-exports the refusal codes and the envelope reading, the same objects", () => {
		expect(AUTH_CODES_FROM_CLASSIFY).toBe(AUTH_CODES);
		expect(CODE_SHAPE_FROM_CLASSIFY).toBe(CODE_SHAPE);
		expect(envelopeErrorFromClassify).toBe(envelopeError);
		expect(listAtOfFromClassify).toBe(listAtOf);
		expect(v2CodesOfFromClassify).toBe(v2CodesOf);
	});

	test("normalize/dns-record.mjs re-exports the forward type words, the same values", () => {
		expect(FORWARD_FROM_DNS_RECORD).toBe(FORWARD_DOMAIN_TYPE);
		expect(LEGACY_FROM_DNS_RECORD).toBe(LEGACY_FORWARD_TYPE);
		expect(OFFICIAL_TYPES_FROM_DNS_RECORD).toBe(OFFICIAL_TYPES);
	});
});

describe("the per-API knowledge lives in the drivers, nowhere else", () => {
	test("classify.mjs asks the drivers and holds no refusal code or envelope reading of its own", () => {
		expect(read("src/lib/classify.mjs")).toContain('from "./drivers/controller.mjs"');
		expect(read("src/lib/classify.mjs")).toContain('from "./drivers/official.mjs"');
		const code = codeOnly(read("src/lib/classify.mjs"));
		expect(code, "the refusal codes").not.toContain("api.err.");
		expect(code, "the envelope reading").not.toContain("meta?.rc");
		expect(code, "the session-code rule").not.toMatch(/function isSessionCode/);
	});

	test("crud.mjs asks the drivers for the id shapes, the id fields and the page shape", () => {
		expect(read("src/lib/crud.mjs")).toContain('from "./drivers/official.mjs"');
		expect(read("src/lib/crud.mjs")).toContain('from "./drivers/controller.mjs"');
		const code = codeOnly(read("src/lib/crud.mjs"));
		expect(code, "the official id shape").not.toMatch(/[0-9a-f]\{8\}/);
		expect(code, "the controller id shape").not.toMatch(/\{24\}/);
		expect(code, "the paged envelope shape").toContain("officialPageShape(body)");
		expect(code, "the paged envelope shape").not.toContain('typeof body.totalCount !== "number"');
	});

	test("the DNS normalizer asks the drivers for the type words", () => {
		const code = codeOnly(read("src/lib/normalize/dns-record.mjs"));
		expect(code, "the official forward type word").not.toContain('"FORWARD_DOMAIN"');
		expect(code, "the legacy forward type word").not.toContain('"forward"');
	});
});
