/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/identify.test.vitest.mjs
 *	@Date: 2026-12-09T13:54:41-08:00 (1796853281)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T13:56:50-08:00 (1796853410)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { identifyController } from "@cldmv/lib-unifi";
import { isUnifiError } from "../src/lib/errors.mjs";

// Every response here is hand-written: nothing is captured from a device, and nothing
// touches the network (the fetch is a stub). Addresses are RFC 5737 documentation ranges.

const BASE = "https://192.0.2.1";

/** A hand-written UniFi OS console landing page: a single-page app shell, no /manage/ base. */
const UNIFI_OS_ROOT = '<!doctype html><html><head><title>Console</title></head><body><div id="root"></div></body></html>';
/** The page a standalone Network application serves while it starts (its pages live below /manage/). */
const STANDALONE_STARTING = '<!doctype html><html><head><base href="/manage/"><title>Starting</title></head><body></body></html>';
/** An ISP-router-style page. */
const ROUTER_PAGE = "<html><body><h1>Home gateway</h1></body></html>";
/** What an Express-style proxy answers for an unknown path below the console's own prefix. */
const CANNOT_GET = "Cannot GET /api";

const html = (body, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/html" } });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const redirect = (location, status = 302) => new Response(null, { status, headers: { Location: location } });
const STATUS_BODY = { meta: { up: true, server_version: "0.0.0", uuid: "00000000-0000-4000-8000-000000000000" }, data: [] };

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

// The helper must never exit the process or log.
const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
	throw new Error("process.exit must never be called");
});
const consoleSpies = ["log", "info", "warn", "error", "debug"].map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
afterEach(() => {
	expect(exitSpy).not.toHaveBeenCalled();
	for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
});

describe("identifyController: a UniFi OS console", () => {
	test("root answers 200 and /proxy/network/api answers 'Cannot GET /api': kind unifi-os, the proxy signal flagged unverified", async () => {
		const { fetch, calls } = stubFetch({ "/": () => html(UNIFI_OS_ROOT), "/proxy/network/api": () => html(CANNOT_GET, 404) });
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unifi-os");
		expect(paths(calls)).toEqual(["/", "/proxy/network/api"]);
		expect(result.unverified).toEqual(["proxy-network-api"]);
		expect(result.evidence.find((e) => e.signal === "proxy-network-api")).toMatchObject({
			path: "/proxy/network/api",
			status: 404,
			matched: true,
			verified: false
		});
		expect(result.evidence.find((e) => e.signal === "root-ok")).toMatchObject({ path: "/", status: 200, matched: true, verified: true });
	});

	test("a console with only the Protect application: the second proxy request decides", async () => {
		const { fetch, calls } = stubFetch({ "/": () => html(UNIFI_OS_ROOT), "/proxy/protect/api": () => html(CANNOT_GET, 404) });
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unifi-os");
		expect(paths(calls)).toEqual(["/", "/proxy/network/api", "/proxy/protect/api"]);
		expect(result.unverified).toEqual(["proxy-protect-api"]);
	});

	test("the protect request is not sent once the network one matched", async () => {
		const { fetch, calls } = stubFetch({ "/": () => html(UNIFI_OS_ROOT), "/proxy/network/api": () => html(CANNOT_GET, 404) });
		await identifyController({ baseUrl: BASE, fetch });
		expect(paths(calls)).not.toContain("/proxy/protect/api");
	});

	test("a 200 on the proxy path without the 'Cannot GET /api' text is not a match (a catch-all answers 200 everywhere)", async () => {
		const { fetch } = stubFetch({
			"/": () => html(ROUTER_PAGE),
			"/proxy/network/api": () => html(ROUTER_PAGE),
			"/proxy/protect/api": () => html(ROUTER_PAGE)
		});
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("not-unifi");
		expect(result.unverified).toEqual([]);
	});
});

