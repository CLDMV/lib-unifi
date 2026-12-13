/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: scripts/gen-row-order-snapshot.mjs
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
 * @fileoverview Writes `tests/fixtures/row-order-snapshot.json`: the row order `orderRows` (src/lib/select.mjs) gives for every
 * operation, over every surface, version (unread and 7.3 to 12) and API availability — the safety net lib-unifi#63 step 2 pins
 * before any logic moves (DESIGN-63). `tests/rows-order.test.vitest.mjs` recomputes the order and compares it with this fixture, so
 * a change to selection that is not deliberate fails the suite. Regenerate only for a deliberate, reviewed ordering change.
 *
 * Usage: `node scripts/gen-row-order-snapshot.mjs`.
 */

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { rowsForOp, ROWS } from "../src/lib/rows/table.mjs";
import { orderRows } from "../src/lib/select.mjs";

/** The surfaces the matrix covers: a console, a standalone controller, and a surface the probe could not read. */
const SURFACES = ["unifi-os", "standalone", null];

/** The Network versions the matrix covers: unread, and 7.3 to 12 (the design's spread around the known bounds 7.4, 8.2 and 9.0). */
const VERSIONS = [null, "7.3", "7.4", "8.2", "9.0", "10.6.9", "12.0.1"];

/** The API availabilities: both lanes, the Integration API only (an API key, no legacy session), the legacy lane only. */
const LANE_SETS = [
	["both", { official: true, legacy: true }],
	["official-only", { official: true, legacy: false }],
	["legacy-only", { official: false, legacy: true }]
];

/** Whether `/info` answered, so the official rows cover whatever version was read (`officialCovers`). */
const COVER_MODES = ["no-covers", "covers"];

const comboKey = (surface, version, lanes, coverMode) =>
	`${surface ?? "surface-unread"}|${version ?? "version-unread"}|${lanes}|${coverMode}`;

const snapshot = {
	_source: "orderRows (src/lib/select.mjs) over src/lib/rows/table.mjs, captured before the readers move (lib-unifi#63 step 2)",
	_matrix: {
		surfaces: SURFACES,
		versions: VERSIONS,
		laneSets: LANE_SETS.map(([name]) => name),
		coverModes: COVER_MODES
	},
	ops: {}
};

const ops = [...new Set(ROWS.map((row) => row.op))];
for (const op of ops) {
	const rows = rowsForOp(op);
	const combos = {};
	for (const surface of SURFACES) {
		for (const version of VERSIONS) {
			const controller = { surface, network: { version }, os: { version: null } };
			for (const [laneName, lanes] of LANE_SETS) {
				for (const coverMode of COVER_MODES) {
					const { walk, reason, skipped } = orderRows(rows, controller, {
						lanes,
						officialCovers: coverMode === "covers"
					});
					combos[comboKey(surface, version, laneName, coverMode)] = {
						walk: walk.map((row) => row.id),
						reason,
						skipped
					};
				}
			}
		}
	}
	snapshot.ops[op] = combos;
}

const OUT = fileURLToPath(new URL("../tests/fixtures/row-order-snapshot.json", import.meta.url));
writeFileSync(OUT, `${JSON.stringify(snapshot, null, "\t")}\n`);
process.stdout.write(
	`row-order-snapshot.json written: ${ops.length} operations x ${SURFACES.length * VERSIONS.length * LANE_SETS.length * COVER_MODES.length} combos\n`
);
