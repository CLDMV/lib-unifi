/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/identify-unifi-os.test.vitest.mjs
 *	@Date: 2026-12-12T14:10:24-08:00 (1797113424)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T14:17:06-08:00 (1797113826)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview `identifyController` decides `unifi-os` from the UniFi OS start page and `/api/system` (lib-unifi#61). Real consoles answer
 * their proxy paths with a 401 when the console answers the application `found`, and with the start page when it answers it `not-found` —
 * neither is the `Cannot GET /api` 404 the old match needs — so the console's own system-info answer is the last word. Every fixture is
 * hand-written from the shapes lib-unifi#59 records, with documentation addresses and made-up names; no page text beyond the two start-page
 * marks.
 */

import { describe, expect, test } from "vitest";
import { identifyController } from "@cldmv/lib-unifi";
import { ROWS } from "../src/lib/rows/table.mjs";

const BASE = "https://192.0.2.1";

/** A UniFi OS start page: both marks, nothing else of note. */
const START_PAGE = "<!doctype html><html><head><title>UniFi OS</title></head><body>UNIFI_OS_MANIFEST</body></html>";
/** The same page carrying only the manifest mark. */
const START_PAGE_MANIFEST = "<!doctype html><html><body>UNIFI_OS_MANIFEST</body></html>";
/** The same page carrying only the title mark. */
const START_PAGE_TITLE = "<!doctype html><html><head><title>UniFi OS</title></head><body></body></html>";
/** A console page without either mark (a shell a console could serve before its marks load). */
const PLAIN_200 = "<!doctype html><html><head><title>Console</title></head><body></body></html>";
/** A page that is not a console's. */
const OTHER_PAGE = "<html><body><h1>Home gateway</h1></body></html>";
/** The 401 an application the console answers `found` gives. */
const APP_ERROR = { error: { code: "unauthorized", message: "no session" } };
/** The 200 a console's /api/system answers with (made-up hardware name). */
const SYSTEM_INFO = { name: "example console", hardware: { shortname: "example-console" } };

const html = (body, status = 200, type = "text/html") => new Response(body, { status, headers: { "Content-Type": type } });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const plain = (body, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/plain" } });
/** An answer whose headers.get returns an array, the shape a broken fetch-like produces. */
function arrayType(body, status = 200) {
	const response = noType(body, status);
	const realGet = response.headers.get.bind(response.headers);
	response.headers.get = (name) => (String(name).toLowerCase() === "content-type" ? ["text/html"] : realGet(name));
	return response;
}

/** An answer with no content-type header at all: a stream body gets none, and the body itself decides. */
const noType = (body, status = 200) =>
	new Response(
		new ReadableStream({
			start(controller) {
				controller.enqueue(new TextEncoder().encode(body));
				controller.close();
			}
		}),
		{ status }
	);

/** A routing stub fetch: `routes` maps a path to a Response factory; unknown paths answer 404. Records every call. */
function stubFetch(routes) {
	const calls = [];
	const fetch = async (url, init) => {
		const parsed = new URL(String(url));
		calls.push({ url: String(url), path: parsed.pathname, init });
		const route = routes[parsed.pathname];
		return route ? route(init) : html("Not Found", 404);
	};
	return { fetch, calls };
}

const paths = (calls) => calls.map((c) => c.path);
const signal = (result, name) => result.evidence.find((entry) => entry.signal === name);

describe("identifyController: the UniFi OS start page at the root", () => {
	test("a 200 root with both marks: unifi-os after one request", async () => {
		const { fetch, calls } = stubFetch({ "/": () => html(START_PAGE) });
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unifi-os");
		expect(paths(calls)).toEqual(["/"]);
		expect(result.evidence).toEqual([{ signal: "root-unifi-os", path: "/", status: 200, matched: true, verified: true }]);
		expect(result.unverified).toEqual([]);
	});

	test("the title mark alone, and the manifest mark alone, each decide", async () => {
		for (const page of [START_PAGE_TITLE, START_PAGE_MANIFEST]) {
			const { fetch, calls } = stubFetch({ "/": () => html(page) });
			const result = await identifyController({ baseUrl: BASE, fetch });
			expect(result.kind, page).toBe("unifi-os");
			expect(paths(calls), page).toEqual(["/"]);
			expect(signal(result, "root-unifi-os"), page).toMatchObject({ matched: true, verified: true });
		}
	});

	test("a 200 root without the marks is not decided by them: the proxy paths follow", async () => {
		const { fetch, calls } = stubFetch({
			"/": () => html(PLAIN_200),
			"/proxy/network/api": () => html(START_PAGE),
			"/proxy/protect/api": () => html(START_PAGE),
			"/api/system": () => json(SYSTEM_INFO)
		});
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unifi-os");
		expect(paths(calls)).toEqual(["/", "/proxy/network/api", "/proxy/protect/api", "/api/system"]);
		expect(signal(result, "root-unifi-os")).toBeUndefined();
		expect(signal(result, "system-info")).toMatchObject({ path: "/api/system", status: 200, matched: true, verified: true });
		expect(result.unverified).toEqual([]);
	});

	test("a page that carries both the /manage/ base href and a start-page mark is standalone", async () => {
		const { fetch, calls } = stubFetch({ "/": () => html('<base href="/manage/"><body>UNIFI_OS_MANIFEST</body>') });
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("standalone");
		expect(paths(calls)).toEqual(["/"]);
		expect(signal(result, "root-manage-page")).toMatchObject({ matched: true });
	});

	test("a JSON root answer carrying a mark is not the start page: the check goes on", async () => {
		const { fetch, calls } = stubFetch({ "/": () => json({ note: "UNIFI_OS_MANIFEST" }) });
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("not-unifi");
		expect(paths(calls)).toEqual(["/", "/proxy/network/api", "/proxy/protect/api", "/api/system"]);
	});

	test("a text/plain root answer carrying a mark is not the start page, even one that starts with <: the check goes on", async () => {
		const { fetch, calls } = stubFetch({ "/": () => plain("<title>UniFi OS</title>") });
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("not-unifi");
		expect(paths(calls)).toEqual(["/", "/proxy/network/api", "/proxy/protect/api", "/api/system"]);
	});

	test("a root answer with no content-type header decides from the body: HTML is the start page", async () => {
		const { fetch, calls } = stubFetch({ "/": () => noType(START_PAGE_TITLE) });
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unifi-os");
		expect(paths(calls)).toEqual(["/"]);
		expect(signal(result, "root-unifi-os")).toMatchObject({ matched: true, verified: true });
	});

	test("a root answer with no content-type header whose body does not start with < is not the start page", async () => {
		const { fetch, calls } = stubFetch({ "/": () => noType("docs: <title>UniFi OS</title>") });
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("not-unifi");
		expect(paths(calls)).toEqual(["/", "/proxy/network/api", "/proxy/protect/api", "/api/system"]);
	});

	test("a root answer whose headers.get returns an array does not throw: not-unifi", async () => {
		const { fetch, calls } = stubFetch({ "/": () => arrayType(PLAIN_200) });
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("not-unifi");
		expect(paths(calls)).toEqual(["/", "/proxy/network/api", "/proxy/protect/api", "/api/system"]);
	});

	test("a start page sent as text/html, text/html is the start page", async () => {
		const { fetch, calls } = stubFetch({ "/": () => html(START_PAGE, 200, "text/html, text/html") });
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unifi-os");
		expect(paths(calls)).toEqual(["/"]);
	});

	test("the detect.system row names the /api/system request identifyController really asks", async () => {
		const row = ROWS.find((entry) => entry.id === "detect.system@legacy:api-system");
		const { fetch, calls } = stubFetch({ "/": () => html(PLAIN_200) });
		await identifyController({ baseUrl: BASE, fetch });
		expect(row?.path).toBe("/api/system");
		expect(calls.map((call) => call.path)).toContain(row?.path);
	});
});

describe("identifyController: /api/system is the last word after a 200 root without the marks", () => {
	test("a console that answers its proxy paths with the start page (neither app carries the old 404): unifi-os after four requests", async () => {
		const { fetch, calls } = stubFetch({
			"/": () => html(PLAIN_200),
			"/proxy/network/api": () => html(START_PAGE),
			"/proxy/protect/api": () => html(START_PAGE),
			"/api/system": () => json(SYSTEM_INFO)
		});
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unifi-os");
		expect(paths(calls)).toEqual(["/", "/proxy/network/api", "/proxy/protect/api", "/api/system"]);
	});

	test("a 401 on both proxy paths, then /api/system answers: unifi-os", async () => {
		const { fetch, calls } = stubFetch({
			"/": () => html(PLAIN_200),
			"/proxy/network/api": () => json(APP_ERROR, 401),
			"/proxy/protect/api": () => json(APP_ERROR, 401),
			"/api/system": () => json(SYSTEM_INFO)
		});
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unifi-os");
		expect(paths(calls)).toEqual(["/", "/proxy/network/api", "/proxy/protect/api", "/api/system"]);
		expect(result.unverified).toEqual([]);
	});

	test("a 401 on a proxy path without /api/system answering: unknown", async () => {
		const { fetch } = stubFetch({
			"/": () => html(PLAIN_200),
			"/proxy/network/api": () => json(APP_ERROR, 401),
			"/proxy/protect/api": () => html("Not Found", 404),
			"/api/system": () => json(APP_ERROR, 401)
		});
		expect((await identifyController({ baseUrl: BASE, fetch })).kind).toBe("unknown");
	});

	test.each([
		["a 401", () => json(APP_ERROR, 401)],
		["a 403", () => html("Forbidden", 403)],
		["a 429", () => html("slow down", 429)],
		["a 5xx", () => html("Bad Gateway", 502)]
	])("%s on /api/system is inconclusive: unknown", async (_name, answer) => {
		const { fetch } = stubFetch({
			"/": () => html(PLAIN_200),
			"/proxy/network/api": () => html("Not Found", 404),
			"/proxy/protect/api": () => html("Not Found", 404),
			"/api/system": answer
		});
		expect((await identifyController({ baseUrl: BASE, fetch })).kind).toBe("unknown");
	});

	test("a /api/system request that never answers ends in unknown at the timeout", { timeout: 5000 }, async () => {
		const { fetch } = stubFetch({
			"/": () => html(PLAIN_200),
			"/proxy/network/api": () => html("Not Found", 404),
			"/proxy/protect/api": () => html("Not Found", 404),
			"/api/system": () => new Promise(() => {})
		});
		const result = await identifyController({ baseUrl: BASE, fetch, timeoutMs: 50 });
		expect(result.kind).toBe("unknown");
		expect(signal(result, "system-info")).toMatchObject({ status: null, matched: false, error: "TimeoutError" });
	});

	test("a 404 on /api/system with nothing else matching: not-unifi after four requests", async () => {
		const { fetch, calls } = stubFetch({ "/": () => html(PLAIN_200) });
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("not-unifi");
		expect(paths(calls)).toEqual(["/", "/proxy/network/api", "/proxy/protect/api", "/api/system"]);
		expect(result.unverified).toEqual([]);
	});

	test("a 200 /api/system without the hardware.shortname is not a match: not-unifi", async () => {
		const { fetch } = stubFetch({
			"/": () => html(PLAIN_200),
			"/proxy/network/api": () => html("Not Found", 404),
			"/proxy/protect/api": () => html("Not Found", 404),
			"/api/system": () => json({ meta: { up: true }, data: [] })
		});
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("not-unifi");
		expect(signal(result, "system-info")).toMatchObject({ status: 200, matched: false, verified: true });
	});

	test("a 429 on a proxy path counts the same as a 401: unknown", async () => {
		const { fetch } = stubFetch({
			"/": () => html(PLAIN_200),
			"/proxy/network/api": () => html("slow down", 429),
			"/proxy/protect/api": () => html("Not Found", 404),
			"/api/system": () => html("Not Found", 404)
		});
		expect((await identifyController({ baseUrl: BASE, fetch })).kind).toBe("unknown");
	});

	test("a catch-all that answers the same page without the mark everywhere: not-unifi (a plain 2xx is no match)", async () => {
		const { fetch, calls } = stubFetch({
			"/": () => html(OTHER_PAGE),
			"/proxy/network/api": () => html(OTHER_PAGE),
			"/proxy/protect/api": () => html(OTHER_PAGE),
			"/api/system": () => html(OTHER_PAGE)
		});
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("not-unifi");
		expect(paths(calls)).toEqual(["/", "/proxy/network/api", "/proxy/protect/api", "/api/system"]);
		// The root 200 is matched as a 200 root (root-ok); none of the deciding signals matches.
		for (const name of ["proxy-network-api", "proxy-protect-api", "system-info"]) {
			expect(signal(result, name), name).toMatchObject({ matched: false });
		}
	});
});