describe("identifyController: a standalone Network application", () => {
	test("root redirects to /manage and /status answers the status JSON: kind standalone, nothing unverified", async () => {
		const { fetch, calls } = stubFetch({ "/": () => redirect("/manage"), "/status": () => json(STATUS_BODY) });
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("standalone");
		expect(paths(calls)).toEqual(["/", "/status"]);
		expect(result.unverified).toEqual([]);
		expect(result.evidence.map((e) => [e.signal, e.matched])).toEqual([
			["root-redirect-manage", true],
			["status-meta", true]
		]);
	});

	test("the Network 10.x status body (no server_version) still matches on meta.up", async () => {
		const { fetch } = stubFetch({ "/": () => redirect("/manage"), "/status": () => json({ meta: { up: true, uuid: "x" }, data: [] }) });
		expect((await identifyController({ baseUrl: BASE, fetch })).kind).toBe("standalone");
	});

	test("a redirect to an absolute same-origin /manage URL counts, one to another host does not", async () => {
		const same = stubFetch({ "/": () => redirect(`${BASE}/manage/`, 301), "/status": () => json(STATUS_BODY) });
		expect((await identifyController({ baseUrl: BASE, fetch: same.fetch })).evidence[0]).toMatchObject({
			signal: "root-redirect-manage",
			matched: true
		});
		const other = stubFetch({ "/": () => redirect("https://198.51.100.9/manage"), "/status": () => html("Not Found", 404) });
		const result = await identifyController({ baseUrl: BASE, fetch: other.fetch });
		expect(result.evidence[0]).toMatchObject({ signal: "root-redirect-manage", matched: false });
		expect(result.kind).toBe("not-unifi");
	});

	test("the starting page with the /manage/ base href is enough on its own: one request", async () => {
		const { fetch, calls } = stubFetch({ "/": () => html(STANDALONE_STARTING) });
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("standalone");
		expect(paths(calls)).toEqual(["/"]);
		expect(result.evidence).toEqual([{ signal: "root-manage-page", path: "/", status: 200, matched: true, verified: true }]);
		expect(result.unverified).toEqual([]);
	});

	test("the base href marker is found regardless of case or quoting", async () => {
		const { fetch } = stubFetch({ "/": () => html("<HTML><HEAD><BASE HREF='/manage/'></HEAD></HTML>") });
		expect((await identifyController({ baseUrl: BASE, fetch })).kind).toBe("standalone");
	});

	test("a /status answer alone identifies it when the root says nothing useful", async () => {
		const { fetch, calls } = stubFetch({ "/": () => html("Not Found", 404), "/status": () => json(STATUS_BODY) });
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("standalone");
		expect(paths(calls)).toEqual(["/", "/status"]);
	});

	test("a redirect to /manage that /status does not confirm stays unknown", async () => {
		const { fetch } = stubFetch({ "/": () => redirect("/manage"), "/status": () => html("Not Found", 404) });
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unknown");
		expect(result.evidence[0]).toMatchObject({ signal: "root-redirect-manage", matched: true });
	});

	test("a /status body without a meta.up is not the status shape", async () => {
		for (const body of [{ data: [] }, { meta: {} }, { meta: { rc: "ok" } }, [], "x"]) {
			const { fetch } = stubFetch({ "/": () => html("Not Found", 404), "/status": () => json(body) });
			expect((await identifyController({ baseUrl: BASE, fetch })).kind).toBe("not-unifi");
		}
	});

	test("a /status body that is not JSON is not the status shape", async () => {
		const { fetch } = stubFetch({ "/": () => html("Not Found", 404), "/status": () => html("{ not json") });
		expect((await identifyController({ baseUrl: BASE, fetch })).kind).toBe("not-unifi");
	});
});

