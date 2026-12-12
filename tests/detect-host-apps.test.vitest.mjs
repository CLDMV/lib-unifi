/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/detect-host-apps.test.vitest.mjs
 *	@Date: 2026-12-12T14:10:24-08:00 (1797113424)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T14:37:42-08:00 (1797115062)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The probe's `detect.host` decides `udm`/`nvr` from the shared UniFi OS app rules (lib-unifi#62): it asks
 * `/proxy/network/api`, the control (`/proxy/no-such-app/api`), then `/proxy/protect/api`, one after the other, and stops as soon as the
 * kind is clear. Every fixture is hand-written from the shapes lib-unifi#59 records, with documentation addresses and made-up names; no
 * page text beyond the start-page marks.
 */

import { describe, expect, test } from "vitest";
import { createLegacyAuth } from "../src/lib/auth-client.mjs";
import { CONTROL_PATH } from "../src/lib/drivers/unifi-os/console.mjs";
import { TlsPinError } from "../src/lib/errors.mjs";
import { ROWS } from "../src/lib/rows/table.mjs";
import { mockFetch, uniFiOsLoginResponse, CONTROLLER } from "./helpers/routes.mjs";

/** A hand-written UniFi OS start page. */
const START_PAGE = "<!doctype html><html><head><title>UniFi OS</title></head><body></body></html>";
/** A page that is not a console's. */
const OTHER_PAGE = "<html><body><h1>Home gateway</h1></body></html>";
/** The 401 body an application the console answers `found` comes with. */
const APP_ERROR = { error: { code: "unauthorized", message: "no session" } };

/**
 * A route entry: `{ path, status, body, headers }`. String bodies are served as text/plain by the shared helper, so every answer that the
 * start-page rule judges carries its content type explicitly.
 */
const route = (path, { status = 200, body = "", headers = {} } = {}) => ({ path, status, body, headers });
const startPage = (path) => route(path, { body: START_PAGE, headers: { "Content-Type": "text/html" } });
const app401 = (path) => route(path, { status: 401, body: APP_ERROR });
const old404 = (path) => route(path, { status: 404, body: "Cannot GET /api" });

/**
 * A legacy auth closure over `routes`, with every request recorded (the mock's `calls`) and every init recorded (`inits`), so a test can
 * assert what each of the three requests carried.
 * @param {object[]} routes
 */
function closure(routes) {
	const inner = mockFetch(routes);
	const inits = [];
	const fetch = async (url, init = {}) => {
		inits.push({ url: String(url), init });
		return inner(url, init);
	};
	const auth = createLegacyAuth({
		fetch,
		credentials: { username: "digby", password: "doc-password" },
		baseUrl: CONTROLLER,
		site: "default",
		timeoutMs: 5000,
		loginTimeoutMs: 5000,
		userAgent: "@cldmv/lib-unifi"
	});
	return { auth, calls: inner.calls, inits };
}

const paths = (calls) => calls.map((call) => call.pathname);

