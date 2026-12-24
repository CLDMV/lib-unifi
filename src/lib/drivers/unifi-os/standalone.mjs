/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/unifi-os/standalone.mjs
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
 * @fileoverview The standalone driver's functions: the login variant, prefix and detection paths of a standalone Network controller
 * (UniFi Network on its own host, the classic `:8443` login), moved here from `auth-client.mjs` and `identify.mjs` (lib-unifi#63
 * step 6). The credential closure asks for the attempt by name, runs it and stores what it says — the attempt itself holds no session
 * state and sends the login to the one URL built from the passed base origin, nothing else. The readers, body builders and data check
 * of the routes its `standalone.routes.mjs` file holds join in DESIGN-63's steps 3 to 7, one landing per step.
 */

import { AuthError, findTlsPinError } from "../../errors.mjs";
import { cookieHeader, dropBody, setCookies } from "../../http.mjs";

/** The prefix a standalone legacy controller serves its API under (UniFi Network on its own host). */
export const LEGACY_PREFIX = "/";

/** The status document a standalone Network application serves without a login. */
export const STATUS_PATH = "/status";

/** The path a standalone controller redirects an unauthenticated root to. */
export const MANAGE_PATH = "/manage";

/**
 * The standalone login attempt (unifi-cli's legacy fallback): a POST to `/api/login` on the base URL's `:8443` — the port is explicit,
 * the classic controller answers there — with the `Referer` header unifi-cli sends, and only a `unifises` cookie is a session. The JSON
 * body is the only place the credentials go, and `redirect: "manual"` so it is never replayed to a redirect target (M-A). Only the
 * answer's headers are read — the cookies and the CSRF token — and the body is released unread. The attempt holds no state: the closure
 * stores what it returns.
 * @param {{ fetch: typeof fetch, baseUrl: string, username: string, password: string, loginTimeoutMs: number, userAgent: string }} input
 * @returns {Promise<{ session: object } | { error: unknown, pinError: unknown, url?: string }>} the session fields on success, else the error the
 *   caller reports (its own `AUTH_LOGIN_FAILED` for a refused login, the thrown error for a failed request, with the `url` it was sent to)
 *   and a remembered pin mismatch (null when the failure was not one)
 */
export async function loginAttempt({ fetch, baseUrl, username, password, loginTimeoutMs, userAgent }) {
	// The legacy fallback port is explicit: unifi-cli's legacy controllers answer on :8443.
	const loginUrl = new URL("/api/login", baseUrl);
	loginUrl.port = "8443";
	try {
		const res = await fetch(loginUrl.toString(), {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"Accept": "application/json",
				"User-Agent": userAgent,
				"Referer": `${loginUrl.origin}/login`
			},
			body: JSON.stringify({ username, password }),
			signal: AbortSignal.timeout(loginTimeoutMs),
			redirect: "manual"
		});
		const cookies = setCookies(res);
		// Only the headers are used; the body is released unread.
		const csrf = res.headers.get("x-csrf-token");
		dropBody(res);
		if (res.ok && cookies.some((cookie) => cookie.toLowerCase().startsWith("unifises"))) {
			return {
				session: {
					cookies: cookieHeader(cookies),
					csrfToken: csrf ?? null,
					loggedIn: true,
					// The fallback origin — the classic controller answered on :8443,
					// and every later legacy request must carry that port.
					hostUrl: loginUrl.origin,
					loginType: "legacy",
					apiPrefix: LEGACY_PREFIX
				}
			};
		}
		return {
			error: new AuthError(
				"AUTH_LOGIN_FAILED",
				`legacy login to ${loginUrl} answered ${res.status}${cookies.length ? "" : " with no session cookie"}`
			),
			pinError: null
		};
	} catch (err) {
		return { error: err, pinError: findTlsPinError(err), url: loginUrl.toString() };
	}
}
