/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/unifi-os/console.mjs
 *	@Date: 2026-12-12T14:10:24-08:00 (1797113424)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T14:37:37-08:00 (1797115057)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The shared UniFi OS answer rules (lib-unifi#59): pure functions over one HTTP answer — no requests, no version checks — so
 * everything that decides from a console's answers decides the same way. `identifyController` (src/lib/identify.mjs) decides `unifi-os`
 * from the start page and `/api/system`; the probe's `detect.host` (src/lib/auth-client.mjs) decides `udm`/`nvr` from the application
 * answers; `discoverController` (#59) reuses the same rules for its applications. Everything known here was seen on real devices without a
 * login (lib-unifi#59, seen on a UniFi OS 6.0 console): the root start page carries `UNIFI_OS_MANIFEST` or
 * `<title>UniFi OS</title>`; `/api/system` answers JSON with a text `hardware.shortname`; an application the console answers `found` gives
 * `/proxy/<app>/api` with 401 and a JSON `error` object, and one it answers `not-found` gives the start page, the same as a made-up
 * name. One control request (`CONTROL_PATH`) asks for a name that cannot exist: an application is only judged `found` or `not-found` when
 * the control answered with the start page — otherwise this console behaves in a way that has not been seen, and the answer is `unknown`.
 */

/** The path whose answer can never be an application's: the control every round of application decisions is judged against. */
export const CONTROL_PATH = "/proxy/no-such-app/api";

/** The start page's marks: the manifest name and the literal title. Sizes and other content differ per device, so nothing else is compared. */
const UNIFI_OS_MANIFEST = /UNIFI_OS_MANIFEST/;
const UNIFI_OS_TITLE = /<title>UniFi OS<\/title>/;

/** The text the console's proxy answers for an unknown path below its own prefix. */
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
 * header, it must name text/html (parameters such as a charset allowed, case ignored); a headerless answer counts as HTML only when its
 * trimmed body starts with `<` — the case a fetch-like that sends no headers leaves to the body.
 * @param {number} status
 * @param {string|null|undefined} contentType the answer's Content-Type header, when it has one
 * @param {string} text the body, read through the caller's size limit
 * @returns {boolean}
 */
export function isStartPage(status, contentType, text) {
	if (status !== 200) return false;
	const isHtml =
		contentType !== null && contentType !== undefined && contentType !== ""
			? contentType.split(";")[0].trim().toLowerCase() === "text/html"
			: text.trimStart().startsWith("<");
	return isHtml && (UNIFI_OS_MANIFEST.test(text) || UNIFI_OS_TITLE.test(text));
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
 * True when a 3xx answer's Location names a login page: the redirect half of the login-required rule. Only the path of the Location counts,
 * resolved against the request's own address — a login-named host, or a login-named query on another path, is not a login page. A redirect
 * anywhere else (a standalone controller's `/manage`, another host) says nothing about an application, so it is not one.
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
 * the body — a JSON error, a plain HTML page, a trailing slash. `identifyController` keeps the strict `isProxyNotFound`; the probe's signal
 * is only ever one input to the shared rules beside the control, so the looser form is safe there, and the text anywhere in a 404 body is what unifi-cli's own check matched.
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
