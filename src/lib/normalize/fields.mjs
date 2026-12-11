/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/normalize/fields.mjs
 *	@Date: 2026-12-10T17:30:00-08:00 (1796952600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T17:30:00-08:00 (1796952600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The field-level fallback convention for the normalisers (CLDMV/lib-unifi#33, section 4). A controller version can name the
 * same value under a different field, so a normaliser reads each such value through an ordered list of readers, newest shape first.
 *
 * Every reader names its source (`from`, the controller field or fields it reads) and carries a comment saying whether a recording
 * verified that shape, or whether it is an unverified fallback taken from documentation or another client's source. A reader never
 * invents a source.
 */

/**
 * One way of reading a value out of a row.
 * @typedef {object} FieldReader
 * @property {string} from the source field the reader reads (`"ip_subnet"`, `"ipaddr+ipaddr_subnet"`)
 * @property {(row: any) => unknown} read the value, or `null`/`undefined` when this shape is not in the row
 */

/**
 * Reads a value through an ordered reader list. The first reader that answers (a value other than `null` or `undefined`) wins and its
 * `from` is returned beside the value. A reader that throws, or has no `read` function, counts as not answering. Nothing throws out of
 * `firstOf`, and neither a thrown error nor a value is logged.
 *
 * Convention for each reader: name the source in `from`, and say in a comment whether a recording verified it.
 * @param {any} row the row to read
 * @param {FieldReader[]} readers newest shape first
 * @returns {{ value: unknown, from: string|null }} the answer and the reader that gave it, or `{ value: null, from: null }` when no reader answers
 */
export function firstOf(row, readers) {
	if (!Array.isArray(readers)) return { value: null, from: null };
	for (const reader of readers) {
		let value;
		try {
			value = reader.read(row);
		} catch {
			continue;
		}
		if (value !== null && value !== undefined) return { value, from: reader.from ?? null };
	}
	return { value: null, from: null };
}
