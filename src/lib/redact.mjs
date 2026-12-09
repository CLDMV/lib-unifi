/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/redact.mjs
 *	@Date: 2026-12-09T14:40:00-08:00 (1796856000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T14:40:00-08:00 (1796856000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Userinfo redaction for values an error message echoes. A caller
 * can type a credential into an address (`https://user:secret@host`), and an
 * app that logs the error would then write it to its logs, so no message
 * carries such a value as typed.
 */

/** A leading `scheme://` (a backslash counts as a slash, as the WHATWG parser reads it). */
const SCHEME = /^[a-z][a-z0-9+.-]*:[\\/]{2}/i;

/**
 * Returns `value` with any userinfo removed, without parsing it, so a value the
 * WHATWG parser refuses is covered too. Everything up to the LAST `@` is
 * dropped (the userinfo may itself contain `@`, `/`, `:` or spaces) and
 * replaced by `[redacted]@`; a leading `scheme://` is kept. A value with no `@`
 * is returned unchanged. A `@` in a path or a query is redacted the same way:
 * the rule trades an occasionally mangled echo for never leaking.
 *
 * @param {string} value
 * @returns {string}
 */
export function redactUserinfo(value) {
	const text = String(value);
	const at = text.lastIndexOf("@");
	if (at === -1) return text;
	const scheme = SCHEME.exec(text)?.[0] ?? "";
	return `${scheme}[redacted]@${text.slice(at + 1)}`;
}
