/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/unifi-os-console.test.vitest.mjs
 *	@Date: 2026-12-12T14:10:24-08:00 (1797113424)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-12T14:10:24-08:00 (1797113424)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The shared UniFi OS answer rules (`src/lib/drivers/unifi-os/console.mjs`, lib-unifi#59): pure functions over one answer, so
 * everything that decides from a console's answers decides the same way. Every fixture here is hand-written from the shapes the design
 * records, with documentation addresses and made-up names; no page text beyond the two start-page marks.
 */

import { describe, expect, test } from "vitest";
import {
	CONTROL_PATH,
	appState,
	hasJsonError,
	isConsoleSystemInfo,
	isLoginRedirect,
	isProxyNotFound,
	isProxyNotFoundAnywhere,
	isStartPage
} from "../src/lib/drivers/unifi-os/console.mjs";

/** A hand-written UniFi OS start page: the title mark and nothing else of note. */
const START_PAGE_TITLE = '<!doctype html><html><head><title>UniFi OS</title></head><body><div id="app"></div></body></html>';
/** The same page, carrying only the manifest mark. */
const START_PAGE_MANIFEST =
	'<!doctype html><html><head><script src="/app.manifest.js"></script></head><body>UNIFI_OS_MANIFEST</body></html>';
/** A page that is not a console's: no mark anywhere. */
const OTHER_PAGE = "<html><body><h1>Home gateway</h1></body></html>";
/** The JSON the 401 of an application the console answers `found` carries. */
const APP_ERROR = JSON.stringify({ error: { code: "unauthorized", message: "no session" } });
/** The JSON a console's /api/system answers with (made-up hardware name). */
const SYSTEM_INFO = JSON.stringify({ name: "example console", hardware: { shortname: "example-console" } });

/** A failed request: no answer came. */
const FAILED = { failed: true, status: null, text: "", contentType: null, loginRedirect: false };
/**
 * Builds one answered descriptor.
 * @param {number} status
 * @param {string} text
 * @param {{ contentType?: string|null, loginRedirect?: boolean }} [options]
 */
const answered = (status, text, { contentType = "text/html", loginRedirect = false } = {}) => ({
	failed: false,
	status,
	text,
	contentType,
	loginRedirect
});
/** The start page, as an answer. */
const START = answered(200, START_PAGE_TITLE);
/** The control's start page, as an answer. */
const CONTROL_START = answered(200, START_PAGE_TITLE);
/** A control that answered something else. */
const CONTROL_OTHER = answered(404, "no route");

describe("the UniFi OS start page", () => {
	test("a 200 text/html answer with the title mark is the start page", () => {
		expect(isStartPage(200, "text/html", START_PAGE_TITLE)).toBe(true);
		expect(isStartPage(200, "text/html; charset=utf-8", START_PAGE_TITLE)).toBe(true);
		expect(isStartPage(200, "TEXT/HTML", START_PAGE_TITLE)).toBe(true);
	});

	test("a 200 with only the manifest mark is the start page too", () => {
		expect(isStartPage(200, "text/html", START_PAGE_MANIFEST)).toBe(true);
	});

	test("a 200 without either mark is not", () => {
		expect(isStartPage(200, "text/html", OTHER_PAGE)).toBe(false);
		expect(isStartPage(200, "text/html", "")).toBe(false);
	});

	test("the marks only count on a 200", () => {
		expect(isStartPage(404, "text/html", START_PAGE_TITLE)).toBe(false);
		expect(isStartPage(302, "text/html", START_PAGE_TITLE)).toBe(false);
		expect(isStartPage(500, "text/html", START_PAGE_MANIFEST)).toBe(false);
	});

	test("prose that only names UniFi OS is not the start page", () => {
		expect(isStartPage(200, "text/html", "<p>UniFi OS controllers are nice</p>")).toBe(false);
	});

	test("a JSON answer carrying a mark is not the start page", () => {
		expect(isStartPage(200, "application/json", JSON.stringify({ note: "UNIFI_OS_MANIFEST" }))).toBe(false);
		expect(isStartPage(200, "application/json", JSON.stringify({ note: "<title>UniFi OS</title>" }))).toBe(false);
	});

	test("a text/plain answer carrying a mark is not the start page, even when the body starts with <", () => {
		expect(isStartPage(200, "text/plain", "docs: <title>UniFi OS</title>")).toBe(false);
		expect(isStartPage(200, "text/plain", "<title>UniFi OS</title>")).toBe(false);
		expect(isStartPage(200, "text/plain; charset=utf-8", "UNIFI_OS_MANIFEST")).toBe(false);
	});

	test("a missing content type: a trimmed body that starts with < is the start page, anything else is not", () => {
		expect(isStartPage(200, null, START_PAGE_TITLE)).toBe(true);
		expect(isStartPage(200, null, `  ${START_PAGE_MANIFEST}`)).toBe(true);
		expect(isStartPage(200, null, "docs: <title>UniFi OS</title>")).toBe(false);
		expect(isStartPage(200, null, JSON.stringify({ note: "UNIFI_OS_MANIFEST" }))).toBe(false);
		expect(isStartPage(200, undefined, START_PAGE_TITLE)).toBe(true);
	});

	test("the literal title, and nothing looser, is the mark", () => {
		expect(isStartPage(200, "text/html", "<title>unifi os</title>")).toBe(false);
		expect(isStartPage(200, "text/html", "<title> UniFi OS </title>")).toBe(false);
		expect(isStartPage(200, "text/html", "<TITLE>UniFi OS</TITLE>")).toBe(false);
	});
});

describe("the /api/system answer", () => {
	test("a 200 JSON object with a non-empty text hardware.shortname is a console's", () => {
		expect(isConsoleSystemInfo(200, SYSTEM_INFO)).toBe(true);
	});

	test("an empty or missing shortname is not", () => {
		expect(isConsoleSystemInfo(200, JSON.stringify({ hardware: { shortname: "" } }))).toBe(false);
		expect(isConsoleSystemInfo(200, JSON.stringify({ hardware: { shortname: "   " } }))).toBe(false);
		expect(isConsoleSystemInfo(200, JSON.stringify({ hardware: {} }))).toBe(false);
		expect(isConsoleSystemInfo(200, JSON.stringify({ name: "example console" }))).toBe(false);
	});

	test("a body that is not an object is not", () => {
		expect(isConsoleSystemInfo(200, "[]")).toBe(false);
		expect(isConsoleSystemInfo(200, "null")).toBe(false);
		expect(isConsoleSystemInfo(200, '"x"')).toBe(false);
		expect(isConsoleSystemInfo(200, "{ not json")).toBe(false);
	});

	test("the shape only counts on a 2xx", () => {
		expect(isConsoleSystemInfo(404, SYSTEM_INFO)).toBe(false);
		expect(isConsoleSystemInfo(500, SYSTEM_INFO)).toBe(false);
	});
});

describe("the JSON error body the 401 of a found application carries", () => {
	test("an object error is one", () => {
		expect(hasJsonError(APP_ERROR)).toBe(true);
	});

	test("anything else is not", () => {
		expect(hasJsonError(JSON.stringify({ error: "unauthorized" }))).toBe(false);
		expect(hasJsonError(JSON.stringify({ error: null }))).toBe(false);
		expect(hasJsonError(JSON.stringify({ error: [] }))).toBe(false);
		expect(hasJsonError(JSON.stringify({}))).toBe(false);
		expect(hasJsonError("[]")).toBe(false);
		expect(hasJsonError("Unauthorized")).toBe(false);
	});
});

describe("a redirect to a login page", () => {
	test("a 3xx whose Location path names a login page is one", () => {
		expect(isLoginRedirect(302, "https://192.0.2.1/auth/login", "https://192.0.2.1/proxy/network/api")).toBe(true);
		expect(isLoginRedirect(301, "/login.html", "https://192.0.2.1/proxy/network/api")).toBe(true);
	});

	test("only the path counts: a login-named host, or a login-named query on another path, is not one", () => {
		expect(isLoginRedirect(302, "https://login.example.com/", "https://192.0.2.1/proxy/network/api")).toBe(false);
		expect(isLoginRedirect(302, "https://192.0.2.1/x?next=login", "https://192.0.2.1/proxy/network/api")).toBe(false);
	});

	test("a redirect anywhere else is not", () => {
		expect(isLoginRedirect(302, "https://192.0.2.1/manage", "https://192.0.2.1/proxy/network/api")).toBe(false);
		expect(isLoginRedirect(302, "https://198.51.100.9/", "https://192.0.2.1/proxy/network/api")).toBe(false);
	});

	test("a 2xx or a missing Location is not", () => {
		expect(isLoginRedirect(200, "/auth/login", "https://192.0.2.1/proxy/network/api")).toBe(false);
		expect(isLoginRedirect(302, null, "https://192.0.2.1/proxy/network/api")).toBe(false);
	});
});

describe("the console's own 404 for an unknown proxy path", () => {
	test("a 404 whose body is exactly the text matches", () => {
		expect(isProxyNotFound(404, "Cannot GET /api")).toBe(true);
		expect(isProxyNotFound(404, "\n  Cannot GET /api\r\n")).toBe(true);
	});

	test("the text in Express's pre element matches", () => {
		expect(isProxyNotFound(404, "<html><body><pre>Cannot GET /api</pre></body></html>")).toBe(true);
	});

	test("a 200, a longer page, or another path does not", () => {
		expect(isProxyNotFound(200, "Cannot GET /api")).toBe(false);
		expect(isProxyNotFound(404, "<p>Servers say Cannot GET /api when ...</p>")).toBe(false);
		expect(isProxyNotFound(404, "Cannot GET /api/x")).toBe(false);
	});

	test("the loose form for the probe: a 404 whose body carries the text anywhere matches", () => {
		expect(isProxyNotFoundAnywhere(404, JSON.stringify({ message: "Cannot GET /api" }))).toBe(true);
		expect(isProxyNotFoundAnywhere(404, "<html><body>Cannot GET /api</body></html>")).toBe(true);
		expect(isProxyNotFoundAnywhere(404, "Cannot GET /api/")).toBe(true);
		expect(isProxyNotFoundAnywhere(200, "Cannot GET /api")).toBe(false);
		expect(isProxyNotFoundAnywhere(401, "Cannot GET /api")).toBe(false);
		expect(isProxyNotFoundAnywhere(404, "<p>Servers say Cannot GET /api when ...</p>")).toBe(true);
	});
});

describe("the control", () => {
	test("is a name that cannot exist, under the proxy prefix", () => {
		expect(CONTROL_PATH).toBe("/proxy/no-such-app/api");
	});
});

describe("the state of one application", () => {
	test("rule 2: the control on the start page and a 401 with the JSON error is found", () => {
		expect(appState(answered(401, APP_ERROR), CONTROL_START, false)).toEqual({ state: "found", reason: null });
	});

	test("rule 2 needs the control to answer with the start page: a 200 without the mark is not it", () => {
		const control200 = answered(200, OTHER_PAGE);
		expect(appState(answered(401, APP_ERROR), control200, true)).toEqual({ state: "unknown", reason: "login-required" });
		expect(appState(START, control200, true)).toEqual({ state: "unknown", reason: "unrecognised" });
	});

	test("rule 3: the control on the start page and the start page too is not-found only beside another found app", () => {
		expect(appState(START, CONTROL_START, true)).toEqual({ state: "not-found", reason: null });
		expect(appState(START, CONTROL_START, false)).toEqual({ state: "unknown", reason: "unrecognised" });
	});

	test("rule 3 does not fire when the control answered anything else", () => {
		expect(appState(START, CONTROL_OTHER, true)).toEqual({ state: "unknown", reason: "unrecognised" });
		expect(appState(START, FAILED, true)).toEqual({ state: "unknown", reason: "unrecognised" });
	});

	test("rule 4: any other 401, a 403, or a redirect to a login page is login-required", () => {
		expect(appState(answered(401, "Unauthorized"), CONTROL_START, false)).toEqual({ state: "unknown", reason: "login-required" });
		expect(appState(answered(403, "Forbidden"), CONTROL_START, true)).toEqual({ state: "unknown", reason: "login-required" });
		expect(appState(answered(302, "", { loginRedirect: true }), CONTROL_START, false)).toEqual({
			state: "unknown",
			reason: "login-required"
		});
	});

	test("rule 1: a failed request is no-answer and a 5xx is server-error, before anything else", () => {
		expect(appState(FAILED, CONTROL_START, true)).toEqual({ state: "unknown", reason: "no-answer" });
		expect(appState(answered(503, "updating"), CONTROL_START, true)).toEqual({ state: "unknown", reason: "server-error" });
	});

	test("rule 5: everything else is unrecognised", () => {
		expect(appState(answered(404, "no route"), CONTROL_START, true)).toEqual({ state: "unknown", reason: "unrecognised" });
		expect(appState(answered(429, "slow down"), CONTROL_START, false)).toEqual({ state: "unknown", reason: "unrecognised" });
		expect(appState(answered(200, OTHER_PAGE), CONTROL_START, true)).toEqual({ state: "unknown", reason: "unrecognised" });
		expect(appState(answered(302, "", { loginRedirect: false }), CONTROL_START, false)).toEqual({
			state: "unknown",
			reason: "unrecognised"
		});
	});

	test("a control that is not the start page: the app is still judged by the rules that need no control", () => {
		expect(appState(answered(401, APP_ERROR), CONTROL_OTHER, true)).toEqual({ state: "unknown", reason: "login-required" });
		expect(appState(answered(503, "updating"), CONTROL_OTHER, false)).toEqual({ state: "unknown", reason: "server-error" });
		expect(appState(FAILED, CONTROL_OTHER, false)).toEqual({ state: "unknown", reason: "no-answer" });
	});
});

describe("the design's case table", () => {
	test("a console with Network and Access, without Protect: Network found, Protect not-found beside a found app", () => {
		// The case table's first row: Network and Access answer 401 with the JSON error, Protect the start page, the control the start page.
		const network = appState(answered(401, APP_ERROR), CONTROL_START, false);
		const protect = appState(START, CONTROL_START, true);
		expect(network).toEqual({ state: "found", reason: null });
		expect(protect).toEqual({ state: "not-found", reason: null });
	});

	test("a recorder with only Protect: Network not-found (beside Protect), Protect found", () => {
		// The case table's second row: Network and Access answer the start page, Protect the 401 with the JSON error.
		const protect = appState(answered(401, APP_ERROR), CONTROL_START, false);
		const network = appState(START, CONTROL_START, true);
		expect(protect).toEqual({ state: "found", reason: null });
		expect(network).toEqual({ state: "not-found", reason: null });
	});

	test("both applications found: both found", () => {
		expect(appState(answered(401, APP_ERROR), CONTROL_START, false)).toEqual({ state: "found", reason: null });
		expect(appState(answered(401, APP_ERROR), CONTROL_START, true)).toEqual({ state: "found", reason: null });
	});

	test("everything behind a login: 401 without the JSON error, the control 401 too: login-required", () => {
		// The case table's third row: every app and the control answer 401.
		const control = answered(401, "unauthorized");
		expect(appState(answered(401, "Unauthorized"), control, false)).toEqual({ state: "unknown", reason: "login-required" });
	});

	test("a gateway restarting: 503 everywhere, the control 503 too: server-error", () => {
		// The case table's fourth row: every app and the control answer 503.
		const control = answered(503, "updating");
		expect(appState(answered(503, "updating"), control, false)).toEqual({ state: "unknown", reason: "server-error" });
	});
});