describe("identifyController: not UniFi, or unknown", () => {
	test("a router page: 200 at the root, 404 on both proxy paths: not-unifi after four requests", async () => {
		const { fetch, calls } = stubFetch({ "/": () => html(ROUTER_PAGE) });
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("not-unifi");
		expect(paths(calls)).toEqual(["/", "/proxy/network/api", "/proxy/protect/api", "/api/system"]);
		expect(result.unverified).toEqual([]);
	});

	test("a router that redirects to its own login page: not-unifi after two requests", async () => {
		const { fetch, calls } = stubFetch({ "/": () => redirect("/login.html") });
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("not-unifi");
		expect(paths(calls)).toEqual(["/", "/status"]);
	});

	test("proxy paths that answer 401 or 403 are inconclusive: unknown, not not-unifi", async () => {
		const { fetch } = stubFetch({
			"/": () => html(UNIFI_OS_ROOT),
			"/proxy/network/api": () => html("Unauthorized", 401),
			"/proxy/protect/api": () => html("Forbidden", 403)
		});
		expect((await identifyController({ baseUrl: BASE, fetch })).kind).toBe("unknown");
	});

	test("a server error on a proxy path is inconclusive: unknown", async () => {
		const { fetch } = stubFetch({ "/": () => html(UNIFI_OS_ROOT), "/proxy/network/api": () => html("Bad Gateway", 502) });
		expect((await identifyController({ baseUrl: BASE, fetch })).kind).toBe("unknown");
	});

	test("a server error at the root and on /status is unknown", async () => {
		const { fetch } = stubFetch({ "/": () => html("down", 503), "/status": () => html("down", 503) });
		expect((await identifyController({ baseUrl: BASE, fetch })).kind).toBe("unknown");
	});

	test("an unreachable address is kind unknown, not a throw, after one request", async () => {
		const calls = [];
		const fetch = async (url) => {
			calls.push(String(url));
			throw new TypeError("fetch failed");
		};
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unknown");
		expect(calls).toHaveLength(1);
		expect(result.evidence).toEqual([{ signal: "root-ok", path: "/", status: null, matched: false, verified: true, error: "TypeError" }]);
	});

	test("a failure on a later request is unknown too, and the earlier evidence is kept", async () => {
		const fetch = async (url) => {
			if (new URL(String(url)).pathname === "/") return html(UNIFI_OS_ROOT);
			throw new TypeError("fetch failed");
		};
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unknown");
		expect(result.evidence[0]).toMatchObject({ signal: "root-ok", matched: true });
		expect(result.evidence[1]).toMatchObject({ signal: "proxy-network-api", status: null, matched: false, error: "TypeError" });
	});

	test("a fetch that returns something that is not a response is unknown", async () => {
		const result = await identifyController({ baseUrl: BASE, fetch: async () => undefined });
		expect(result.kind).toBe("unknown");
	});

	test("a body that fails mid-read is unknown", async () => {
		const stream = new ReadableStream({
			pull(controller) {
				controller.error(new Error("reset"));
			}
		});
		const result = await identifyController({ baseUrl: BASE, fetch: async () => new Response(stream, { status: 200 }) });
		expect(result.kind).toBe("unknown");
	});
});

describe("identifyController: nothing credentialed is ever sent", () => {
	/** Every header name an init carries, lower-cased, whatever shape the headers are in. */
	function headerNames(init) {
		const headers = init?.headers;
		if (!headers) return [];
		if (typeof headers.forEach === "function" && typeof headers.get === "function") {
			const names = [];
			headers.forEach((_, name) => names.push(name.toLowerCase()));
			return names;
		}
		return Object.keys(headers).map((name) => name.toLowerCase());
	}

	test.each([
		[
			"a UniFi OS console",
			{ "/": () => html(UNIFI_OS_ROOT), "/proxy/network/api": () => html("x", 404), "/proxy/protect/api": () => html("x", 404) }
		],
		["a standalone controller", { "/": () => redirect("/manage"), "/status": () => json(STATUS_BODY) }],
		["a router", { "/": () => html(ROUTER_PAGE) }]
	])("%s: every request is a bare GET with redirect manual, a timeout and no credential", async (_name, routes) => {
		const { fetch, calls } = stubFetch(routes);
		// A careless caller hands the same config object it gives createUnifi: none of it may be sent.
		await identifyController({
			baseUrl: BASE,
			fetch,
			credentials: { apiKey: "doc-api-key-0123", legacy: { username: "doc-user", password: "doc-password-0123" } }
		});
		expect(calls.length).toBeGreaterThan(0);
		for (const { url, init } of calls) {
			expect(new URL(url).origin).toBe(BASE);
			expect(new URL(url).username).toBe("");
			expect(new URL(url).search).toBe("");
			expect(init.method).toBe("GET");
			expect(init.redirect).toBe("manual");
			expect(init.credentials).toBe("omit");
			expect(init.body).toBeUndefined();
			expect(init.signal).toBeInstanceOf(AbortSignal);
			const names = headerNames(init);
			for (const forbidden of ["cookie", "authorization", "x-api-key", "x-csrf-token", "proxy-authorization"]) {
				expect(names).not.toContain(forbidden);
			}
			const serialized = JSON.stringify({ url, init: { ...init, signal: undefined } });
			for (const secret of ["doc-api-key-0123", "doc-user", "doc-password-0123"]) expect(serialized).not.toContain(secret);
		}
	});

	test("a non-default port stays in every request URL", async () => {
		const { fetch, calls } = stubFetch({ "/": () => html(ROUTER_PAGE) });
		await identifyController({ baseUrl: "https://192.0.2.1:8443", fetch });
		for (const { url } of calls) expect(new URL(url).origin).toBe("https://192.0.2.1:8443");
	});

	test("a bare host gets https, as createUnifi does", async () => {
		const { fetch, calls } = stubFetch({ "/": () => html(ROUTER_PAGE) });
		await identifyController({ baseUrl: "192.0.2.1", fetch });
		expect(calls[0].url).toBe("https://192.0.2.1/");
	});

	test("the timeout aborts a hanging request: unknown, and the signal given to fetch fires", async () => {
		let seen = null;
		const fetch = (url, init) =>
			new Promise((_resolve, reject) => {
				seen = init.signal;
				init.signal.addEventListener("abort", () => reject(init.signal.reason));
			});
		const result = await identifyController({ baseUrl: BASE, fetch, timeoutMs: 20 });
		expect(result.kind).toBe("unknown");
		expect(seen.aborted).toBe(true);
		expect(result.evidence[0].error).toBe("TimeoutError");
	});

	test("the default timeout is the same 10 s createUnifi uses", async () => {
		const spy = vi.spyOn(AbortSignal, "timeout");
		try {
			const { fetch } = stubFetch({ "/": () => html(ROUTER_PAGE) });
			await identifyController({ baseUrl: BASE, fetch });
			await identifyController({ baseUrl: BASE, fetch, timeoutMs: 1234 });
			expect(spy.mock.calls.map((c) => c[0])).toContain(10000);
			expect(spy.mock.calls.map((c) => c[0])).toContain(1234);
		} finally {
			spy.mockRestore();
		}
	});
});

