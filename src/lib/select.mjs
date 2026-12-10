/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/select.mjs
 *	@Date: 2026-12-09T23:36:58-08:00 (1796888218)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T23:46:07-08:00 (1796888767)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Row selection: which rows cover a controller, which is the most specific, and the order the walk tries them in.
 * Pure functions, no I/O. The walk (`walk.mjs`) orders every operation's rows with them, and the probe's static-DNS check uses them for its own order.
 *
 * The rule: the most specific covering row first (a strictly nested range wins, else more bounds), ties by table order; then every other candidate in table order (newest to oldest).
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
export function covers(row, controller, officialCovers = false) {
	const surface = controller?.surface ?? null;
	// An official lane that answered `/info` serves the Integration API, which is 9.0 and later: its rows cover whatever the version
	// fields say (a missing or older reading is a gap in what the probe read, not a reason to try the legacy row first).
	if (officialCovers && row.lane === "official" && row.network !== null && (row.surface === "any" || row.surface === surface)) return true;
	if (row.surface !== "any" && row.surface !== surface) return false;
	if (row.network === null) return false;
	if (!inRange(controller?.network?.version ?? null, row.network)) return false;
	if (row.os !== null && !inRange(controller?.os?.version ?? null, row.os)) return false;
	return true;
}

/** How many bounds a range has: 0 (any version), 1 or 2. */
const bounds = (range) => (range.min !== null ? 1 : 0) + (range.max !== null ? 1 : 0);

/** Whether range `a` lies inside range `b`, reading a null min as minus infinity and a null max as plus infinity. */
const nestedIn = (a, b) =>
	(b.min === null || (a.min !== null && compareVersions(a.min, b.min) >= 0)) &&
	(b.max === null || (a.max !== null && compareVersions(a.max, b.max) <= 0));

/**
 * Whether row `a` is strictly more specific than row `b`: a range strictly nested inside the other wins at any bound count; a pair
 * that does not nest goes to the one with more bounds; anything else is a tie, and the caller falls back to table order.
 * @param {import("./rows/table.mjs").Row} a
 * @param {import("./rows/table.mjs").Row} b
 * @returns {boolean}
 */
function moreSpecific(a, b) {
	const aInB = nestedIn(a.network, b.network);
	const bInA = nestedIn(b.network, a.network);
	if (aInB !== bInA) return aInB;
	if (aInB && bInA) return false;
	return bounds(a.network) > bounds(b.network);
}

/**
 * Orders the rows of one operation for a controller.
 *
 * Skipped rows (and why): `not-ready`, `lane-unavailable` (the lane is not usable on this instance), `lane-confined` (outside the
 * `confine` lane or family). The first reason that applies is reported.
 *
 * @param {ReadonlyArray<import("./rows/table.mjs").Row>} rows one operation's rows in table order
 * @param {Controller|null|undefined} controller
 * @param {{ lanes?: { official?: boolean, legacy?: boolean }, confine?: { lane?: string, family?: string }|null, officialCovers?: boolean }} [options]
 *   `officialCovers`: the official lane is known to be usable, so its rows cover whatever version was read (see `covers`)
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
		if (!covers(row, controller, options.officialCovers === true)) continue;
		if (first === null || moreSpecific(row, first)) first = row;
	}
	const reason = first === null ? "newest" : "range-match";
	first ??= candidates[0];
	return { walk: [first, ...candidates.filter((r) => r !== first)], first, reason, skipped };
}
