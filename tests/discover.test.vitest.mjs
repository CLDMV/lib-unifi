/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/discover.test.vitest.mjs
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
 * @fileoverview `discoverController` (lib-unifi#59): what runs at one address, without a login. The kinds and their request
 * budgets, the application decisions against the design's case table, the ports walk, the config refusals, and what the result
 * never carries. Every response here is hand-written from the shapes the design records, with documentation addresses and made-up
 * names; no device is contacted (the fetch is a stub). The TLS-dependent behaviour (the key read by handshake, the pins walk, a
 * key that changes partway through) has its own file against a local server.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { discoverController, identifyController } from "@cldmv/lib-unifi";
import { isManagePage, isStatusShape } from "../src/lib/drivers/unifi-os/console.mjs";

const BASE = "https://192.0.2.1";

/** A hand-written UniFi OS console start page: the literal title mark. */
const START_PAGE = '<!doctype html><html><head><title>UniFi OS</title></head><body><div id="app"></div></body></html>';
/** The same page by its manifest mark. */
const START_PAGE_MANIFEST = "<html><body>UNIFI_OS_MANIFEST</body></html>";
/** The page a standalone Network application serves while it starts: its base is /manage/. */
const MANAGE_PAGE = '<!doctype html><html><head><base href="/manage/"><title>Starting</title></head><body></body></html>';
/** An ISP-router-style page: no mark anywhere. */
const ROUTER_PAGE = "<html><body><h1>Home gateway</h1></body></html>";
/** The JSON the 401 of an application the console answers `found` carries. */
const APP_ERROR = JSON.stringify({ error: { code: "unauthorized", message: "no session" } });
/** The JSON a console's /api/system answers with — the identity fields, and the fields that must never come back. */
const SYSTEM_INFO = {
	name: "Example console",
	hardware: { shortname: "EXAMPLE-MODEL" },
	mac: "00:00:5e:00:53:aa",
	cloudName: "example-cloud-name",
	sso: { enabled: true }
};
/** The status document a standalone Network application serves without a login. */
const STATUS_BODY = { meta: { up: true, server_version: "10.2.105", uuid: "00000000-0000-4000-8000-000000000000" } };

const html = (body, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/html" } });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const unauthorized = () => new Response(APP_ERROR, { status: 401, headers: { "Content-Type": "application/json" } });
const redirect = (location, status = 302) => new Response(null, { status, headers: { Location: location } });

/** The paths of the console's application round, in the order they are sent. */
const APP_PATHS = [
	"/proxy/no-such-app/api",
	"/proxy/network/api",
	"/proxy/protect/api",
	"/proxy/access/api",
	"/proxy/talk/api",
	"/proxy/connect/api"
];

/**
 * A routing stub fetch: `routes` maps a path to a Response (or a factory); unknown paths answer 404. A route may also be a
 * function of the request URL's port, so the ports walk can be exercised: `byPort` maps a port number to its own routes map.
 * Records every call with the URL's port.
 */
function stubFetch(routes = {}, { byPort = {}, status = 404, statusText = "Not Found" } = {}) {
	const calls = [];
	// A plain Response route is a template: its body is read once and every request gets a fresh copy,
	// so a route answered on several ports of a walk answers the same every time.
	const bodies = new WeakMap();
	const textOf = (response) => {
		if (!bodies.has(response)) bodies.set(response, response.text());
		return bodies.get(response);
	};
	const fetch = async (url, init) => {
		const parsed = new URL(String(url));
		// The port the request really went to: the scheme's own when the URL carries none.
		const port = parsed.port === "" ? (parsed.protocol === "https:" ? 443 : 80) : Number(parsed.port);
		calls.push({ url: String(url), path: parsed.pathname, port, init });
		const table = byPort[port] ?? routes;
		const route = table[parsed.pathname];
		if (route) {
			if (typeof route === "function") return route();
			const body = await textOf(route);
			return new Response(body, { status: route.status, headers: route.headers });
		}
		return html(statusText, status);
	};
	return { fetch, calls };
}

const paths = (calls) => calls.map((call) => call.path);
const ports = (calls) => calls.map((call) => call.port);

describe("a UniFi OS console", () => {
	test("a root carrying only the manifest mark is the start page too", async () => {
		const { fetch } = stubFetch({
			"/": html(START_PAGE_MANIFEST),
			"/api/system": json(SYSTEM_INFO),
			"/proxy/no-such-app/api": html(START_PAGE),
			"/proxy/network/api": unauthorized()
		});
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unifi-os");
		expect(result.model).toBe("EXAMPLE-MODEL");
	});

	test("the start page decides the kind, and the application round follows: eight requests", async () => {
		const { fetch, calls } = stubFetch({
			"/": html(START_PAGE),
			"/api/system": json(SYSTEM_INFO),
			"/proxy/no-such-app/api": html(START_PAGE),
			"/proxy/network/api": unauthorized(),
			"/proxy/protect/api": unauthorized(),
			"/proxy/access/api": html(START_PAGE),
			"/proxy/talk/api": html(START_PAGE),
			"/proxy/connect/api": html(START_PAGE)
		});
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unifi-os");
		expect(paths(calls)).toEqual(["/", "/api/system", ...APP_PATHS]);
		expect(result.baseUrl).toBe(BASE);
		expect(result.model).toBe("EXAMPLE-MODEL");
		expect(result.name).toBe("Example console");
		expect(result.version).toBe(null);
		expect(result.apps).toEqual({
			network: { state: "found", reason: null, version: null },
			protect: { state: "found", reason: null, version: null },
			access: { state: "not-found", reason: null, version: null },
			talk: { state: "unknown", reason: "path-unverified", version: null },
			connect: { state: "unknown", reason: "path-unverified", version: null }
		});
		expect(result.certificate).toBe(null);
	});

	test("the identity comes from /api/system, and its MAC, cloud and SSO fields never come back", async () => {
		const { fetch } = stubFetch({
			"/": html(START_PAGE),
			"/api/system": json(SYSTEM_INFO),
			"/proxy/no-such-app/api": html(START_PAGE),
			"/proxy/network/api": unauthorized()
		});
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.model).toBe("EXAMPLE-MODEL");
		expect(result.name).toBe("Example console");
		expect(JSON.stringify(result)).not.toContain("00:00:5e:00:53:aa");
		expect(JSON.stringify(result)).not.toContain("example-cloud-name");
		expect(JSON.stringify(result)).not.toContain("sso");
	});

	test("a console whose root answers a bare 200 is still decided, by /api/system, in the same eight requests", async () => {
		const { fetch, calls } = stubFetch({
			"/": html(ROUTER_PAGE),
			"/api/system": json(SYSTEM_INFO),
			"/proxy/no-such-app/api": html(START_PAGE),
			"/proxy/network/api": unauthorized(),
			"/proxy/protect/api": html(START_PAGE)
		});
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unifi-os");
		expect(paths(calls)).toEqual(["/", "/api/system", ...APP_PATHS]);
		expect(result.apps.network).toEqual({ state: "found", reason: null, version: null });
		expect(result.apps.protect).toEqual({ state: "not-found", reason: null, version: null });
		expect(result.apps.access).toEqual({ state: "unknown", reason: "unrecognised", version: null });
	});

	test("a recorder with only Protect: Network and Access not-found beside it, Protect found", async () => {
		const { fetch } = stubFetch({
			"/": html(START_PAGE),
			"/api/system": json(SYSTEM_INFO),
			"/proxy/no-such-app/api": html(START_PAGE),
			"/proxy/network/api": html(START_PAGE),
			"/proxy/protect/api": unauthorized(),
			"/proxy/access/api": html(START_PAGE)
		});
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unifi-os");
		expect(result.apps.network).toEqual({ state: "not-found", reason: null, version: null });
		expect(result.apps.protect).toEqual({ state: "found", reason: null, version: null });
		expect(result.apps.access).toEqual({ state: "not-found", reason: null, version: null });
	});

	test("everything behind a login: the control refuses too, so every application is login-required", async () => {
		const { fetch } = stubFetch({
			"/": html(START_PAGE),
			"/api/system": json(SYSTEM_INFO),
			"/proxy/no-such-app/api": unauthorized(),
			"/proxy/network/api": unauthorized(),
			"/proxy/protect/api": unauthorized(),
			"/proxy/access/api": unauthorized(),
			"/proxy/talk/api": unauthorized(),
			"/proxy/connect/api": unauthorized()
		});
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unifi-os");
		for (const app of ["network", "protect", "access", "talk", "connect"]) {
			expect(result.apps[app]).toEqual({ state: "unknown", reason: "login-required", version: null });
		}
	});

	test("a Talk 401 is found but marked verified: false — its path was never seen on a real device", async () => {
		const { fetch } = stubFetch({
			"/": html(START_PAGE),
			"/api/system": json(SYSTEM_INFO),
			"/proxy/no-such-app/api": html(START_PAGE),
			"/proxy/network/api": unauthorized(),
			"/proxy/talk/api": unauthorized()
		});
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.apps.talk).toEqual({ state: "found", reason: null, version: null, verified: false });
		expect(result.apps.network).toEqual({ state: "found", reason: null, version: null });
		expect(result.evidence.find((entry) => entry.signal === "app-talk")).toMatchObject({ matched: true, verified: false });
		expect(result.evidence.find((entry) => entry.signal === "app-network")).toMatchObject({ matched: true, verified: true });
	});

	test("an application answering anything else is unrecognised — the talk rule only covers the start page", async () => {
		const { fetch } = stubFetch({
			"/": html(START_PAGE),
			"/api/system": json(SYSTEM_INFO),
			"/proxy/no-such-app/api": html(START_PAGE)
			// every application answers the 404 default
		});
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unifi-os");
		expect(result.apps.network).toEqual({ state: "unknown", reason: "unrecognised", version: null });
		expect(result.apps.protect).toEqual({ state: "unknown", reason: "unrecognised", version: null });
		expect(result.apps.talk).toEqual({ state: "unknown", reason: "unrecognised", version: null });
	});

	test("talk and connect answering the start page are path-unverified, never not-found", async () => {
		const { fetch } = stubFetch({
			"/": html(START_PAGE),
			"/api/system": json(SYSTEM_INFO),
			"/proxy/no-such-app/api": html(START_PAGE),
			"/proxy/network/api": unauthorized(),
			"/proxy/protect/api": html(START_PAGE),
			"/proxy/access/api": html(START_PAGE),
			"/proxy/talk/api": html(START_PAGE),
			"/proxy/connect/api": html(START_PAGE)
		});
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.apps.network).toEqual({ state: "found", reason: null, version: null });
		expect(result.apps.protect).toEqual({ state: "not-found", reason: null, version: null });
		expect(result.apps.access).toEqual({ state: "not-found", reason: null, version: null });
		expect(result.apps.talk).toEqual({ state: "unknown", reason: "path-unverified", version: null });
		expect(result.apps.connect).toEqual({ state: "unknown", reason: "path-unverified", version: null });
	});

	test("a 403, and a redirect to a login page, are login-required; a 503 is server-error", async () => {
		const { fetch } = stubFetch({
			"/": html(START_PAGE),
			"/api/system": json(SYSTEM_INFO),
			"/proxy/no-such-app/api": html(START_PAGE),
			"/proxy/network/api": html("Forbidden", 403),
			"/proxy/protect/api": redirect("/auth/login"),
			"/proxy/access/api": html("updating", 503)
		});
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.apps.network).toEqual({ state: "unknown", reason: "login-required", version: null });
		expect(result.apps.protect).toEqual({ state: "unknown", reason: "login-required", version: null });
		expect(result.apps.access).toEqual({ state: "unknown", reason: "server-error", version: null });
	});

	test("a gateway restarting: 503 everywhere, the control too — server-error, and the kind is unknown", async () => {
		const { fetch, calls } = stubFetch({
			"/": html("updating", 503),
			"/status": html("updating", 503)
		});
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unknown");
		// Every port of the walk is inconclusive, and none is asked twice.
		expect(paths(calls)).toEqual(["/", "/status", "/", "/status", "/", "/status"]);
		expect(ports(calls)).toEqual([443, 443, 8443, 8443, 11443, 11443]);
		expect(result.apps).toEqual({});
	});
});