describe("identifyController: response bodies are bounded", () => {
	/** A body stream that yields `chunks` chunks of `size` bytes, counting how many were pulled. */
	function endlessBody(size, prefix = "", chunks = 1000) {
		const state = { pulled: 0, cancelled: false };
		const encoder = new TextEncoder();
		const stream = new ReadableStream({
			pull(controller) {
				if (state.pulled >= chunks) return controller.close();
				const text = state.pulled === 0 ? prefix + " ".repeat(size - prefix.length) : " ".repeat(size);
				state.pulled += 1;
				controller.enqueue(encoder.encode(text));
			},
			cancel() {
				state.cancelled = true;
			}
		});
		return { stream, state };
	}

	test("a marker beyond the size limit is not read, and the stream is cancelled", async () => {
		// 1000 chunks of 16 KiB = 16 MiB, with the marker at the very end of chunk 100 (>> 64 KiB in).
		const state = { pulled: 0, cancelled: false };
		const encoder = new TextEncoder();
		const stream = new ReadableStream({
			pull(controller) {
				state.pulled += 1;
				const text = state.pulled === 100 ? '<base href="/manage/">'.padEnd(16384, " ") : " ".repeat(16384);
				controller.enqueue(encoder.encode(text));
			},
			cancel() {
				state.cancelled = true;
			}
		});
		const { fetch } = stubFetch({});
		const answering = async (url) =>
			new URL(String(url)).pathname === "/" ? new Response(stream, { status: 200, headers: { "Content-Type": "text/html" } }) : fetch(url);
		const result = await identifyController({ baseUrl: BASE, fetch: answering });
		expect(result.kind).not.toBe("standalone");
		expect(state.cancelled).toBe(true);
		expect(state.pulled).toBeLessThanOrEqual(8);
	});

	test("a marker inside the limit is still found", async () => {
		const { stream } = endlessBody(1024, '<base href="/manage/">', 1);
		const result = await identifyController({ baseUrl: BASE, fetch: async () => new Response(stream, { status: 200 }) });
		expect(result.kind).toBe("standalone");
	});

	test("the proxy text is bounded too", async () => {
		const state = { pulled: 0 };
		const encoder = new TextEncoder();
		const stream = new ReadableStream({
			pull(controller) {
				state.pulled += 1;
				controller.enqueue(encoder.encode(state.pulled === 50 ? "Cannot GET /api" : " ".repeat(16384)));
			}
		});
		const { fetch } = stubFetch({ "/": () => html(UNIFI_OS_ROOT), "/proxy/protect/api": () => html("Not Found", 404) });
		const answering = async (url, init) =>
			new URL(String(url)).pathname === "/proxy/network/api" ? new Response(stream, { status: 404 }) : fetch(url, init);
		const result = await identifyController({ baseUrl: BASE, fetch: answering });
		expect(result.kind).toBe("not-unifi");
		expect(state.pulled).toBeLessThanOrEqual(8);
	});
});

