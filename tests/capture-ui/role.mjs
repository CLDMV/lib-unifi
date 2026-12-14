/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui/role.mjs
 *	@Date: 2026-12-13T00:00:00-08:00 (1765622400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-13T00:00:00-08:00 (1765622400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The capture tool's discovery role gate (DESIGN-70, R1, with lib-unifi#70 r1 should-fix 6): `--discover` opens only
 * when both answers — the Network application's one row for the chosen site, and the console account's own `/api/users/self` — say
 * `readonly` in their role fields and nothing else, and every admin flag the data file lists (`is_super`, `isSuper`, `isOwner`) is
 * plainly false or absent in both. An admin flag that holds anything but `false` blocks the wide mode. The design's own sentence —
 * "opens only when the console itself says the account is `readonly`; if the role is anything else or can't be read, the exact list
 * applies" — is the strict side: a console that never states a role does not open discovery. Pure functions; nothing here reaches
 * a console.
 */

import { ROLE_ROW_FIELDS, ROLE_ADMIN_FLAGS, ROLE_KNOWN_FIELDS, ROLE_READONLY_WORD, ROLE_KNOWN_WORDS } from "./reads-data.mjs";

/** The rows of the Network application's answer: the bare array, the envelope's `data`, or a bare object as the one row. */
function rowsOf(answer) {
	if (Array.isArray(answer)) return answer;
	if (Array.isArray(answer?.data)) return answer.data;
	if (answer !== null && typeof answer === "object") return [answer];
	return [];
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Whether a `--discover` run may open, from the two answers the role reads brought.
 * @param {{ self?: unknown, networkSelf?: unknown }} answers `self` the console's `/api/users/self`, `networkSelf` the Network
 *   application's `/proxy/network/api/s/{site}/self`
 * @returns {{ opens: boolean }}
 */
export function evaluateRole({ self, networkSelf }) {
	const rows = rowsOf(networkSelf);
	if (rows.length !== 1) return { opens: false };
	const row = rows[0];
	if (!isObject(row)) return { opens: false };
	for (const answer of [self, row]) {
		if (!isObject(answer)) return { opens: false };
		const words = ROLE_ROW_FIELDS.map((field) => answer[field]).filter((value) => value !== undefined);
		if (!words.includes(ROLE_READONLY_WORD) || words.some((value) => value !== ROLE_READONLY_WORD)) return { opens: false };
		for (const flag of ROLE_ADMIN_FLAGS) {
			// An admin flag that is not plainly false (or absent) blocks the wide mode (lib-unifi#70 r1 should-fix 6).
			if (answer[flag] !== undefined && answer[flag] !== false) return { opens: false };
		}
	}
	return { opens: true };
}

/**
 * What a stopped run names: each known role field found in either answer, with a known word as it is and anything else as `{word}`.
 * A field that is not one of the known role fields is never named.
 * @param {{ self?: unknown, networkSelf?: unknown }} answers
 * @returns {string} one line per field, joined with "; " ("" when nothing was found)
 */
export function roleReport({ self, networkSelf }) {
	const answers = [self, ...rowsOf(networkSelf)].filter(isObject);
	const lines = [];
	for (const answer of answers) {
		for (const field of ROLE_KNOWN_FIELDS) {
			if (!(field in answer)) continue;
			const value = answer[field];
			const shown =
				typeof value === "string" && ROLE_KNOWN_WORDS.includes(value.toLowerCase())
					? value
					: typeof value === "boolean"
						? String(value)
						: "{word}";
			lines.push(`${field}: ${shown}`);
		}
	}
	return [...new Set(lines)].join("; ");
}
