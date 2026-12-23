/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/safe-text.mjs
 *	@Date: 2026-12-23T09:00:00-08:00 (1798045200)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-23T09:00:00-08:00 (1798045200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The two ways an error message may talk about something that came from outside the library. A failure from the
 * fetch is named by its class and its code, never by its message (a fetch wrapper can put the whole request in it). An answer
 * body is described by its kind and its length, never quoted. Every message that needs one of them uses these two functions.
 */

/** A failure name is echoed only when it is plain letters. */
const SAFE_NAME = /^[A-Za-z]{1,64}$/;
/** A failure code is echoed only when it has the shape of `ECONNREFUSED` or `HPE_INVALID_CHUNK_SIZE`. */
const SAFE_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;

/**
 * The failure class to report: the error's `name` when it is 1-64 plain letters, otherwise "Error".
 * @param {unknown} err
 * @returns {string}
 */
export function failureName(err) {
	try {
		const name = err?.name;
		return typeof name === "string" && SAFE_NAME.test(name) ? name : "Error";
	} catch {
		// A hostile `name` getter that throws is reported as a plain Error.
		return "Error";
	}
}

/**
 * What to say about a failure from the fetch: its class, plus its `code` or its `cause.code` when that looks like a system or
 * parser code. Never its message.
 * @param {unknown} err
 * @returns {string} for example `TimeoutError` or `TypeError (ECONNREFUSED)`
 */
export function describeFailure(err) {
	let code = null;
	try {
		code = [err?.code, err?.cause?.code].find((value) => typeof value === "string" && SAFE_CODE.test(value)) ?? null;
	} catch {
		// A hostile getter that throws leaves the code out.
	}
	const name = failureName(err);
	return code === null ? name : `${name} (${code})`;
}

/**
 * What to say about an answer body: its kind (a web page, JSON of another shape, text, or empty) and its length in characters.
 * None of its text.
 * @param {unknown} body
 * @returns {string} for example `a web page, 57 characters (not shown)`
 */
export function describeBody(body) {
	const text = typeof body === "string" ? body : String(body ?? "");
	if (text.trim() === "") return "an empty body";
	let kind = "text";
	if (/^\s*</.test(text)) kind = "a web page";
	else {
		try {
			JSON.parse(text);
			kind = "JSON of another shape";
		} catch {
			// Not JSON: it stays plain text.
		}
	}
	return `${kind}, ${text.length} characters (not shown)`;
}