describe("identifyController: typed errors for bad input", () => {
	/** Asserts a rejection is a typed library error with the given class name and code, and that nothing was sent. */
	async function expectTyped(options, name, code) {
		const err = await identifyController(options).then(
			() => null,
			(e) => e
		);
		expect(err, "expected a rejection").not.toBeNull();
		expect(err.name).toBe(name);
		expect(err.code).toBe(code);
		expect(isUnifiError(err, code)).toBe(true);
	}

	test("a missing baseUrl, a missing fetch, a path, a query, userinfo and plain http are ConfigErrors; nothing is sent", async () => {
		const fetch = vi.fn(async () => html("x"));
		await expectTyped({ fetch }, "ConfigError", "CONFIG_BASE_URL_REQUIRED");
		await expectTyped({ baseUrl: BASE }, "ConfigError", "CONFIG_FETCH_REQUIRED");
		await expectTyped({ baseUrl: BASE, fetch: "nope" }, "ConfigError", "CONFIG_FETCH_REQUIRED");
		await expectTyped({ baseUrl: `${BASE}/some/path`, fetch }, "ConfigError", "CONFIG_BASE_URL_PATH");
		await expectTyped({ baseUrl: `${BASE}?a=1`, fetch }, "ConfigError", "CONFIG_BASE_URL_QUERY");
		await expectTyped({ baseUrl: "https://user:pw@192.0.2.1", fetch }, "ConfigError", "CONFIG_BASE_URL_USERINFO");
		await expectTyped({ baseUrl: "http://192.0.2.1", fetch }, "ConfigError", "CONFIG_BASE_URL_SCHEME");
		await expectTyped(undefined, "ConfigError", "CONFIG_BASE_URL_REQUIRED");
		expect(fetch).not.toHaveBeenCalled();
	});
});

describe("identifyController: the result", () => {
	test("is plain data with the documented keys, JSON-serializable", async () => {
		const { fetch } = stubFetch({ "/": () => redirect("/manage"), "/status": () => json(STATUS_BODY) });
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(Object.keys(result).sort()).toEqual(["evidence", "kind", "unverified"]);
		expect(JSON.parse(JSON.stringify(result))).toEqual(result);
		for (const entry of result.evidence) {
			expect(Object.keys(entry).sort()).toEqual(["matched", "path", "signal", "status", "verified"]);
		}
	});

	test("never carries a response body or a header value", async () => {
		const { fetch } = stubFetch({ "/": () => html(`${ROUTER_PAGE}<!-- doc-body-marker-9137 -->`) });
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(JSON.stringify(result)).not.toContain("doc-body-marker-9137");
	});
});

