/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/rows-drivers.test.vitest.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T19:24:48-08:00 (1797132288)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The assembly of the route table from the version drivers (lib-unifi#63, step 1). The table must be the same list in
 * the same order as the snapshot taken before the routes moved out of `rows/table.mjs` — any drift fails here. The assembly's own
 * rules are tested directly: a route missing on either side (named in the list but held by no driver, or held by a driver but not
 * named in the list) stops the library from loading. And the property the credential closures rely on: no driver function file is
 * reachable from the table — its import graph carries only the `.routes.mjs` data files, `drivers/index.mjs`, `drivers/row.mjs` and
 * `drivers/network/facts.mjs`.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { assembleRows, DRIVER_OF } from "../src/lib/drivers/index.mjs";
import { ROWS } from "../src/lib/rows/table.mjs";

describe("the assembled table", () => {
	const snapshot = JSON.parse(readFileSync(new URL("./fixtures/rows-snapshot.json", import.meta.url), "utf8"));

	test("is the same list, in the same order, as the table captured before the routes moved into the drivers", () => {
		expect(snapshot.rows).toHaveLength(ROWS.length);
		expect(ROWS.map((row) => row.id)).toEqual(snapshot.rows.map((row) => row.id));
		for (let i = 0; i < ROWS.length; i += 1) expect(ROWS[i], `row ${i}: ${ROWS[i].id}`).toEqual(snapshot.rows[i]);
	});

	test("the snapshot says where it was taken from", () => {
		expect(snapshot.source).toContain("b2788a1");
	});
});

describe("the drivers' assembly", () => {
	test("a route named in the list but held by no driver stops the library from loading", () => {
		expect(() => assembleRows([["a", ["a@legacy:missing"]]], [{ name: "fake/driver", rows: [{ id: "a@legacy:other", op: "a" }] }])).toThrow(
			/which no driver holds/
		);
	});

	test("a route a driver holds but the list does not name stops the library from loading", () => {
		expect(() =>
			assembleRows(
				[["a", ["a@legacy:x"]]],
				[
					{
						name: "fake/driver",
						rows: [
							{ id: "a@legacy:x", op: "a" },
							{ id: "a@legacy:y", op: "a" }
						]
					}
				]
			)
		).toThrow(/which the operations list does not name/);
	});

	test("a route listed under the wrong operation stops the library from loading", () => {
		expect(() => assembleRows([["b", ["a@legacy:x"]]], [{ name: "fake/driver", rows: [{ id: "a@legacy:x", op: "a" }] }])).toThrow(
			/its operation is a/
		);
	});

	test("a route listed twice stops the library from loading", () => {
		expect(() =>
			assembleRows(
				[
					["a", ["a@legacy:x"]],
					["a", ["a@legacy:x"]]
				],
				[{ name: "fake/driver", rows: [{ id: "a@legacy:x", op: "a" }] }]
			)
		).toThrow(/listed twice/);
	});

	test("a route held by two drivers stops the library from loading", () => {
		expect(() =>
			assembleRows(
				[["a", ["a@legacy:x"]]],
				[
					{ name: "fake/one", rows: [{ id: "a@legacy:x", op: "a" }] },
					{ name: "fake/two", rows: [{ id: "a@legacy:x", op: "a" }] }
				]
			)
		).toThrow(/held by two drivers/);
	});
});

describe("the route-to-driver map", () => {
	test("names a driver for every row, and nothing else", () => {
		expect(Object.keys(DRIVER_OF)).toHaveLength(ROWS.length);
		for (const row of ROWS) {
			expect(typeof DRIVER_OF[row.id], row.id).toBe("string");
			expect(DRIVER_OF[row.id], row.id).toMatch(/^[a-z][a-z0-9.-]*(\/[a-z0-9.-]+)*$/);
		}
	});

	test("every driver is two files: the route data and the functions beside it", () => {
		const names = [...new Set(Object.values(DRIVER_OF))];
		expect(names.length).toBeGreaterThan(0);
		for (const name of names) {
			const folder = resolve(fileURLToPath(new URL("../src/lib/drivers/", import.meta.url)), name);
			expect(existsSync(`${folder}.routes.mjs`), `${name}.routes.mjs`).toBe(true);
			expect(existsSync(`${folder}.mjs`), `${name}.mjs`).toBe(true);
		}
	});
});

describe("the table's import graph", () => {
	/** The only non-`.routes.mjs` files the table may reach: the index, the shared row builders and the facts (data, from step 4). */
	const DATA_FILES = new Set(["index.mjs", "row.mjs", "facts.mjs"]);

	const importsOf = (file, seen = new Set()) => {
		if (seen.has(file)) return seen;
		seen.add(file);
		const text = readFileSync(file, "utf8");
		for (const [, spec] of text.matchAll(/from\s*["']([^"']+)["']/g)) {
			if (!spec.startsWith(".")) continue;
			const target = resolve(dirname(file), spec);
			importsOf(target, seen);
		}
		return seen;
	};

	test("reaches no driver function file: only the .routes.mjs data files and the index, the row builders and the facts", () => {
		const table = fileURLToPath(new URL("../src/lib/rows/table.mjs", import.meta.url));
		const graph = importsOf(table);
		expect(graph.size).toBeGreaterThan(1);
		for (const file of graph) {
			const isTable = file.endsWith("rows/table.mjs");
			const isRoutes = file.endsWith(".routes.mjs");
			const isData = DATA_FILES.has(file.split("/").pop());
			const inDrivers = file.includes("/drivers/");
			const ok = isTable || (inDrivers && (isRoutes || isData));
			if (!ok) throw new Error(`the table's import graph reaches ${file}, which holds driver code`);
			expect(ok, file).toBe(true);
		}
	});
});
