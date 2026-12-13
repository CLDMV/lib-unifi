/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/rows-handlers.test.vitest.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797110400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-12T00:00:00-08:00 (1797110400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The handlers' assembly (lib-unifi#63 step 3): the route functions live in the drivers' `<name>.mjs` files, keyed by
 * route id, and `rows/handlers.mjs` maps them together. The assembly's own rules are tested here — a function for a route the table
 * does not hold, for a route that is not ready, or held by two drivers, or with neither a reader nor a builder, fails the suite.
 * What each reader and builder *does* is the contract suite's business (`tests/rows-contract.test.vitest.mjs`).
 */

import { describe, expect, test } from "vitest";
import { handlerFor, assembleHandlers } from "../src/lib/rows/handlers.mjs";
import { ROWS_BY_ID, ROWS } from "../src/lib/rows/table.mjs";

describe("the assembled handlers", () => {
	test("every handler belongs to a ready route the table holds", () => {
		const handlerIds = ROWS.map((row) => row.id).filter((id) => handlerFor(id) !== null);
		expect(handlerIds.length).toBeGreaterThan(0);
		for (const id of handlerIds) {
			expect(ROWS_BY_ID[id], id).toBeDefined();
			expect(ROWS_BY_ID[id].ready, id).toBe(true);
		}
	});

	test("every handler has a reader, a builder, or both", () => {
		for (const row of ROWS) {
			const handler = handlerFor(row.id);
			if (!handler) continue;
			expect(typeof handler.normalise === "function" || typeof handler.build === "function", row.id).toBe(true);
		}
	});

	test("a route with no functions answers through no handler", () => {
		expect(handlerFor("no.such.route@legacy:anywhere")).toBe(null);
	});
});

describe("the handlers' assembly", () => {
	/** A stand-in driver: the assembly reads the route-id entries, nothing else. */
	const driver = (entries) => entries;

	test("a route with functions in two drivers stops the assembly", () => {
		const entry = { build: () => ({}) };
		expect(() => assembleHandlers([driver({ "x@legacy:y": entry }), driver({ "x@legacy:y": entry })])).toThrow(/functions in two drivers/);
	});

	test("an entry with neither a reader nor a builder stops the assembly", () => {
		expect(() => assembleHandlers([driver({ "x@legacy:y": {} })])).toThrow(/neither a reader nor a builder/);
		expect(() => assembleHandlers([driver({ "x@legacy:y": null })])).toThrow(/neither a reader nor a builder/);
	});

	test("a reader becomes the collection's normalise; a builder is passed through as it is", async () => {
		const handlers = assembleHandlers([
			driver({ "x@legacy:y": { read: (row) => row?.id ?? null }, "z@legacy:w": { build: () => "body" } })
		]);
		expect(handlers["x@legacy:y"].normalise([{ id: "one" }, null, { id: "two" }])).toEqual(["one", "two"]);
		// A body that is not a list comes back as it came, as today.
		expect(handlers["x@legacy:y"].normalise("not a list")).toBe("not a list");
		expect(handlers["x@legacy:y"].build).toBeUndefined();
		expect(await handlers["z@legacy:w"].build({})).toBe("body");
		expect(handlers["z@legacy:w"].normalise).toBeUndefined();
	});
});