describe("a standalone Network application", () => {
	test("the root's redirect to /manage confirmed by /status: standalone, two requests, the server's version", async () => {
		const { fetch, calls } = stubFetch({ "/": () => redirect("/manage"), "/status": json(STATUS_BODY) });
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("standalone");
		expect(paths(calls)).toEqual(["/", "/status"]);
		expect(result.baseUrl).toBe(BASE);
		expect(result.model).toBe(null);
		expect(result.name).toBe(null);
		expect(result.version).toBe("10.2.105");
		expect(result.apps).toEqual({
			network: { state: "found", reason: null, version: "10.2.105" },
			protect: { state: "unknown", reason: "not-asked", version: null },
			access: { state: "unknown", reason: "not-asked", version: null },
			talk: { state: "unknown", reason: "not-asked", version: null },
			connect: { state: "unknown", reason: "not-asked", version: null }
		});
	});

	test("the root's own manage page decides it too, in one request, with no version to show", async () => {
		const { fetch, calls } = stubFetch({ "/": html(MANAGE_PAGE) });
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("standalone");
		expect(paths(calls)).toEqual(["/"]);
		expect(result.version).toBe(null);
		expect(result.apps.network).toEqual({ state: "found", reason: null, version: null });
	});

	test("a root that answers neither mark nor redirect is still asked /status: a 404 root and a status shape", async () => {
		const { fetch, calls } = stubFetch({ "/": html("gone", 404), "/status": json(STATUS_BODY) });
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("standalone");
		expect(paths(calls)).toEqual(["/", "/status"]);
	});

	test("a redirect to /manage that /status does not confirm is unknown, not standalone", async () => {
		const { fetch } = stubFetch({ "/": () => redirect("/manage"), "/status": html(ROUTER_PAGE) });
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unknown");
		expect(result.apps).toEqual({});
	});
});

