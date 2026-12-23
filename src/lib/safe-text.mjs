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
 * @fileoverview The ways an error message may talk about something that came from outside the library. A failure from the
 * fetch is named by its class and its code, never by its message. An answer body that is not the console's own error object is
 * described by its kind and its length, never quoted (the console's own error sentence is still passed on). Every message that
 * needs one of them uses these three functions (`describeFailure`, `describeRequest`, `describeBody`).
 */

/** A failure name is echoed only when it is plain letters. */
const SAFE_NAME = /^[A-Za-z]{1,64}$/;
/** A failure code is echoed only when it has the shape of `ECONNREFUSED`, `HPE_INVALID_CHUNK_SIZE` or `ERR_SSL_SSL/TLS_ALERT_BAD_CERTIFICATE`. */
const SAFE_CODE = /^[A-Z][A-Z0-9_/]{1,63}$/;
/** How many links of the cause chain are searched for a code (the depth `findTlsPinError` uses). */
const CODE_DEPTH = 4;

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
 * What to say about a failure from the fetch: its class, plus the first `code` along its cause chain that looks like a system or
 * parser code. Never its message.
 * @param {unknown} err
 * @returns {string} for example `TimeoutError` or `TypeError (ECONNREFUSED)`
 */
export function describeFailure(err) {
	let code = null;
	try {
		let current = err;
		for (let depth = 0; depth <= CODE_DEPTH && current && code === null; depth++) {
			const value = current.code;
			if (typeof value === "string" && SAFE_CODE.test(value)) code = value;
			current = current.cause;
		}
	} catch {
		// A hostile getter that throws leaves the code out.
	}
	const name = failureName(err);
	return code === null ? name : `${name} (${code})`;
}

/**
 * What to say about the request an answer belongs to: the method, the path without its query, and the status.
 * @param {string} method
 * @param {string} url
 * @param {number} status
 * @returns {string} for example `GET /proxy/network/api/s/default/stat/sta answered 502`
 */
export function describeRequest(method, url, status) {
	let path = "";
	try {
		path = ` ${new URL(url).pathname}`;
	} catch {
		// An address that does not parse is left out.
	}
	return `${method}${path} answered ${status}`;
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
