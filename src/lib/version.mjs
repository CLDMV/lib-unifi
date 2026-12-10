/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/version.mjs
 *	@Date: 2026-12-09T23:36:58-08:00 (1796888218)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T23:37:23-08:00 (1796888243)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Version parsing and comparison for row selection. Pure functions, no I/O.
 *
 * Versions compare as dotted numbers, segment by segment, with missing segments read as 0, so "7.10" is newer than "7.4". This replaces
 * `parseFloat` for selection; the capability report's deprecated `endpointVersion` keeps its own rule.
 */

/** The leading dotted-numeric part of a version string: "9.3.45-beta.2" -> "9.3.45", "v8.2" -> "8.2". */
const LEADING = /^\s*v?(\d+(?:\.\d+)*)/i;

/**
 * Parses the leading dotted-numeric part of a version.
 * @param {unknown} value a version string; anything else is unknown
 * @returns {number[]|null} the numeric segments, or null when there is no leading number
 */
export function parseVersion(value) {
	if (typeof value !== "string") return null;
	const match = LEADING.exec(value);
	return match ? match[1].split(".").map(Number) : null;
}

/**
 * Compares two versions segment by segment.
 * @param {string|number[]} a
 * @param {string|number[]} b
 * @returns {number} negative, zero or positive; NaN when either side is not a version
 */
export function compareVersions(a, b) {
	const x = Array.isArray(a) ? a : parseVersion(a);
	const y = Array.isArray(b) ? b : parseVersion(b);
	if (!x || !y) return NaN;
	for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
		const diff = (x[i] ?? 0) - (y[i] ?? 0);
		if (diff !== 0) return diff;
	}
	return 0;
}

/**
 * Whether a version sits inside a range: min inclusive, max exclusive, a null bound is open.
 * An unknown version (null, or one that does not parse) is inside only a range with no bounds at all.
 * @param {string|null|undefined} version
 * @param {{ min: string|null, max: string|null }} range
 * @returns {boolean}
 */
export function inRange(version, range) {
	const { min, max } = range;
	if (min === null && max === null) return true;
	const parsed = parseVersion(version);
	if (!parsed) return false;
	if (min !== null && compareVersions(parsed, min) < 0) return false;
	if (max !== null && compareVersions(parsed, max) >= 0) return false;
	return true;
}