describe("not UniFi, and unknown", () => {
	test("a 404 root and a 404 status: not-unifi, two requests per port, no application asked", async () => {
		const { fetch, calls } = stubFetch({});
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("not-unifi");
		expect(paths(calls)).toEqual(["/", "/status", "/", "/status", "/", "/status"]);
		expect(paths(calls).some((path) => path.startsWith("/proxy/"))).toBe(false);
		expect(result.apps).toEqual({});
		expect(result.model).toBe(null);
		expect(result.name).toBe(null);
		expect(result.version).toBe(null);
	});

	test("a 200 root whose /api/system is not a console's: not-unifi, and /status is not asked", async () => {
		const { fetch, calls } = stubFetch({ "/": html(ROUTER_PAGE), "/api/system": json({ hello: "world" }) });
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("not-unifi");
		expect(paths(calls)).toEqual(["/", "/api/system", "/", "/api/system", "/", "/api/system"]);
		expect(paths(calls).some((path) => path === "/status")).toBe(false);
	});

	test("a login wall at the root: unknown, not not-unifi", async () => {
		const { fetch } = stubFetch({ "/": html("unauthorized", 401), "/status": html("gone", 404) });
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unknown");
	});

	test("a 429 at the root: unknown", async () => {
		const { fetch } = stubFetch({ "/": html("slow down", 429), "/status": html("gone", 404) });
		expect((await discoverController({ baseUrl: BASE, fetch })).kind).toBe("unknown");
	});

	test("nothing answered: unknown, with the failure in the evidence", async () => {
		const fetch = async () => {
			throw new Error("ECONNREFUSED");
		};
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unknown");
		expect(result.apps).toEqual({});
		expect(result.evidence).toHaveLength(3);
		for (const entry of result.evidence) expect(entry).toMatchObject({ status: null, matched: false, error: "Error" });
	});
});

