/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/rows/table.mjs
 *	@Date: 2026-12-09T23:34:40-08:00 (1796888080)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T19:24:37-08:00 (1797132277)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The row table: every route lib-unifi can send, legacy and official, one row per operation, lane, surface and range —
 * assembled from the version drivers in `../drivers/` (lib-unifi#63). The drivers hold the rows and what will differ per version;
 * `../drivers/index.mjs` keeps the explicit order of the operations and their route ids, maps each route to its driver for the docs
 * and the report, and fails to load when a route is missing on either side. The rows themselves are unchanged: pure data, frozen, no
 * functions — the closures that hold the credentials read only this data, and no function is reachable from it.
 *
 * Order within an operation is the walk order, newest first. The old endpoint table (`ENDPOINT_VERSIONS`, the `unifi_os_v2` /
 * `unifi_os_v1` / `legacy` buckets and `endpoints`) is derived from the rows' `compat` field in `compat.mjs`.
 */

/** @typedef {import("../drivers/row.mjs").Range} Range inclusive min, exclusive max, dotted numeric; {min:null,max:null} = any version */
/** @typedef {import("../drivers/row.mjs").Evidence} Evidence */
/** @typedef {import("../drivers/row.mjs").Row} Row */

import { DRIVER_ROWS } from "../drivers/index.mjs";
import { deepFreeze } from "../drivers/row.mjs";

/** Every row, in the drivers' explicit order. */
export const ROWS = deepFreeze(DRIVER_ROWS);

/** Rows by id, null-prototype so a prototype name never resolves. */
export const ROWS_BY_ID = deepFreeze(Object.assign(Object.create(null), Object.fromEntries(ROWS.map((r) => [r.id, r]))));

/**
 * The rows of one operation, in walk order (newest first).
 * @param {string} op
 * @returns {Row[]}
 */
export function rowsForOp(op) {
	return ROWS.filter((r) => r.op === op);
}
