/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/unifi-os/console.mjs
 *	@Date: 2026-12-12T14:10:24-08:00 (1797113424)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T20:21:02-08:00 (1797135662)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The shared UniFi OS answer rules (lib-unifi#59): pure functions over one HTTP answer — so everything that decides from a
 * console's answers decides the same way. `identifyController` (src/lib/identify.mjs) decides `unifi-os`
 * from the start page and `/api/system`; the probe's `detect.host` (src/lib/auth-client.mjs) decides `udm`/`nvr` from the application
 * answers; `discoverController` (#59) reuses the same rules for its applications. Everything known here was seen on real devices without a
 * login (lib-unifi#59, seen on a UniFi OS 6.0 console): the root start page carries `UNIFI_OS_MANIFEST` or
 * `<title>UniFi OS</title>`; `/api/system` answers JSON with a text `hardware.shortname`; an application the console answers `found` gives
 * `/proxy/<app>/api` with 401 and a JSON `error` object, and one it answers `not-found` gives the start page, the same as a made-up
 * name. One control request (`CONTROL_PATH`) asks for a name that cannot exist: an application is only judged `found` or `not-found` when
 * the control answered with the start page — otherwise this console behaves in a way that has not been seen, and the answer is `unknown`.
 *
 * The console's own login variant, prefixes and detection paths live here too (lib-unifi#63 step 6): what a UniFi OS console asks for at
 * login, the prefix its Network application is served under, the proxy paths its detection answers on and the places its OS version is
 * read from. The credential closure asks for them by name, runs the attempt it returns and stores what it says — the attempt itself
 * holds no session state and sends the login to the one URL built from the passed base origin, nothing else.
 */

import { AuthError, findTlsPinError } from "../../errors.mjs";
import { cookieHeader, dropBody, setCookies } from "../../http.mjs";

/** The prefix a UniFi OS console serves its Network application under (the Network app is proxied). */
export const UNIFI_OS_PREFIX = "/proxy/network/";

/** The proxy path of the Network application: the first answer `detect.host` asks for. */
export const PROXY_NETWORK_PATH = "/proxy/network/api";

/** The proxy path of the Protect application: `detect.host`'s third answer. */
export const PROXY_PROTECT_PATH = "/proxy/protect/api";

/** The path whose JSON answer names a console: `identifyController`'s last request, a 2xx with a text `hardware.shortname`. */
export const SYSTEM_INFO_PATH = "/api/system";

/** The places a UniFi OS version can be read from, best first. */
export const osSources = (sysinfo) => [
	{ from: "sysinfo.console_display_version", value: sysinfo.console_display_version },
	{ from: "sysinfo.udm_version", value: sysinfo.udm_version }
];

/**
 * The UniFi OS login attempt (unifi-cli's UniFi OS step): a POST to `/api/auth/login` on the base URL's own port (443 by default), the
 * JSON body the only place the credentials go, `redirect: "manual"` so the login body is never replayed to a redirect target (M-A).
 * Only the answer's headers are read — the session cookie and the CSRF token — and the body is released unread. The attempt holds no
 * state: the closure stores what it returns.
 * @param {{ fetch: typeof fetch, baseUrl: string, username: string, password: string, loginTimeoutMs: number, userAgent: string }} input
 * @returns {Promise<{ session: object } | { error: AuthError, pinError: unknown }>} the session fields on success, else the
 *   `AUTH_LOGIN_FAILED` error it has always answered and a remembered pin mismatch (null when the failure was not one)
 */
export async function loginAttempt({ fetch, baseUrl, username, password, loginTimeoutMs, userAgent }) {
	const loginUrl = new URL("/api/auth/login", baseUrl);
	try {
		const res = await fetch(loginUrl.toString(), {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"Accept": "application/json",
				"User-Agent": userAgent
			},
			body: JSON.stringify({ username, password }),
			signal: AbortSignal.timeout(loginTimeoutMs),
			// The login body must never be replayed to a redirect target (M-A).
			redirect: "manual"
		});
		const cookies = cookieHeader(setCookies(res));
		const csrfToken = res.headers.get("x-csrf-token");
		// Only the headers are used; the body is released unread.
		dropBody(res);
		if (res.ok && cookies) {
			return {
				session: {
					cookies,
					csrfToken: csrfToken ?? null,
					loggedIn: true,
					// The origin the session's cookies were issued for — every later
					// legacy request goes here, port included. ONLY login writes it.
					hostUrl: loginUrl.origin,
					loginType: "unifi_os",
					apiPrefix: UNIFI_OS_PREFIX
				}
			};
		}
		return {
			error: new AuthError(
				"AUTH_LOGIN_FAILED",
				`UniFi OS login to ${loginUrl} answered ${res.status}${cookies ? "" : " with no session cookie"}`
			),
			pinError: null
		};
	} catch (err) {
		return {
			error: new AuthError("AUTH_LOGIN_FAILED", `UniFi OS login to ${loginUrl} failed: ${err?.message ?? err}`),
			pinError: findTlsPinError(err)
		};
	}
}

/** The path whose answer can never be an application's: the control every round of application decisions is judged against. */
export const CONTROL_PATH = "/proxy/no-such-app/api";

/** The page a standalone Network application serves while it starts: its pages live below /manage/, and the page names that base. */
const MANAGE_BASE = /<base\s+href=["']\/manage\/["']/i;

/**
 * True when a body is the standalone Network application's own page: it names `/manage/` as its base, the mark the root of a
 * standalone controller carries while it starts. The mark is a judgement about the body only; the status is the caller's to check
 * (both callers read it on a 200 root).
 * @param {string} text the body, read through the caller's size limit
 * @returns {boolean}
 */
export function isManagePage(text) {
	return typeof text === "string" && MANAGE_BASE.test(text);
}

/**
 * True when a parsed `/status` body has the status shape a standalone Network application serves without a login: a `meta` object
 * with `up` (a boolean, as unpoller's `FlexBool` also takes the strings "true"/"false"). This is the "known shape" the standalone
 * arm of the kind decision reads (lib-unifi#59); `identifyController` used the same shape before this file existed.
 * @param {unknown} parsed
 * @returns {boolean}
 */
export function isStatusShape(parsed) {
	const up = parsed?.meta?.up;
	return typeof up === "boolean" || up === "true" || up === "false";
}

/** The start page's marks: the manifest name and the literal title. Sizes and other content differ per device, so nothing else is compared. */
const UNIFI_OS_MANIFEST = /UNIFI_OS_MANIFEST/;
const UNIFI_OS_TITLE = /<title>UniFi OS<\/title>/;

/**
 * True when a body carries one of the start page's marks, whatever carried it: the answer the caller read may be an error message quoting
 * the body's first characters (the transport's unreadable-body error carries the first 120), where the status and the Content-Type that
 * `isStartPage` also reads are not available. The marks alone are not a start page — the status and the content type are the caller's to
 * check (lib-unifi#58: what a logged-in Network read got, when its body was not JSON).
 * @param {unknown} text the body, or any text quoting it
 * @returns {boolean}
 */
export function hasStartPageMark(text) {
	return typeof text === "string" && (UNIFI_OS_MANIFEST.test(text) || UNIFI_OS_TITLE.test(text));
}

/** The text unifi-cli looks for in the proxy's 404 for an unknown path below its own prefix. It comes from unifi-cli's check, not from the devices seen for lib-unifi#59. */
const CANNOT_GET_API = "Cannot GET /api";
/** The same text inside the `<pre>` element of Express's own HTML 404 page. */
const CANNOT_GET_API_PAGE = `<pre>${CANNOT_GET_API}</pre>`;

/**
 * One answer to judge: what a request came back with, in the shape the rules read. The body text is whatever the caller read through its own
 * size limit (an empty string when no answer came).
 * @typedef {object} Answer
 * @property {boolean} failed true when no answer came (a timeout, a failed connection, an unreadable body, a fetch that followed a redirect)
 * @property {number|null} status the HTTP status, null when the request failed
 * @property {string} text the body, read through the caller's size limit
 * @property {string|null} contentType the answer's Content-Type header, when it has one (a headerless answer is null)
 * @property {boolean} loginRedirect true when the answer is a redirect whose Location path names a login page
 */

/**
 * True when an answer is the console's start page: 200, HTML, and either mark in the body. The answer has to be HTML: with a Content-Type
 * header, its first type must be text/html (parameters and further types such as `text/html, text/html` allowed, case ignored); a
 * headerless answer counts as HTML only when its trimmed body starts with `<` — the case a fetch-like that sends no headers leaves to the
 * body. Whatever odd shape a caller's headers hand over is read as text, never thrown on.
 * @param {number} status
 * @param {unknown} contentType the answer's Content-Type header, in whatever shape the caller's headers give it
 * @param {string} text the body, read through the caller's size limit
 * @returns {boolean}
 */
export function isStartPage(status, contentType, text) {
	if (status !== 200) return false;
	const isHtml =
		contentType !== null && contentType !== undefined && contentType !== ""
			? String(contentType).split(/[;,]/)[0].trim().toLowerCase() === "text/html"
			: text.trimStart().startsWith("<");
	return isHtml && hasStartPageMark(text);
}

/**
 * True when a `/api/system` body is a console's: a 2xx whose JSON is an object with a non-empty text `hardware.shortname`.
 * @param {number} status
 * @param {string} text the body, read through the caller's size limit
 * @returns {boolean}
 */
export function isConsoleSystemInfo(status, text) {
	if (status < 200 || status > 299) return false;
	let parsed;
	try {
		parsed = JSON.parse(text);
	} catch {
		return false;
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return false;
	const shortname = parsed?.hardware?.shortname;
	return typeof shortname === "string" && shortname.trim() !== "";
}

/**
 * True when a body is JSON whose `error` value is an object — the shape the 401 of an application the console answers `found` carries
 * (`{ "error": { "code", "message" } }`). The status is the caller's to check.
 * @param {string} text the body, read through the caller's size limit
 * @returns {boolean}
 */
export function hasJsonError(text) {
	try {
		const parsed = JSON.parse(text);
		return (
			parsed !== null &&
			typeof parsed === "object" &&
			!Array.isArray(parsed) &&
			parsed.error !== null &&
			typeof parsed.error === "object" &&
			!Array.isArray(parsed.error)
		);
	} catch {
		return false;
	}
}

/**
 * True when a 3xx answer's Location names a login page: the redirect half of the login-required rule. A login path on another host does
 * count — only the host name and the query don't. The path of the Location is what is read, resolved against the request's own address;
 * a login-named host, or a login-named query on another path, is not a login page. A redirect whose path is not a login's (a standalone
 * controller's `/manage`, say) says nothing about a login, so it is not one.
 * @param {number} status
 * @param {string|undefined|null} location the answer's Location header, when it has one
 * @param {string} requestUrl the address the request was sent to, which a relative Location resolves against
 * @returns {boolean}
 */
export function isLoginRedirect(status, location, requestUrl) {
	if (!(status >= 300 && status <= 399) || typeof location !== "string" || location === "") return false;
	try {
		return /login/i.test(new URL(location, requestUrl).pathname);
	} catch {
		return false;
	}
}

/**
 * True when an answer is the console's own 404 for an unknown path below its proxy prefix: status 404 and a body that is exactly the text,
 * or that holds it in the `<pre>` of Express's error page. A 200 page, or a longer page that merely mentions the text, is not a match.
 * @param {number} status
 * @param {string} text the body, read through the caller's size limit
 * @returns {boolean}
 */
export function isProxyNotFound(status, text) {
	return status === 404 && (text.trim() === CANNOT_GET_API || text.includes(CANNOT_GET_API_PAGE));
}

/**
 * The old probe's form of the same 404, kept for `detect.host` so it keeps every 404 it accepted before: status 404 and the text anywhere in
 * the body — a JSON error, a plain HTML page, a trailing slash. The match decides alone: on Network it gives `udm` before the control is
 * asked, and on Protect it gives `nvr` whatever the control said. The reason for the loose form is that the probe accepted it before;
 * `identifyController` keeps the strict `isProxyNotFound`.
 * @param {number} status
 * @param {string} text the body, read through the caller's size limit
 * @returns {boolean}
 */
export function isProxyNotFoundAnywhere(status, text) {
	return status === 404 && text.includes(CANNOT_GET_API);
}

/**
 * The state of one application, from the five rules of lib-unifi#59, first match wins:
 *
 * 1. The request failed: `no-answer`. It answered 5xx: `server-error`.
 * 2. The control answered the start page, and the application answered 401 with a JSON `error` object: `found`.
 * 3. The control answered the start page, and the application answered with the start page too, and at least one other application is
 *    `found` by rule 2 in the same round: `not-found`. Without one, nothing shows that this console tells names apart: `unrecognised`.
 * 4. Any other 401, a 403, or a redirect to a login page: `login-required`.
 * 5. Everything else: `unrecognised`.
 *
 * Rules 2 and 3 need the control to have answered with the start page; rule 1 needs no control. When the control answered anything else,
 * this console behaves in a way that has not been seen, and only the rules that need no control apply. `found` and `not-found` carry no
 * reason; every `unknown` names one. The reasons `not-asked` and `path-unverified` never come from here: the caller sets them, for the
 * applications it never asked and for those whose path is unverified (#59).
 * @param {Answer} answer the application's own answer
 * @param {Answer} control the control request's answer
 * @param {boolean} anotherFound whether another application of the same round is `found` by rule 2
 * @returns {{ state: "found"|"not-found"|"unknown", reason: "login-required"|"no-answer"|"server-error"|"not-asked"|"path-unverified"|"unrecognised"|null }}
 */
export function appState(answer, control, anotherFound) {
	if (answer.failed) return { state: "unknown", reason: "no-answer" };
	if (answer.status >= 500) return { state: "unknown", reason: "server-error" };
	const controlStartPage = !control.failed && isStartPage(control.status, control.contentType, control.text);
	if (controlStartPage && answer.status === 401 && hasJsonError(answer.text)) return { state: "found", reason: null };
	if (controlStartPage && isStartPage(answer.status, answer.contentType, answer.text)) {
		return anotherFound ? { state: "not-found", reason: null } : { state: "unknown", reason: "unrecognised" };
	}
	if (answer.status === 401 || answer.status === 403 || answer.loginRedirect) return { state: "unknown", reason: "login-required" };
	return { state: "unknown", reason: "unrecognised" };
}