describe("the ports walk", () => {
	test("no port: 443, then 8443, then 11443, stopping at the first console", async () => {
		const { fetch, calls } = stubFetch(
			{},
			{
				byPort: {
					443: { "/": html("gone", 404), "/status": html("gone", 404) },
					8443: {
						"/": html(START_PAGE),
						"/api/system": json(SYSTEM_INFO),
						"/proxy/no-such-app/api": html(START_PAGE),
						"/proxy/network/api": unauthorized()
					},
					11443: { "/": html("never asked") }
				}
			}
		);
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unifi-os");
		expect(result.baseUrl).toBe("https://192.0.2.1:8443");
		expect(ports(calls)).toEqual([443, 443, 8443, 8443, 8443, 8443, 8443, 8443, 8443, 8443]);
		expect(calls).toHaveLength(10);
	});

	test("all three ports answer conclusively without matching: not-unifi, six requests", async () => {
		const { fetch, calls } = stubFetch({});
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("not-unifi");
		expect(calls).toHaveLength(6);
		expect(ports(calls)).toEqual([443, 443, 8443, 8443, 11443, 11443]);
		expect(result.baseUrl).toBe(BASE);
	});

	test("an inconclusive port keeps the walk from not-unifi", async () => {
		const { fetch } = stubFetch(
			{},
			{ byPort: { 443: { "/": html("unauthorized", 401), "/status": html("gone", 404) }, 8443: {}, 11443: {} } }
		);
		expect((await discoverController({ baseUrl: BASE, fetch })).kind).toBe("unknown");
	});

	test("a written port, :443 included, is the only one asked", async () => {
		const { fetch, calls } = stubFetch({ "/": html("gone", 404), "/status": html("gone", 404) });
		const result = await discoverController({ baseUrl: `${BASE}:8443`, fetch });
		expect(result.kind).toBe("not-unifi");
		expect(calls).toHaveLength(2);
		expect(ports(calls)).toEqual([8443, 8443]);
		expect(result.baseUrl).toBe("https://192.0.2.1:8443");
	});

	test("the evidence carries the port each request went to", async () => {
		const { fetch } = stubFetch({
			"/": html(START_PAGE),
			"/api/system": json(SYSTEM_INFO),
			"/proxy/no-such-app/api": html(START_PAGE),
			"/proxy/network/api": unauthorized()
		});
		const result = await discoverController({ baseUrl: BASE, fetch });
		for (const entry of result.evidence) expect(entry.port).toBe(443);
		expect(result.evidence.map((entry) => entry.signal)).toEqual([
			"root-unifi-os",
			"system-info",
			"app-control",
			"app-network",
			"app-protect",
			"app-access",
			"app-talk",
			"app-connect"
		]);
	});
});

