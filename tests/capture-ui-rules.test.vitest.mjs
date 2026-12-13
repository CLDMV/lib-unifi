/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui-rules.test.vitest.mjs
 *	@Date: 2026-12-13T00:00:00-08:00 (1765622400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-13T00:00:00-08:00 (1765622400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The capture tool's request rules (DESIGN-70, tests/capture-ui/): the pure path, query and discovery rules the gate
 * applies directly before it sends. No browser, no network: the rules are pure functions over a URL string and the data file. All
 * planted values are documentation values (RFC 2606 / 5737 / 3849 / 7042); nothing here reaches a console.
 */

import { describe, expect, test } from "vitest";
import { classifyRequest, isMadeUpId, MADE_UP_MACS } from "./capture-ui/rules.mjs";

const SITE = "example-site";

/** One request to classify: method and the URL as the page asked it. */
const ask = (url, { mode = "exact", method = "GET" } = {}) => classifyRequest({ url, mode, site: SITE, method });

describe("the exact list (an admin run)", () => {
	test("the recorder's reads and the design's own reads are templates on the list", () => {
		for (const path of [
			`/proxy/network/api/s/${SITE}/stat/sysinfo`,
			"/proxy/network/api/stat/sites",
			`/proxy/network/api/s/${SITE}/stat/device`,
			"/proxy/network/v2/api/site/example-site/clients/active",
			"/proxy/network/v2/api/site/example-site/clients/history",
			"/proxy/protect/api/bootstrap",
			"/api/users/self",
			"/api/system",
			`/proxy/network/api/s/${SITE}/self`
		]) {
			expect(ask(path).allowed, path).toBe(true);
			expect(ask(path).kind, path).toBe("data");
		}
	});

	test("{site} is the one chosen site: another site's name is refused even on a listed template", () => {
		expect(ask("/proxy/network/api/s/other-site/stat/sysinfo").allowed).toBe(false);
		expect(ask("/proxy/network/api/s/other-site/stat/sysinfo").reason).toMatch(/site/);
	});

	test("an id segment must match its own pattern", () => {
		expect(ask(`/proxy/network/api/s/${SITE}/stat/device/00:00:5e:00:53:a1`).allowed).toBe(true);
		expect(ask(`/proxy/network/api/s/${SITE}/stat/device/planted-device-id`).allowed).toBe(false);
		expect(ask(`/proxy/network/api/s/${SITE}/stat/user/abcdef0123456789abcdef01`).allowed).toBe(true);
		expect(ask(`/proxy/network/api/s/${SITE}/stat/user/planted-id`).allowed).toBe(false);
	});

	test("a query name not listed for the path is refused, and one given twice is refused", () => {
		expect(ask("/proxy/network/v2/api/site/example-site/clients/history?within=24").allowed).toBe(true);
		expect(ask("/proxy/network/v2/api/site/example-site/clients/history?_method=DELETE").allowed).toBe(false);
		expect(ask("/proxy/network/v2/api/site/example-site/clients/history?within=24&within=48").allowed).toBe(false);
		expect(ask(`/proxy/network/api/s/${SITE}/stat/sysinfo?v=1`).allowed).toBe(false);
	});

	test("a non-GET on the list is refused before anything is sent, and a POST that looks like a read is listed as possible read", () => {
		const post = ask(`/proxy/network/api/s/${SITE}/stat/sysinfo`, { method: "POST" });
		expect(post.allowed).toBe(false);
		expect(post.listed).toBe("possible read");
		expect(ask(`/proxy/network/api/s/${SITE}/stat/sysinfo`, { method: "DELETE" }).listed).toBe("possible read");
	});

	test("a path with %, a backslash, a semicolon, an empty or dot segment, or an unlisted letter case is refused", () => {
		for (const path of [
			"/proxy/network/api/s/example-site/stat/sys%69nfo",
			"/proxy/network/api/s/example-site/stat/../stat/sysinfo",
			"/proxy/network/api/s/example-site/stat/sysinfo;x=y",
			"/proxy/network/api/s/example-site//stat/sysinfo",
			"/proxy/network/api/s/example-site/./stat/sysinfo",
			"/proxy/network/api/s/example-site/stat/SYSINFO"
		]) {
			expect(ask(path).allowed, path).toBe(false);
		}
	});

	test("a page-file request to an API path is refused whatever Playwright reports", () => {
		expect(ask("/proxy/network/api/s/example-site/stat/sysinfo", { method: "GET" }).kind).toBe("data");
		expect(ask("/proxy/network/integration/v1/info").allowed).toBe(false);
	});

	test("a static file or a page address is refused in the exact mode", () => {
		expect(ask("/network/example-site/clients").allowed).toBe(false);
		expect(ask("/app.js").allowed).toBe(false);
	});
});

describe("made-up rows are recognised before every path rule", () => {
	test("the two made-up client MACs and the made-up ids, in any spelling", () => {
		expect(MADE_UP_MACS).toEqual(["00:00:5e:00:53:01", "00:00:5e:00:53:02"]);
		for (const mac of MADE_UP_MACS) {
			expect(isMadeUpId(mac)).toBe(true);
			expect(isMadeUpId(encodeURIComponent(mac))).toBe(true);
			expect(isMadeUpId(mac.toUpperCase())).toBe(true);
			expect(isMadeUpId(`00-00-5e-00-53-0${mac.slice(-1)}`)).toBe(true);
		}
		for (const id of ["lib-unifi-capture-abcdef12", "LIB-UNIFI-CAPTURE-ABCDEF12", "lib%2dunifi%2dcapture%2dabcdef12"]) {
			expect(isMadeUpId(id), id).toBe(true);
		}
		expect(isMadeUpId("00:00:5e:00:53:a1")).toBe(false);
		expect(isMadeUpId("lib-unifi-capture-planted")).toBe(false);
	});

	test("a request for a made-up id is answered by the tool and never sent, even with %, a bad word or another site in the path", () => {
		const answered = ask(`/proxy/network/api/s/${SITE}/stat/user/${encodeURIComponent("00:00:5e:00:53:01")}`);
		expect(answered.madeUp).toBe(true);
		expect(answered.allowed).toBe(true);
		expect(ask("/proxy/network/api/s/other-site/stat/user/00:00:5e:00:53:02").madeUp).toBe(true);
		expect(ask("/proxy/network/api/s/example-site/cmd/user/lib-unifi-capture-abcdef12").madeUp).toBe(true);
	});
});

describe("the discovery mode's wider rules", () => {
	test("any GET under the two Network prefixes passes the path shape, with the chosen site after /s/ or /site/", () => {
		for (const path of [
			`/proxy/network/api/s/${SITE}/stat/whatever-new`,
			`/proxy/network/v2/api/site/${SITE}/something/new`,
			`/proxy/network/api/s/${SITE}/a/b/c/d`
		]) {
			expect(ask(path, { mode: "discover" }).allowed, path).toBe(true);
		}
		expect(ask("/proxy/network/api/s/other-site/stat/whatever", { mode: "discover" }).allowed).toBe(false);
		expect(ask("/proxy/protect/api/bootstrap", { mode: "discover" }).allowed).toBe(true);
		expect(ask("/api/users/self", { mode: "discover" }).allowed).toBe(true);
		// The console's own api stays exact: an unknown path under /api/ is refused.
		expect(ask("/api/some/new/read", { mode: "discover" }).allowed).toBe(false);
	});

	test("the raw characters never pass, in discovery either: a %, a backslash, a semicolon, an empty or dot segment", () => {
		for (const path of [
			`/proxy/network/api/s/${SITE}/stat/%70lanted`,
			`/proxy/network/api/s/${SITE}/stat/planted\\segment`,
			`/proxy/network/api/s/${SITE}/stat/planted;x`,
			`/proxy/network/api/s/${SITE}/stat//planted`,
			`/proxy/network/api/s/${SITE}/stat/../stat/planted`
		]) {
			expect(ask(path, { mode: "discover" }).allowed, path).toBe(false);
		}
	});

	test("a bad word in the path or a query name is refused, matched in lower case without - and _", () => {
		for (const path of [
			`/proxy/network/api/s/${SITE}/speedTest`,
			`/proxy/network/api/s/${SITE}/speed-test`,
			`/proxy/network/api/s/${SITE}/packet-capture/start`,
			`/proxy/network/api/s/${SITE}/wakeonlan`,
			`/proxy/network/api/s/${SITE}/stat/sysinfo?_method=DELETE`,
			`/proxy/network/api/s/${SITE}/stat/sysinfo?cmd=list`
		]) {
			expect(ask(path, { mode: "discover" }).allowed, path).toBe(false);
		}
	});

	test("a query name is letters, digits and _, at most 40 characters, each once, without the forbidden words", () => {
		expect(ask(`/proxy/network/api/s/${SITE}/stat/whatever?within=24&limit=5`, { mode: "discover" }).allowed).toBe(true);
		for (const query of [
			"_method=x",
			"override=1",
			"action=save",
			"command=y",
			"json=1",
			"a".repeat(41),
			"within=1&within=2",
			"1bad=x",
			"has-dash=x"
		]) {
			expect(ask(`/proxy/network/api/s/${SITE}/stat/whatever?${query}`, { mode: "discover" }).allowed, query).toBe(false);
		}
	});

	test("static files pass in any folder: a static extension, no api or proxy segment in any letter case, and the query rules", () => {
		for (const path of ["/app.js", "/assets/app.css?v=123", "/i18n/en.json", "/fonts/x.woff2", "/img/logo.svg"]) {
			expect(ask(path, { mode: "discover" }).allowed, path).toBe(true);
			expect(ask(path, { mode: "discover" }).kind, path).toBe("static");
		}
		for (const path of ["/API/x.json", "/Proxy/a/x.js", "/proxy/network/api/x.js", "/app.js?_method=x", "/x.planted"]) {
			expect(ask(path, { mode: "discover" }).allowed, path).toBe(false);
		}
	});

	test("page addresses: / and /network/{site}/ with plain words, bad words counted, and nothing else", () => {
		for (const path of ["/", `/network/${SITE}/`, `/network/${SITE}/clients`, `/network/${SITE}/settings/dns`]) {
			expect(ask(path, { mode: "discover" }).allowed, path).toBe(true);
			expect(ask(path, { mode: "discover" }).kind, path).toBe("page");
		}
		for (const path of [`/network/${SITE}/backup`, `/network/other-site/clients`, `/manage/x`]) {
			expect(ask(path, { mode: "discover" }).allowed, path).toBe(false);
		}
		// A path with a static extension under a page address is a static file, not a page.
		expect(ask(`/network/${SITE}/clients.js`, { mode: "discover" }).kind).toBe("static");
	});

	test("a bad word applies to page addresses, not to static file names", () => {
		expect(ask("/network/example-site/clients", { mode: "discover" }).allowed).toBe(true);
		expect(ask("/network/example-site/backup", { mode: "discover" }).allowed).toBe(false);
		expect(ask("/img/update-icon.svg", { mode: "discover" }).allowed).toBe(true);
		expect(ask("/img/update-icon.svg?x=1", { mode: "discover" }).allowed).toBe(true);
	});
});