describe("identifyController: the body read is tied to the timeout", () => {
	/** Wall-clock check: the call must come back well before the test's own limit. */
	async function timed(promise) {
		const start = Date.now();
		const result = await promise;
		return { result, elapsed: Date.now() - start };
	}

	test("a body that sends headers and then stalls, from a fetch that ignores the signal, ends in unknown", { timeout: 5000 }, async () => {
		const fetch = async () => new Response(new ReadableStream({ pull: () => new Promise(() => {}) }), { status: 200 });
		const { result, elapsed } = await timed(identifyController({ baseUrl: BASE, fetch, timeoutMs: 50 }));
		expect(result.kind).toBe("unknown");
		expect(result.evidence[0]).toMatchObject({ signal: "root-ok", status: 200, matched: false, error: "TimeoutError" });
		expect(elapsed).toBeLessThan(3000);
	});

	test(
		"a body that trickles one byte at a time under the size limit, from a fetch that ignores the signal, ends in unknown",
		{ timeout: 5000 },
		async () => {
			const fetch = async () =>
				new Response(
					new ReadableStream({
						async pull(controller) {
							await new Promise((resolve) => setTimeout(resolve, 10));
							controller.enqueue(new Uint8Array([32]));
						}
					}),
					{ status: 200 }
				);
			const { result, elapsed } = await timed(identifyController({ baseUrl: BASE, fetch, timeoutMs: 100 }));
			expect(result.kind).toBe("unknown");
			expect(result.evidence[0].error).toBe("TimeoutError");
			expect(elapsed).toBeLessThan(3000);
		}
	);

	test("the stalled stream is cancelled when the timeout fires", { timeout: 5000 }, async () => {
		const state = { cancelled: false };
		const fetch = async () =>
			new Response(
				new ReadableStream({
					pull: () => new Promise(() => {}),
					cancel() {
						state.cancelled = true;
					}
				}),
				{ status: 200 }
			);
		await identifyController({ baseUrl: BASE, fetch, timeoutMs: 50 });
		expect(state.cancelled).toBe(true);
	});

	test("a stalled body on a later request is unknown too, and the earlier evidence is kept", { timeout: 5000 }, async () => {
		const fetch = async (url) =>
			new URL(String(url)).pathname === "/"
				? html(UNIFI_OS_ROOT)
				: new Response(new ReadableStream({ pull: () => new Promise(() => {}) }), { status: 404 });
		const result = await identifyController({ baseUrl: BASE, fetch, timeoutMs: 50 });
		expect(result.kind).toBe("unknown");
		expect(result.evidence[0]).toMatchObject({ signal: "root-ok", matched: true });
		expect(result.evidence[1]).toMatchObject({ signal: "proxy-network-api", status: 404, matched: false, error: "TimeoutError" });
	});
});