describe("detect.host: the kind from the shared app rules", () => {
	test("Network found (401 with the JSON error, control on the start page): udm, and Protect is not asked", async () => {
		const { auth, calls } = closure([app401("/proxy/network/api"), startPage("/proxy/no-such-app/api")]);
		expect(await auth.call("detect.host")).toBe("udm");
		expect(paths(calls)).toEqual(["/proxy/network/api", "/proxy/no-such-app/api"]);
	});

	test("the recorder pattern: Network answers the start page, Protect 401 with the JSON error: nvr after three requests", async () => {
		const { auth, calls } = closure([startPage("/proxy/network/api"), startPage("/proxy/no-such-app/api"), app401("/proxy/protect/api")]);
		expect(await auth.call("detect.host")).toBe("nvr");
		expect(paths(calls)).toEqual(["/proxy/network/api", "/proxy/no-such-app/api", "/proxy/protect/api"]);
	});

	test("both applications found: Network is found first, so udm (Protect never asked)", async () => {
		const { auth, calls } = closure([app401("/proxy/network/api"), startPage("/proxy/no-such-app/api"), app401("/proxy/protect/api")]);
		expect(await auth.call("detect.host")).toBe("udm");
		expect(paths(calls)).toEqual(["/proxy/network/api", "/proxy/no-such-app/api"]);
	});

	test("the old Cannot GET /api 404 on Network: udm after one request, no control", async () => {
		const { auth, calls } = closure([old404("/proxy/network/api")]);
		expect(await auth.call("detect.host")).toBe("udm");
		expect(paths(calls)).toEqual(["/proxy/network/api"]);
	});

	test.each([
		["a JSON body", JSON.stringify({ message: "Cannot GET /api" })],
		["a JSON error envelope", JSON.stringify({ error: { code: 404, message: "Cannot GET /api" } })],
		["a plain HTML page", "<html><body>Cannot GET /api</body></html>"],
		["a trailing slash", "Cannot GET /api/"]
	])("the old Cannot GET /api 404 in %s on Network: udm, after one request", async (_name, body) => {
		const { auth, calls } = closure([route("/proxy/network/api", { status: 404, body })]);
		expect(await auth.call("detect.host")).toBe("udm");
		expect(paths(calls)).toEqual(["/proxy/network/api"]);
	});

	test("the old Cannot GET /api 404 in a JSON body on Protect: nvr", async () => {
		const { auth, calls } = closure([
			route("/proxy/network/api", { status: 404, body: "Not Found" }),
			route("/proxy/protect/api", { status: 404, body: JSON.stringify({ message: "Cannot GET /api" }) })
		]);
		expect(await auth.call("detect.host")).toBe("nvr");
		expect(paths(calls)).toEqual(["/proxy/network/api", "/proxy/no-such-app/api", "/proxy/protect/api"]);
	});

	test.each([
		["a plain HTML page", "<html><body>Cannot GET /api</body></html>"],
		["a trailing slash", "Cannot GET /api/"]
	])("the old Cannot GET /api 404 in %s on Protect: nvr", async (_name, body) => {
		const { auth, calls } = closure([
			route("/proxy/network/api", { status: 404, body: "Not Found" }),
			startPage("/proxy/no-such-app/api"),
			route("/proxy/protect/api", { status: 404, body })
		]);
		expect(await auth.call("detect.host")).toBe("nvr");
		expect(paths(calls)).toEqual(["/proxy/network/api", "/proxy/no-such-app/api", "/proxy/protect/api"]);
	});

	test("the old 404 on Protect only: nvr", async () => {
		const { auth, calls } = closure([route("/proxy/network/api", { status: 404, body: "Not Found" }), old404("/proxy/protect/api")]);
		expect(await auth.call("detect.host")).toBe("nvr");
		expect(paths(calls)).toEqual(["/proxy/network/api", "/proxy/no-such-app/api", "/proxy/protect/api"]);
	});

	test("the old text inside a 401 on Network is not the old 404: unknown", async () => {
		const { auth, calls } = closure([
			route("/proxy/network/api", { status: 401, body: "Cannot GET /api" }),
			startPage("/proxy/no-such-app/api")
		]);
		expect(await auth.call("detect.host")).toBe("unknown");
		expect(paths(calls)).toEqual(["/proxy/network/api", "/proxy/no-such-app/api", "/proxy/protect/api"]);
	});

	test("a plain 200 on Network is no longer a match: unknown", async () => {
		const { auth } = closure([route("/proxy/network/api", { body: OTHER_PAGE, headers: { "Content-Type": "text/html" } })]);
		expect(await auth.call("detect.host")).toBe("unknown");
	});

	test("a console that answers every path with the start page: nothing is found, unknown", async () => {
		const { auth, calls } = closure([
			startPage("/proxy/network/api"),
			startPage("/proxy/no-such-app/api"),
			startPage("/proxy/protect/api")
		]);
		expect(await auth.call("detect.host")).toBe("unknown");
		expect(paths(calls)).toEqual(["/proxy/network/api", "/proxy/no-such-app/api", "/proxy/protect/api"]);
	});

	test("a control that answers 200 without the mark is not the start page: the applications are not judged, unknown", async () => {
		const { auth, calls } = closure([
			app401("/proxy/network/api"),
			route("/proxy/no-such-app/api", { body: OTHER_PAGE, headers: { "Content-Type": "text/html" } }),
			app401("/proxy/protect/api")
		]);
		expect(await auth.call("detect.host")).toBe("unknown");
		expect(paths(calls)).toEqual(["/proxy/network/api", "/proxy/no-such-app/api", "/proxy/protect/api"]);
	});

	test("the control's start page sent as text/plain is not the start page: Network is not judged, unknown", async () => {
		const { auth, calls } = closure([
			app401("/proxy/network/api"),
			route("/proxy/no-such-app/api", { body: START_PAGE, headers: { "Content-Type": "text/plain" } }),
			app401("/proxy/protect/api")
		]);
		expect(await auth.call("detect.host")).toBe("unknown");
		expect(paths(calls)).toEqual(["/proxy/network/api", "/proxy/no-such-app/api", "/proxy/protect/api"]);
	});

	test("a control that is not the start page: the applications are not judged, unknown", async () => {
		const { auth, calls } = closure([
			app401("/proxy/network/api"),
			route("/proxy/no-such-app/api", { status: 404, body: "Not Found" }),
			app401("/proxy/protect/api")
		]);
		expect(await auth.call("detect.host")).toBe("unknown");
		expect(paths(calls)).toEqual(["/proxy/network/api", "/proxy/no-such-app/api", "/proxy/protect/api"]);
	});

	test("Network answers 200 without the mark, Protect is found: Network is not not-found, unknown", async () => {
		const { auth, calls } = closure([
			route("/proxy/network/api", { body: OTHER_PAGE, headers: { "Content-Type": "text/html" } }),
			startPage("/proxy/no-such-app/api"),
			app401("/proxy/protect/api")
		]);
		expect(await auth.call("detect.host")).toBe("unknown");
		expect(paths(calls)).toEqual(["/proxy/network/api", "/proxy/no-such-app/api", "/proxy/protect/api"]);
	});

	test.each([
		["a 429 on Network", route("/proxy/network/api", { status: 429, body: "slow down" })],
		["a 5xx on Network", route("/proxy/network/api", { status: 503, body: "updating" })]
	])("%s, with Protect found: Network is not not-found, so unknown", async (_name, networkRoute) => {
		const { auth, calls } = closure([networkRoute, startPage("/proxy/no-such-app/api"), app401("/proxy/protect/api")]);
		expect(await auth.call("detect.host")).toBe("unknown");
		expect(paths(calls)).toEqual(["/proxy/network/api", "/proxy/no-such-app/api", "/proxy/protect/api"]);
	});

	test("a 403 on Network: unknown", async () => {
		const { auth, calls } = closure([
			route("/proxy/network/api", { status: 403, body: "Forbidden" }),
			startPage("/proxy/no-such-app/api"),
			app401("/proxy/protect/api")
		]);
		expect(await auth.call("detect.host")).toBe("unknown");
		expect(paths(calls)).toEqual(["/proxy/network/api", "/proxy/no-such-app/api", "/proxy/protect/api"]);
	});

	test("a catch-all that answers the same page everywhere: nothing matches, unknown", async () => {
		const page = route("/x", { body: OTHER_PAGE, headers: { "Content-Type": "text/html" } });
		const { auth, calls } = closure([
			{ ...page, path: "/proxy/network/api" },
			{ ...page, path: "/proxy/no-such-app/api" },
			{ ...page, path: "/proxy/protect/api" }
		]);
		expect(await auth.call("detect.host")).toBe("unknown");
		expect(paths(calls)).toEqual(["/proxy/network/api", "/proxy/no-such-app/api", "/proxy/protect/api"]);
	});

	test("a 401 without the JSON error body is login-required, not found: unknown", async () => {
		const { auth, calls } = closure([
			route("/proxy/network/api", { status: 401, body: "Unauthorized" }),
			startPage("/proxy/no-such-app/api"),
			app401("/proxy/protect/api")
		]);
		expect(await auth.call("detect.host")).toBe("unknown");
		expect(paths(calls)).toEqual(["/proxy/network/api", "/proxy/no-such-app/api", "/proxy/protect/api"]);
	});

	test("a redirect to a login page is login-required, not found: unknown", async () => {
		const { auth } = closure([
			route("/proxy/network/api", { status: 302, headers: { Location: "https://192.0.2.1/auth/login" } }),
			startPage("/proxy/no-such-app/api"),
			app401("/proxy/protect/api")
		]);
		expect(await auth.call("detect.host")).toBe("unknown");
	});

	test("a redirect whose path is not a login page, and a login-named query on another path, are not login redirects: unknown", async () => {
		for (const location of ["https://192.0.2.1/manage", "https://login.example.com/", "https://192.0.2.1/x?next=login"]) {
			const { auth } = closure([
				route("/proxy/network/api", { status: 302, headers: { Location: location } }),
				startPage("/proxy/no-such-app/api"),
				app401("/proxy/protect/api")
			]);
			expect(await auth.call("detect.host"), location).toBe("unknown");
		}
	});

	test("a Network request that fails (the fetch rejects): unknown", async () => {
		const inner = mockFetch([startPage("/proxy/no-such-app/api")]);
		const fetch = async (url, init) => {
			if (new URL(String(url)).pathname === "/proxy/network/api") throw new TypeError("fetch failed");
			return inner(url, init);
		};
		const auth = createLegacyAuth({
			fetch,
			credentials: { username: "digby", password: "doc-password" },
			baseUrl: CONTROLLER,
			site: "default",
			timeoutMs: 5000,
			loginTimeoutMs: 5000,
			userAgent: "@cldmv/lib-unifi"
		});
		expect(await auth.call("detect.host")).toBe("unknown");
	});

	test("the control never answers (the signal fires on a fetch that honours it): unknown", { timeout: 5000 }, async () => {
		const inner = mockFetch([app401("/proxy/network/api"), app401("/proxy/protect/api")]);
		const seen = [];
		const fetch = async (url, init) => {
			const pathname = new URL(String(url)).pathname;
			seen.push(pathname);
			if (pathname === "/proxy/no-such-app/api") {
				return new Promise((_resolve, reject) => {
					init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
				});
			}
			return inner(url, init);
		};
		const auth = createLegacyAuth({
			fetch,
			credentials: { username: "digby", password: "doc-password" },
			baseUrl: CONTROLLER,
			site: "default",
			timeoutMs: 50,
			loginTimeoutMs: 5000,
			userAgent: "@cldmv/lib-unifi"
		});
		expect(await auth.call("detect.host")).toBe("unknown");
		expect(seen).toEqual(["/proxy/network/api", "/proxy/no-such-app/api", "/proxy/protect/api"]);
	});

	test("an answer whose headers.get returns an array does not throw: unknown", async () => {
		const inner = mockFetch([startPage("/proxy/network/api"), startPage("/proxy/no-such-app/api"), startPage("/proxy/protect/api")]);
		const fetch = async (url, init) => {
			const response = await inner(url, init);
			const realGet = response.headers.get.bind(response.headers);
			response.headers.get = (name) => (String(name).toLowerCase() === "content-type" ? ["text/html"] : realGet(name));
			return response;
		};
		const auth = createLegacyAuth({
			fetch,
			credentials: { username: "digby", password: "doc-password" },
			baseUrl: CONTROLLER,
			site: "default",
			timeoutMs: 5000,
			loginTimeoutMs: 5000,
			userAgent: "@cldmv/lib-unifi"
		});
		expect(await auth.call("detect.host")).toBe("unknown");
	});

	test.each([
		["the control", "/proxy/no-such-app/api"],
		["Protect", "/proxy/protect/api"]
	])("a pin mismatch on %s rejects the detection, it is not an answer", async (_name, path) => {
		// Network must not be found, or the detection stops before the request that is pinned.
		const inner = mockFetch([route("/proxy/network/api", { status: 404, body: "Not Found" }), startPage("/proxy/no-such-app/api")]);
		const fetch = async (url, init) => {
			if (new URL(String(url)).pathname === path) throw new TlsPinError("TLS_PIN_MISMATCH", "the key matched none of the pins");
			return inner(url, init);
		};
		const auth = createLegacyAuth({
			fetch,
			credentials: { username: "digby", password: "doc-password" },
			baseUrl: CONTROLLER,
			site: "default",
			timeoutMs: 5000,
			loginTimeoutMs: 5000,
			userAgent: "@cldmv/lib-unifi"
		});
		await expect(auth.call("detect.host")).rejects.toMatchObject({ code: "TLS_PIN_MISMATCH" });
	});
});

