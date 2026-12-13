/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/recorder-dedupe-check.test.vitest.mjs
 *	@Date: 2026-12-13T00:00:00-08:00 (1797148800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-13T00:00:00-08:00 (1797148800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The collapse's dedupe keeps every row whose check status differs (lib-unifi#69 dev2-nits F1): a row that is a
 * primitive-or-null name map may share its shape text with a mixed row, and dropping it as a duplicate would drop its `check`
 * pointer with it. The dedupe key therefore carries the row's own check result. Pure functions; nothing here reaches a console.
 */

import { describe, expect, test } from "vitest";
import { summarizeAnswer } from "./recorder.mjs";

/** The summarizer over one answer's JSON text. */
const shape = (value) => summarizeAnswer({ status: 200, contentType: "application/json", text: JSON.stringify(value) });

/** A mixed row: a field, a data key, and a second data key whose shape is dropped (only the first is kept). */
const B = { alicename: "x", "bob-x": "y", "carol-x": { z: 1 } };
/** A primitive-or-null name map: the same shape text as B, but it needs its check pointer. */
const A = { alicename: "admin", "bob-x": "viewer" };

describe("the collapse's dedupe keeps a name map whose shape a mixed row duplicates (lib-unifi#69 dev2-nits F1)", () => {
	test("B then A, one surviving shape each: A's check pointer stays", () => {
		const { fields, check } = shape({ m: { r1: B, r2: A }, count: 2 });
		expect(fields.m).toEqual({
			"{key}": {
				"{shapes}": [
					{ alicename: "string", "{key}": "string" },
					{ alicename: "string", "{key}": "string" }
				]
			}
		});
		expect(check).toEqual(["m.{key}.{shapes}[1]"]);
	});

	test("B then A with several shapes: A's pointer names its own index", () => {
		const { fields, check } = shape({ m: { r1: B, r2: { other: [1] }, r3: A }, count: 3 });
		expect(fields.m).toEqual({
			"{key}": {
				"{shapes}": [{ alicename: "string", "{key}": "string" }, { "{key}": ["number"] }, { alicename: "string", "{key}": "string" }]
			}
		});
		expect(check).toEqual(["m.{key}.{shapes}[2]"]);
	});

	test("A then B: the pointer names the first shape", () => {
		const { fields, check } = shape({ m: { r1: A, r2: B }, count: 2 });
		expect(fields.m).toEqual({
			"{key}": {
				"{shapes}": [
					{ alicename: "string", "{key}": "string" },
					{ alicename: "string", "{key}": "string" }
				]
			}
		});
		expect(check).toEqual(["m.{key}.{shapes}[0]"]);
	});

	test("rows with the same shape and the same check status still collapse to one shape", () => {
		const { fields, check } = shape({ m: { r1: A, r2: { alicename: "viewer", "bob-x": "admin" } }, count: 2 });
		// One distinct shape is never wrapped: the single-shape form, with the one check pointer.
		expect(fields.m).toEqual({ "{key}": { alicename: "string", "{key}": "string" } });
		expect(check).toEqual(["m.{key}"]);
	});
});