describe("the requests the tool sends", () => {
	test("every request is a bare GET with no credential header, and anything else in the options is ignored", async () => {
		const { fetch, calls } = stubFetch({
			"/": html(START_PAGE),
			"/api/system": json(SYSTEM_INFO),
			"/proxy/no-such-app/api": html(START_PAGE),
			"/proxy/network/api": unauthorized()
		});
		await discoverController({
			baseUrl: BASE,
			fetch,
			timeoutMs: 2500,
			credentials: { apiKey: "doc-api-key", legacy: { username: "doc-user", password: "doc-password" } },
			site: "example-site",
			enrich: true
		});
		for (const call of calls) {
			expect(call.init.method).toBe("GET");
			expect(call.init.redirect).toBe("manual");
			expect(call.init.credentials).toBe("omit");
			expect(Object.keys(call.init.headers)).toEqual(["Accept"]);
		}
	});

	test("a request is never retried: a 500 root and a 500 status are two requests on the one port", async () => {
		const { fetch, calls } = stubFetch({ "/": html("down", 500), "/status": html("down", 500) });
		const result = await discoverController({ baseUrl: `${BASE}:8443`, fetch });
		expect(result.kind).toBe("unknown");
		expect(calls).toHaveLength(2);
	});

	test("a body past 64 KiB is cut, so a mark beyond the cut does not match", async () => {
		const padded = `${"<p>filler</p>".repeat(12000)}<title>UniFi OS</title>`;
		expect(padded.length).toBeGreaterThan(65536);
		const { fetch, calls } = stubFetch({ "/": html(padded), "/api/system": json({ hello: true }) });
		const result = await discoverController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("not-unifi");
		expect(paths(calls)).toEqual(["/", "/api/system", "/", "/api/system", "/", "/api/system"]);
	});
});

describe("the whole call's 15 seconds", () => {
	test("a call that starts with no time left asks nothing", async () => {
		const realNow = Date.now.bind(Date);
		let reads = 0;
		const spy = vi.spyOn(Date, "now").mockImplementation(() => (reads++ === 0 ? realNow() : realNow() + 16000));
		try {
			const { fetch, calls } = stubFetch({});
			const result = await discoverController({ baseUrl: BASE, fetch });
			expect(result.kind).toBe("unknown");
			expect(calls).toHaveLength(0);
			expect(result.evidence).toEqual([]);
		} finally {
			spy.mockRestore();
		}
	});

	test("what was learned before the limit is returned, and nothing further is asked", async () => {
		const realNow = Date.now.bind(Date);
		let reads = 0;
		const spy = vi.spyOn(Date, "now").mockImplementation(() => (reads++ < 4 ? realNow() : realNow() + 16000));
		try {
			const { fetch, calls } = stubFetch({ "/": html(ROUTER_PAGE), "/api/system": json({ hello: true }) });
			const result = await discoverController({ baseUrl: BASE, fetch });
			expect(result.kind).toBe("not-unifi");
			expect(calls).toHaveLength(2);
			expect(ports(calls)).toEqual([443, 443]);
		} finally {
			spy.mockRestore();
		}
	});
});