describe("detect.host: an answer from a fetch that followed a redirect is discarded", () => {
	/** A fetch that answers `path` with a response the fetch itself followed to the start page. */
	const follower = (path) => {
		const inner = mockFetch([startPage("/proxy/no-such-app/api"), app401("/proxy/protect/api"), app401("/proxy/network/api")]);
		const followed = html(START_PAGE);
		Object.defineProperty(followed, "redirected", { value: true });
		return async (url, init) => (new URL(String(url)).pathname === path ? followed : inner(url, init));
	};
	const html = (body, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/html" } });

	test("Network's answer was followed to the start page: Network never answered, unknown", async () => {
		const auth = createLegacyAuth({
			fetch: follower("/proxy/network/api"),
			credentials: { username: "digby", password: "doc-password" },
			baseUrl: CONTROLLER,
			site: "default",
			timeoutMs: 5000,
			loginTimeoutMs: 5000,
			userAgent: "@cldmv/lib-unifi"
		});
		expect(await auth.call("detect.host")).toBe("unknown");
	});

	test("a discarded redirect's body is released", async () => {
		let cancelled = 0;
		const stream = new ReadableStream({
			cancel() {
				cancelled += 1;
			}
		});
		const followed = new Response(stream, { status: 200, headers: { "Content-Type": "text/html" } });
		Object.defineProperty(followed, "redirected", { value: true });
		const inner = mockFetch([startPage("/proxy/no-such-app/api"), app401("/proxy/protect/api")]);
		const auth = createLegacyAuth({
			fetch: async (url, init) => (new URL(String(url)).pathname === "/proxy/network/api" ? followed : inner(url, init)),
			credentials: { username: "digby", password: "doc-password" },
			baseUrl: CONTROLLER,
			site: "default",
			timeoutMs: 5000,
			loginTimeoutMs: 5000,
			userAgent: "@cldmv/lib-unifi"
		});
		expect(await auth.call("detect.host")).toBe("unknown");
		expect(cancelled).toBe(1);
	});

	test("an opaqueredirect answer counts as failed: the body it hides is never read", async () => {
		// If the discard were missing, this answer would read as the old Cannot GET /api 404 and decide `udm`.
		const opaque = new Response("Cannot GET /api", { status: 404 });
		Object.defineProperty(opaque, "type", { value: "opaqueredirect" });
		const inner = mockFetch([startPage("/proxy/no-such-app/api"), app401("/proxy/protect/api")]);
		const auth = createLegacyAuth({
			fetch: async (url, init) => (new URL(String(url)).pathname === "/proxy/network/api" ? opaque : inner(url, init)),
			credentials: { username: "digby", password: "doc-password" },
			baseUrl: CONTROLLER,
			site: "default",
			timeoutMs: 5000,
			loginTimeoutMs: 5000,
			userAgent: "@cldmv/lib-unifi"
		});
		expect(await auth.call("detect.host")).toBe("unknown");
	});

	test("the control's answer was followed to the start page: the applications are not judged, unknown", async () => {
		const auth = createLegacyAuth({
			fetch: follower("/proxy/no-such-app/api"),
			credentials: { username: "digby", password: "doc-password" },
			baseUrl: CONTROLLER,
			site: "default",
			timeoutMs: 5000,
			loginTimeoutMs: 5000,
			userAgent: "@cldmv/lib-unifi"
		});
		expect(await auth.call("detect.host")).toBe("unknown");
	});
});

describe("detect.host: nothing credentialed on any of the three requests", () => {
	test("after a login the control request carries no cookie, CSRF token or API key, no redirect is followed, on all three", async () => {
		const { auth, calls, inits } = closure([
			{ method: "POST", path: "/api/auth/login", ...uniFiOsLoginResponse() },
			app401("/proxy/network/api"),
			startPage("/proxy/no-such-app/api")
		]);
		await auth.call("session.login");
		expect(await auth.call("detect.host")).toBe("udm");
		expect(paths(calls)).toEqual(["/api/auth/login", "/proxy/network/api", "/proxy/no-such-app/api"]);
		const detectionInits = inits.filter(({ url }) =>
			["/proxy/network/api", "/proxy/no-such-app/api", "/proxy/protect/api"].includes(new URL(url).pathname)
		);
		expect(detectionInits.map(({ url }) => new URL(url).pathname)).toEqual(["/proxy/network/api", "/proxy/no-such-app/api"]);
		for (const { init } of detectionInits) {
			const names = Object.keys(init.headers ?? {}).map((name) => name.toLowerCase());
			expect(names).not.toContain("cookie");
			expect(names).not.toContain("x-csrf-token");
			expect(names).not.toContain("x-api-key");
			expect(init.redirect).toBe("manual");
		}
	});

	test("every detection request is sent with redirect manual, including the control and Protect", async () => {
		const { auth, inits } = closure([
			route("/proxy/network/api", { status: 404, body: "Not Found" }),
			startPage("/proxy/no-such-app/api"),
			app401("/proxy/protect/api")
		]);
		await auth.call("detect.host");
		const detectionInits = inits.filter(({ url }) =>
			["/proxy/network/api", "/proxy/no-such-app/api", "/proxy/protect/api"].includes(new URL(url).pathname)
		);
		expect(detectionInits.map(({ url }) => new URL(url).pathname)).toEqual([
			"/proxy/network/api",
			"/proxy/no-such-app/api",
			"/proxy/protect/api"
		]);
		for (const { init } of detectionInits) expect(init.redirect, "manual").toBe("manual");
	});

	test("the detect.control row names the control path detect.host really asks", () => {
		const row = ROWS.find((entry) => entry.id === "detect.control@legacy:proxy-no-such-app");
		expect(row?.path).toBe(CONTROL_PATH);
	});
});
