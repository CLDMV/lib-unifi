/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/version.mjs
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
 * @fileoverview Version parsing and comparison for row selection. Pure functions, no I/O.
 *
 * Versions compare as dotted numbers, segment by segment, with missing segments read as 0, so "7.10" is newer than "7.4". This replaces
 * `parseFloat` for selection; the capability report's deprecated `endpointVersion` keeps its own rule.
 */

/** The leading dotted-numeric part of a version string: "9.3.45-beta.2" -> "9.3.45", "v8.2" -> "8.2". */
const LEADING = /^\s*v?(\d+(?:\.\d+)*)(-[0-9A-Za-z.-]+)?/i;

/**
 * Splits a version into its numeric segments and whether it carries a pre-release suffix ("-rc1").
 * @param {unknown} value
 * @returns {{ nums: number[], pre: boolean }|null}
 */
function split(value) {
	if (typeof value !== "string") return null;
	const match = LEADING.exec(value);
	return match ? { nums: match[1].split(".").map(Number), pre: match[2] !== undefined } : null;
}

/**
 * Parses the leading dotted-numeric part of a version (a pre-release suffix is dropped here; `compareVersions` honours it).
 * @param {unknown} value a version string; anything else is unknown
 * @returns {number[]|null} the numeric segments, or null when there is no leading number
 */
export function parseVersion(value) {
	return split(value)?.nums ?? null;
}

/**
 * Compares two versions segment by segment. A pre-release ("7.4.0-rc1") sorts just below the release with the same numbers, and
 * pre-releases with the same numbers compare equal.
 * @param {string|number[]} a
 * @param {string|number[]} b
 * @returns {number} negative, zero or positive; NaN when either side is not a version
 */
export function compareVersions(a, b) {
	const x = Array.isArray(a) ? { nums: a, pre: false } : split(a);
	const y = Array.isArray(b) ? { nums: b, pre: false } : split(b);
	if (!x || !y) return NaN;
	for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i += 1) {
		const diff = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
		if (diff !== 0) return diff;
	}
	if (x.pre === y.pre) return 0;
	return x.pre ? -1 : 1;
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
	if (!split(version)) return false;
	if (min !== null && compareVersions(version, min) < 0) return false;
	if (max !== null && compareVersions(version, max) >= 0) return false;
	return true;
}