describe("identifyController: the proxy text must be the console's own 404", () => {
	const proxyRoutes = (network) => ({ "/": () => html(UNIFI_OS_ROOT), "/proxy/network/api": network });

	test("a 200 page that contains the text is not a match", async () => {
		const { fetch } = stubFetch(
			proxyRoutes(() => html(`<html><body>An Express app answers ${CANNOT_GET} for unknown routes</body></html>`))
		);
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("not-unifi");
		expect(result.evidence.find((e) => e.signal === "proxy-network-api")).toMatchObject({ status: 200, matched: false });
	});

	test("a 200 whose whole body is the text is not a match either (the status must be 404)", async () => {
		const { fetch } = stubFetch(proxyRoutes(() => html(CANNOT_GET, 200)));
		expect((await identifyController({ baseUrl: BASE, fetch })).kind).toBe("not-unifi");
	});

	test("a 404 page that only mentions the text in prose is not a match", async () => {
		const { fetch } = stubFetch(
			proxyRoutes(() => html(`<html><body><h1>Help</h1><p>Servers say ${CANNOT_GET} when ...</p></body></html>`, 404))
		);
		expect((await identifyController({ baseUrl: BASE, fetch })).kind).toBe("not-unifi");
	});

	test("a 404 whose trimmed body is exactly the text matches", async () => {
		const { fetch } = stubFetch(proxyRoutes(() => html(`\n  ${CANNOT_GET}\r\n`, 404)));
		expect((await identifyController({ baseUrl: BASE, fetch })).kind).toBe("unifi-os");
	});

	test("a 404 Express error page with the text in a pre element matches", async () => {
		const page = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Error</title></head><body><pre>${CANNOT_GET}</pre></body></html>`;
		const { fetch } = stubFetch(proxyRoutes(() => html(page, 404)));
		expect((await identifyController({ baseUrl: BASE, fetch })).kind).toBe("unifi-os");
	});

	test("the text for a different path (Cannot GET /api/x) is not a match", async () => {
		const { fetch } = stubFetch(proxyRoutes(() => html("Cannot GET /api/x", 404)));
		expect((await identifyController({ baseUrl: BASE, fetch })).kind).toBe("not-unifi");
	});
});

describe("identifyController: a fetch that follows the redirect anyway is not trusted", () => {
	test("a response flagged redirected, with the standalone marker, is unknown and nothing else is requested", async () => {
		const calls = [];
		const fetch = async (url) => {
			calls.push(String(url));
			const response = html(STANDALONE_STARTING);
			Object.defineProperty(response, "redirected", { value: true });
			Object.defineProperty(response, "url", { value: "https://198.51.100.9/manage/" });
			return response;
		};
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unknown");
		expect(result.evidence).toEqual([{ signal: "root-ok", path: "/", status: null, matched: false, verified: true, error: "Redirected" }]);
		expect(calls).toHaveLength(1);
	});

	test("an opaque redirect response is unknown", async () => {
		const fetch = async () => ({ status: 0, type: "opaqueredirect", redirected: false, headers: new Headers(), body: null });
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unknown");
		expect(result.evidence[0]).toMatchObject({ error: "Redirected" });
	});

	test("a followed redirect on a later request is unknown too", async () => {
		const fetch = async (url) => {
			if (new URL(String(url)).pathname === "/") return html(UNIFI_OS_ROOT);
			const response = html(CANNOT_GET, 404);
			Object.defineProperty(response, "redirected", { value: true });
			return response;
		};
		const result = await identifyController({ baseUrl: BASE, fetch });
		expect(result.kind).toBe("unknown");
		expect(result.evidence[1]).toMatchObject({ signal: "proxy-network-api", matched: false, error: "Redirected" });
	});
});

describe("identifyController: failure names come from a fixed shape", () => {
	const failing = (name) => async () => {
		const error = new Error("detail");
		error.name = name;
		throw error;
	};

	test("a plain letters-only name of up to 64 characters is kept", async () => {
		for (const name of ["TypeError", "TimeoutError", "a", "A".repeat(64)]) {
			expect((await identifyController({ baseUrl: BASE, fetch: failing(name) })).evidence[0].error).toBe(name);
		}
	});

	test("anything else becomes 'Error'", async () => {
		for (const name of ["Response body: TOKEN=abc", "with space", "<script>", "Type_Error", "Err0r", "", "A".repeat(65), "line\nbreak"]) {
			expect((await identifyController({ baseUrl: BASE, fetch: failing(name) })).evidence[0].error).toBe("Error");
		}
	});

	test("a name that is not a string becomes 'Error'", async () => {
		const fetch = async () => {
			throw { name: 42 };
		};
		expect((await identifyController({ baseUrl: BASE, fetch })).evidence[0].error).toBe("Error");
		const nothing = async () => {
			throw null;
		};
		expect((await identifyController({ baseUrl: BASE, fetch: nothing })).evidence[0].error).toBe("Error");
	});

	test("a body-read failure name is filtered the same way", async () => {
		const stream = new ReadableStream({
			pull(controller) {
				const error = new Error("reset");
				error.name = "bad name!";
				controller.error(error);
			}
		});
		const result = await identifyController({ baseUrl: BASE, fetch: async () => new Response(stream, { status: 200 }) });
		expect(result.evidence[0].error).toBe("Error");
	});
});

describe("identifyController: nothing waits on the fetch or on a cleanup that may never finish", () => {
	const never = () => new Promise(() => {});
	/** A body stream that serves `size`-byte chunks forever, whose cancel never settles. */
	const stuckCancel = (cancelled) =>
		new ReadableStream({
			pull(controller) {
				controller.enqueue(new Uint8Array(16384).fill(32));
			},
			cancel() {
				cancelled.called = true;
				return never();
			}
		});

	test("a fetch that never answers and ignores the signal ends in unknown at the timeout", { timeout: 5000 }, async () => {
		const start = Date.now();
		const result = await identifyController({ baseUrl: BASE, fetch: () => never(), timeoutMs: 50 });
		expect(result.kind).toBe("unknown");
		expect(result.evidence).toEqual([
			{ signal: "root-ok", path: "/", status: null, matched: false, verified: true, error: "TimeoutError" }
		]);
		expect(Date.now() - start).toBeLessThan(3000);
	});

	test("a fetch that never answers on a later request is unknown too, with the earlier evidence kept", { timeout: 5000 }, async () => {
		const fetch = (url) => (new URL(String(url)).pathname === "/" ? Promise.resolve(html(UNIFI_OS_ROOT)) : never());
		const result = await identifyController({ baseUrl: BASE, fetch, timeoutMs: 50 });
		expect(result.kind).toBe("unknown");
		expect(result.evidence[0]).toMatchObject({ signal: "root-ok", matched: true });
		expect(result.evidence[1]).toMatchObject({ signal: "proxy-network-api", status: null, error: "TimeoutError" });
	});

	test("a response that arrives after the timeout is released", { timeout: 5000 }, async () => {
		const state = { cancelled: false };
		const late = new Response(
			new ReadableStream({
				pull: () => never(),
				cancel() {
					state.cancelled = true;
				}
			}),
			{ status: 200 }
		);
		const fetch = () => new Promise((resolve) => setTimeout(() => resolve(late), 150));
		const result = await identifyController({ baseUrl: BASE, fetch, timeoutMs: 50 });
		expect(result.kind).toBe("unknown");
		await new Promise((resolve) => setTimeout(resolve, 250));
		expect(state.cancelled).toBe(true);
	});

	test("a body that ends at the size limit, whose cancel never resolves, does not hold the probe", { timeout: 5000 }, async () => {
		const state = { called: false };
		const fetch = async (url) =>
			new URL(String(url)).pathname === "/" ? new Response(stuckCancel(state), { status: 200 }) : html("Not Found", 404);
		const result = await identifyController({ baseUrl: BASE, fetch, timeoutMs: 30000 });
		expect(result.kind).toBe("not-unifi");
		expect(state.called).toBe(true);
	});

	test("a 302 root whose body cancel never resolves does not hold the probe", { timeout: 5000 }, async () => {
		const fetch = async (url) =>
			new URL(String(url)).pathname === "/"
				? new Response(new ReadableStream({ pull: () => never(), cancel: () => never() }), {
						status: 302,
						headers: { Location: "/manage" }
					})
				: json(STATUS_BODY);
		const result = await identifyController({ baseUrl: BASE, fetch, timeoutMs: 30000 });
		expect(result.kind).toBe("standalone");
	});

	test("a 500 root whose body cancel never resolves does not hold the probe", { timeout: 5000 }, async () => {
		const fetch = async (url) =>
			new URL(String(url)).pathname === "/"
				? new Response(new ReadableStream({ pull: () => never(), cancel: () => never() }), { status: 500 })
				: json(STATUS_BODY);
		const result = await identifyController({ baseUrl: BASE, fetch, timeoutMs: 30000 });
		expect(result.kind).toBe("standalone");
	});

	/** A fetch-like whose body is a hand-written reader: one chunk of `text`, then done. */
	function fakeReaderResponse(text, cancel) {
		let sent = false;
		return {
			status: 200,
			headers: new Headers(),
			body: {
				getReader: () => ({
					read: async () => (sent ? { done: true } : ((sent = true), { done: false, value: new TextEncoder().encode(text) })),
					cancel
				})
			}
		};
	}

	test("a reader whose cancel throws does not discard a finished read", async () => {
		const fetch = async () =>
			fakeReaderResponse('<base href="/manage/">', () => {
				throw new Error("cleanup failed");
			});
		expect((await identifyController({ baseUrl: BASE, fetch })).kind).toBe("standalone");
	});

	test("a reader whose cancel returns a non-promise does not discard a finished read", async () => {
		const fetch = async () => fakeReaderResponse('<base href="/manage/">', () => undefined);
		expect((await identifyController({ baseUrl: BASE, fetch })).kind).toBe("standalone");
	});

	test("a reader whose cancel rejects does not discard a finished read, and nothing is left unhandled", async () => {
		const unhandled = vi.fn();
		process.on("unhandledRejection", unhandled);
		try {
			const fetch = async () => fakeReaderResponse('<base href="/manage/">', () => Promise.reject(new Error("cleanup failed")));
			expect((await identifyController({ baseUrl: BASE, fetch })).kind).toBe("standalone");
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(unhandled).not.toHaveBeenCalled();
		} finally {
			process.off("unhandledRejection", unhandled);
		}
	});

	test("the body of a followed-redirect response is released", async () => {
		const state = { cancelled: false };
		const response = new Response(
			new ReadableStream({
				pull: () => never(),
				cancel() {
					state.cancelled = true;
				}
			}),
			{ status: 200 }
		);
		Object.defineProperty(response, "redirected", { value: true });
		const result = await identifyController({ baseUrl: BASE, fetch: async () => response });
		expect(result.evidence[0].error).toBe("Redirected");
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(state.cancelled).toBe(true);
	});

	test("the body of a response with a non-numeric status is released", async () => {
		const cancel = vi.fn(async () => {});
		const result = await identifyController({ baseUrl: BASE, fetch: async () => ({ status: "200", body: { cancel } }) });
		expect(result.evidence[0].error).toBe("InvalidResponse");
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(cancel).toHaveBeenCalledTimes(1);
	});
});
