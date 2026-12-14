/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/rows-contract-refusals.test.vitest.mjs
 *	@Date: 2026-12-13T00:00:00-08:00 (1765622400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-13T00:00:00-08:00 (1765622400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The contract suite's refusal block (lib-unifi#63 step 7a S7-2): the data check — `classify` against the row's own
 * `valid` spec — refuses a start page, `{}` and a list whose no row has the required field, for every ready row that states its
 * shape, whatever lane or driver serves it: the design's "the same tests for every driver". A row without a `valid` spec is checked
 * no further; the official rows state none yet (their page shape is checked at the transport layer, see data-check.test.vitest.mjs).
 * `classify` unit rows are covered there too; this block checks the real table.
 */

import { describe, expect, test } from "vitest";
import { classify } from "../src/lib/classify.mjs";
import { ROWS } from "../src/lib/rows/table.mjs";

describe("the contract suite: the design's wrong answers are refused (lib-unifi#63 step 7a)", () => {
	const checked = ROWS.filter((row) => row.ready && row.valid);
	const startPage = "<!DOCTYPE html><title>UniFi</title>";
	const listOf = (row, rows) => (row.valid.list === "$" ? rows : { [row.valid.list]: rows });

	test("every ready row that states its shape refuses a start page", () => {
		expect(checked.length).toBeGreaterThan(0);
		for (const row of checked) expect(classify({ body: startPage }, { row }).outcome, row.id).toBe("wrong-data");
	});

	test("every ready row that states its shape refuses `{}`", () => {
		for (const row of checked) expect(classify({ body: {} }, { row }).outcome, row.id).toBe("wrong-data");
	});

	test("every ready row that states its shape refuses a list whose no row has the required field (S7-1)", () => {
		for (const row of checked) {
			const [field] = Object.keys(row.valid.row);
			expect(field, row.id).toBeTypeOf("string");
			expect(classify({ body: listOf(row, [{ untouched: true }]) }, { row }).outcome, row.id).toBe("wrong-data");
		}
	});

	test("an empty list in the right place is not wrong, on every ready row that states its shape", () => {
		// The admins rows answer their empty list as `empty` (an empty admin list proves nothing), the rest as `answered`; neither is wrong.
		for (const row of checked) expect(classify({ body: listOf(row, []) }, { row }).outcome, row.id).not.toBe("wrong-data");
	});
});
