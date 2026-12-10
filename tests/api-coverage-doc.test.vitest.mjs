/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/api-coverage-doc.test.vitest.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:00:00-08:00 (1796889600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview `docs/api-coverage.md` carries a generated section: the row table and the fallback rule, written by
 * `scripts/gen-api-coverage.mjs` from `src/lib/rows/table.mjs` (lib-unifi#33 stage 11). The committed doc must be what the generator
 * writes, so a change to the table that is not followed by `npm run docs:coverage` fails here.
 */

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { ROWS } from "../src/lib/rows/table.mjs";
import { BEGIN, END, renderApiCoverage } from "../scripts/gen-api-coverage.mjs";

const doc = readFileSync(new URL("../docs/api-coverage.md", import.meta.url), "utf8");

describe("the committed coverage doc", () => {
	test("is what the generator writes from the table", () => {
		expect(renderApiCoverage(doc, ROWS)).toBe(doc);
	});

	test("lists every row of the table, by id", () => {
		for (const row of ROWS) expect(doc, row.id).toContain(`\`${row.id}\``);
	});

	test("states the fallback rule", () => {
		for (const part of [
			"Fallback rule",
			"official first",
			"stay in the lane",
			"404 or 405",
			"only after every row",
			"not-applied",
			"unknown"
		]) {
			expect(doc, part).toContain(part);
		}
	});

	test("keeps what is written by hand outside the generated section", () => {
		const start = doc.indexOf(BEGIN);
		const end = doc.indexOf(END);
		expect(start).toBeGreaterThan(0);
		expect(end).toBeGreaterThan(start);
		expect(doc.slice(0, start)).toContain("# API coverage inventory");
	});
});

describe("the generator", () => {
	test("rewrites a generated section that was edited by hand back to what the table says", () => {
		const tampered = doc.replace("`wlans.list@official:wifi-broadcasts`", "`wlans.list@official:something-else`");
		expect(tampered).not.toBe(doc);
		expect(renderApiCoverage(tampered, ROWS)).toBe(doc);
	});

	test("follows the table: a changed row changes the output", () => {
		const changed = ROWS.map((row) => (row.id === "wlans.list@official:wifi-broadcasts" ? { ...row, path: "wifi/other-path" } : row));
		const out = renderApiCoverage(doc, changed);
		expect(out).not.toBe(doc);
		expect(out).toContain("`GET wifi/other-path`");
	});

	test("leaves the text outside the markers alone", () => {
		const prefixed = `intro line\n\n${doc}\ntrailing line\n`;
		const out = renderApiCoverage(prefixed, ROWS);
		expect(out.startsWith("intro line\n\n")).toBe(true);
		expect(out.endsWith("\ntrailing line\n")).toBe(true);
	});

	test("refuses a doc with no generated section, rather than appending a second one", () => {
		expect(() => renderApiCoverage("# a doc\n", ROWS)).toThrow(/generated section/);
	});
});
