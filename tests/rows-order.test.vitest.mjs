/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/rows-order.test.vitest.mjs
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
 * @fileoverview The route-order safety net (lib-unifi#63 step 2): the order `orderRows` (src/lib/select.mjs) gives for every
 * operation, over every surface, version (unread and 7.3 to 12) and API availability, is the order `tests/fixtures/row-order-snapshot.json`
 * captured before any reader moves. Selection stays as it is through the #63 steps — the design keeps `select.mjs` and `walk.mjs`,
 * and only a deliberate, reviewed ordering change regenerates the fixture (`node scripts/gen-row-order-snapshot.mjs`).
 *
 * The matrix is the review's: {console, standalone, unread surface} x {unread version, 7.3, 7.4, 8.2, 9.0, 10.6.9, 12.0.1} x {both
 * lanes, official only, legacy only} x {`/info` answered or not}. The UniFi OS version is unread everywhere (no row carries an `os`
 * range today). Every ready route stays a candidate whatever covers — the snapshot pins that too, `skipped` included.
 */

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { rowsForOp, ROWS } from "../src/lib/rows/table.mjs";
import { orderRows } from "../src/lib/select.mjs";

const SNAPSHOT = JSON.parse(readFileSync(new URL("./fixtures/row-order-snapshot.json", import.meta.url), "utf8"));

/** The matrix, exactly as the generator states it. */
const SURFACES = SNAPSHOT._matrix.surfaces;
const VERSIONS = SNAPSHOT._matrix.versions;
const LANE_SETS = {
	both: { official: true, legacy: true },
	"official-only": { official: true, legacy: false },
	"legacy-only": { official: false, legacy: true }
};
const COVER_MODES = { "no-covers": false, covers: true };

const comboKey = (surface, version, laneName, coverMode) =>
	`${surface ?? "surface-unread"}|${version ?? "version-unread"}|${laneName}|${coverMode}`;

describe("the route-order snapshot", () => {
	test("says where it was taken from and carries the whole matrix", () => {
		expect(SNAPSHOT._source).toContain("lib-unifi#63 step 2");
		expect(Object.keys(SNAPSHOT.ops)).toHaveLength(new Set(ROWS.map((row) => row.op)).size);
		for (const combos of Object.values(SNAPSHOT.ops)) {
			expect(Object.keys(combos)).toHaveLength(
				SURFACES.length * VERSIONS.length * Object.keys(LANE_SETS).length * Object.keys(COVER_MODES).length
			);
		}
	});
});

describe("the row order", () => {
	for (const [op, combos] of Object.entries(SNAPSHOT.ops)) {
		test(`${op}: the same order in every combo of the matrix`, () => {
			const rows = rowsForOp(op);
			expect(rows.length, op).toBeGreaterThan(0);
			for (const surface of SURFACES) {
				for (const version of VERSIONS) {
					const controller = { surface, network: { version }, os: { version: null } };
					for (const [laneName, lanes] of Object.entries(LANE_SETS)) {
						for (const [coverMode, officialCovers] of Object.entries(COVER_MODES)) {
							const expected = combos[comboKey(surface, version, laneName, coverMode)];
							const { walk, reason, skipped } = orderRows(rows, controller, { lanes, officialCovers });
							const where = `${op} ${comboKey(surface, version, laneName, coverMode)}`;
							expect(
								walk.map((row) => row.id),
								where
							).toEqual(expected.walk);
							expect(reason, where).toBe(expected.reason);
							expect(skipped, where).toEqual(expected.skipped);
						}
					}
				}
			}
		});
	}
});
