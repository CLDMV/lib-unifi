/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/select.mjs
 *	@Date: 2026-12-09T23:36:58-08:00 (1796888218)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T23:37:22-08:00 (1796888242)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Row selection: which rows cover a controller, which is the most specific, and the order the walk tries them in.
 * Pure functions, no I/O. Nothing calls them yet.
 *
 * The rule: the most specific covering row first, ties by table order; then every other candidate in table order (newest to oldest).
 * When no row covers the controller the walk starts at the newest candidate. A row with an unbounded Network range covers an unknown
 * version; a bounded one never does; a row with an unknown range (`network: null`) never covers and is reached only by the walk.
 */

import { compareVersions, inRange } from "./version.mjs";

/**
 * @typedef {object} Controller what the probe learned (the report's `controller` block); every part may be missing or null
 * @property {"unifi-os"|"standalone"|null} [surface]
 * @property {{ version?: string|null }} [network]
 * @property {{ version?: string|null }} [os]
 */

/**
 * Whether a row covers a controller.
 * @param {import("./rows/table.mjs").Row} row
 * @param {Controller|null|undefined} controller
 * @returns {boolean}
 */
export function covers(row, controller) {
	const surface = controller?.surface ?? null;
	if (row.surface !== "any" && row.surface !== surface) return false;
	if (row.network === null) return false;
	if (!inRange(controller?.network?.version ?? null, row.network)) return false;
	if (row.os !== null && !inRange(controller?.os?.version ?? null, row.os)) return false;
	return true;
}

/** How many bounds a range has: 0 (any version), 1 or 2. */
const bounds = (range) => (range.min !== null ? 1 : 0) + (range.max !== null ? 1 : 0);

/** Whether range `a` lies inside range `b` (both fully bounded). */
const nestedIn = (a, b) => compareVersions(a.min, b.min) >= 0 && compareVersions(a.max, b.max) <= 0;

/**
 * Whether row `a` is strictly more specific than row `b`: more bounds wins; between two fully bounded ranges the narrower (nested)
 * one wins; anything else is a tie, and the caller falls back to table order.
 * @param {import("./rows/table.mjs").Row} a
 * @param {import("./rows/table.mjs").Row} b
 * @returns {boolean}
 */
function moreSpecific(a, b) {
	const x = bounds(a.network);
	const y = bounds(b.network);
	if (x !== y) return x > y;
	if (x === 2) return nestedIn(a.network, b.network) && !nestedIn(b.network, a.network);
	return false;
}

/**
 * Orders the rows of one operation for a controller.
 *
 * Skipped rows (and why): `not-ready`, `lane-unavailable` (the lane is not usable on this instance), `lane-confined` (outside the
 * `confine` lane or family). The first reason that applies is reported.
 *
 * @param {ReadonlyArray<import("./rows/table.mjs").Row>} rows one operation's rows in table order
 * @param {Controller|null|undefined} controller
 * @param {{ lanes?: { official?: boolean, legacy?: boolean }, confine?: { lane?: string, family?: string }|null }} [options]
 * @returns {{ walk: import("./rows/table.mjs").Row[], first: import("./rows/table.mjs").Row|null, reason: "range-match"|"newest"|"none", skipped: { id: string, reason: "not-ready"|"lane-unavailable"|"lane-confined" }[] }}
 */
export function orderRows(rows, controller, options = {}) {
	const lanes = { official: true, legacy: true, ...options.lanes };
	const confine = options.confine ?? null;
	const skipped = [];
	const candidates = [];
	for (const row of rows) {
		let reason = null;
		if (!row.ready) reason = "not-ready";
		else if (!lanes[row.lane]) reason = "lane-unavailable";
		else if ((confine?.lane && row.lane !== confine.lane) || (confine?.family && row.family !== confine.family)) reason = "lane-confined";
		if (reason) skipped.push({ id: row.id, reason });
		else candidates.push(row);
	}
	if (candidates.length === 0) return { walk: [], first: null, reason: "none", skipped };

	let first = null;
	for (const row of candidates) {
		if (!covers(row, controller)) continue;
		if (first === null || moreSpecific(row, first)) first = row;
	}
	const reason = first === null ? "newest" : "range-match";
	first ??= candidates[0];
	return { walk: [first, ...candidates.filter((r) => r !== first)], first, reason, skipped };
}
