/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/http.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T20:45:00-08:00 (1797137100)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The response-body and cookie helpers the auth transports and the drivers' login attempts share, moved out of
 * `auth-client.mjs` so the drivers' login variants (lib-unifi#63 step 6) can use them without importing from the credential closure.
 * Pure request/answer plumbing: no credentials, no session state, no request of its own.
 */

/**
 * Collects Set-Cookie values from a fetch Response across Node versions.
 * @param {Response} res
 * @returns {string[]}
 */
export function setCookies(res) {
	if (typeof res.headers.getSetCookie === "function") return res.headers.getSetCookie();
	const single = res.headers.get("set-cookie");
	return single ? [single] : [];
}

/**
 * Joins Set-Cookie values into a Cookie header value (name=value pairs only).
 * @param {string[]} cookies
 * @returns {string}
 */
export function cookieHeader(cookies) {
	return cookies
		.map((cookie) => cookie.split(";")[0].trim())
		.filter(Boolean)
		.join("; ");
}

/**
 * Releases a response body that will not be read, never awaiting it and never throwing.
 * @param {Response} res
 */
export function dropBody(res) {
	try {
		const body = res.body;
		if (typeof body?.cancel === "function") body.cancel()?.catch?.(() => {});
		// A Node stream body (node-fetch v2, for one) is drained: destroying the PassThrough node-fetch hands out leaves the underlying
		// response open until the request times out, while resume() lets it finish and free its socket.
		else if (typeof body?.resume === "function") {
			// Nobody reads the stream any more, so an error it emits while draining has no listener: swallow it, or it crashes the process.
			body.on?.("error", () => {});
			body.resume();
		}
	} catch {
		// Nothing left to release.
	}
}