describe("the config the call refuses, before any connection", () => {
	/** A valid pin that differs from every test certificate's key. */
	const pin = `sha256/${Buffer.alloc(32, 7).toString("base64")}`;
	test.each([
		["no baseUrl at all", {}, "CONFIG_BASE_URL_REQUIRED"],
		["an empty baseUrl", { baseUrl: "   " }, "CONFIG_BASE_URL_REQUIRED"],
		["a scheme that is not http or https", { baseUrl: "ftp://192.0.2.1" }, "CONFIG_BASE_URL_SCHEME"],
		["a path", { baseUrl: "https://192.0.2.1/manage" }, "CONFIG_BASE_URL_PATH"],
		["a query", { baseUrl: "https://192.0.2.1/?x=1" }, "CONFIG_BASE_URL_QUERY"],
		["a fragment", { baseUrl: "https://192.0.2.1/#x" }, "CONFIG_BASE_URL_FRAGMENT"],
		["userinfo", { baseUrl: "https://user:pass@192.0.2.1" }, "CONFIG_BASE_URL_USERINFO"],
		["a fetch that is not a function", { baseUrl: BASE, fetch: "nope" }, "CONFIG_FETCH_REQUIRED"],
		[
			"a fetch together with pins",
			{ baseUrl: BASE, fetch: async () => new Response(""), tls: { spkiPins: [pin] } },
			"CONFIG_TLS_PINS_WITH_FETCH"
		],
		["http together with pins", { baseUrl: "http://192.0.2.1", tls: { spkiPins: [pin] } }, "CONFIG_TLS_PINS_WITH_HTTP"],
		["a non-integer timeout", { baseUrl: BASE, fetch: async () => new Response(""), timeoutMs: 1.5 }, "CONFIG_TIMEOUT_INVALID"]
	])("%s", async (_label, options, code) => {
		await expect(discoverController(options)).rejects.toMatchObject({ code });
	});

	test("a pin list that does not parse is refused before anything is sent", async () => {
		await expect(discoverController({ baseUrl: BASE, tls: { spkiPins: ["not-a-pin"] } })).rejects.toMatchObject({
			code: "CONFIG_TLS_PIN_INVALID"
		});
	});
});

describe("the shared answer rules the kind decision reads", () => {
	test("the manage page mark, and only it", () => {
		expect(isManagePage(MANAGE_PAGE)).toBe(true);
		expect(isManagePage("<BASE HREF='/manage/'>")).toBe(true);
		expect(isManagePage('<base href="/manage-alt/">')).toBe(false);
		expect(isManagePage(ROUTER_PAGE)).toBe(false);
		expect(isManagePage("")).toBe(false);
	});

	test("the status shape: meta.up as a boolean or its string", () => {
		expect(isStatusShape(STATUS_BODY)).toBe(true);
		expect(isStatusShape({ meta: { up: "false" } })).toBe(true);
		expect(isStatusShape({ meta: {} })).toBe(false);
		expect(isStatusShape({ meta: { up: 1 } })).toBe(false);
		expect(isStatusShape({})).toBe(false);
		expect(isStatusShape(null)).toBe(false);
	});
});

describe("the identifyController fix the design carries (#61)", () => {
	test("the start page and /api/system decide unifi-os there too", async () => {
		const { fetch } = stubFetch({
			"/": html(START_PAGE),
			"/proxy/network/api": html(START_PAGE),
			"/proxy/protect/api": html(START_PAGE)
		});
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unifi-os");
		expect(result.evidence.find((entry) => entry.signal === "root-unifi-os")?.matched).toBe(true);
	});

	test("a console that answers both proxy paths with its start page is decided by /api/system", async () => {
		const { fetch, calls } = stubFetch({
			"/": html(ROUTER_PAGE),
			"/proxy/network/api": html(START_PAGE),
			"/proxy/protect/api": html(START_PAGE),
			"/api/system": json(SYSTEM_INFO)
		});
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unifi-os");
		expect(paths(calls)).toEqual(["/", "/proxy/network/api", "/proxy/protect/api", "/api/system"]);
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});
