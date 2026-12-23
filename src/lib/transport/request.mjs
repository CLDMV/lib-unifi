/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/transport/request.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T06:10:32-08:00 (1795875032)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The legacy envelope's data-array unwrapper. The authenticated
 * legacy request path itself (login, cookie and CSRF headers, self re-login,
 * response handling, the endpoint table) lives in the per-instance auth
 * closure (src/lib/auth-client.mjs) and is reached through the module-private
 * `#registry` (src/lib/crud.mjs) — the credentials never leave the closure,
 * and a caller names a route-table leaf, never a URL or a method.
 */

/**
 * Reads the legacy envelope's data array (`{ meta: { rc }, data }`, or a bare
 * array) — the shape every legacy collection read answers.
 * @param {any} body the parsed response body
 * @returns {any[]}
 */
export function envelopeData(body) {
	if (Array.isArray(body)) return body;
	if (body && typeof body === "object" && Array.isArray(body.data)) return body.data;
	return body === null || body === undefined ? [] : body;
}

/**
 * Whether a parsed 2xx body, as the transport returned it, is a list: an array, or an envelope whose `data` is an array. `null`, a string, a
 * number, `{}` and an envelope with a missing or non-array `data` are not. `envelopeData` turns some of those into `[]` or passes them on, so
 * a caller that must tell a real empty list from no list checks the body as it came with this.
 * @param {any} body the parsed response body
 * @returns {boolean}
 */
export function isList(body) {
	return Array.isArray(body) || (body !== null && typeof body === "object" && Array.isArray(body.data));
}
