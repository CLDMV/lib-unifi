/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/detect-host-apps.test.vitest.mjs
 *	@Date: 2026-12-12T14:10:24-08:00 (1797113424)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T14:17:01-08:00 (1797113821)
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
import { mockFetch, uniFiOsLoginResponse, CONTROLLER } from "./helpers/routes.mjs";

/** A hand-written UniFi OS start page. */
const START_PAGE = "<!doctype html><html><head><title>UniFi OS</title></head><body></body></html>";
/** A page that is not a console's. */
const OTHER_PAGE = "<html><body><h1>Home gateway</h1></body></html>";
/** The 401 body an application the console answers `found` comes with. */
const APP_ERROR = { error: { code: "unauthorized", message: "no session" } };

/** A route entry: `{ path, status, body, headers }`. */
const route = (path, { status = 200, body = "", headers = {} } = {}) => ({ path, status, body, headers });
const startPage = (path) => route(path, { body: START_PAGE });
const app401 = (path) => route(path, { status: 401, body: APP_ERROR });
const old404 = (path) => route(path, { status: 404, body: "Cannot GET /api" });

/**
 * A legacy auth closure over `routes`, with every request recorded.
 * @param {object[]} routes
 */
function closure(routes) {
	const fetch = mockFetch(routes);
	const auth = createLegacyAuth({
		fetch,
		credentials: { username: "digby", password: "doc-password" },
		baseUrl: CONTROLLER,
		site: "default",
		timeoutMs: 5000,
		loginTimeoutMs: 5000,
		userAgent: "@cldmv/lib-unifi"
	});
	return { auth, calls: fetch.calls };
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

	test("the old 404 on Protect only: nvr", async () => {
		const { auth, calls } = closure([route("/proxy/network/api", { status: 404, body: "Not Found" }), old404("/proxy/protect/api")]);
		expect(await auth.call("detect.host")).toBe("nvr");
		expect(paths(calls)).toEqual(["/proxy/network/api", "/proxy/no-such-app/api", "/proxy/protect/api"]);
	});

	test("a plain 200 on Network is no longer a match: unknown", async () => {
		const { auth } = closure([route("/proxy/network/api", { body: OTHER_PAGE })]);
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

	test("a control that is not the start page: the applications are not judged, unknown", async () => {
		const { auth, calls } = closure([
			app401("/proxy/network/api"),
			route("/proxy/no-such-app/api", { status: 404, body: "Not Found" }),
			app401("/proxy/protect/api")
		]);
		expect(await auth.call("detect.host")).toBe("unknown");
		expect(paths(calls)).toEqual(["/proxy/network/api", "/proxy/no-such-app/api", "/proxy/protect/api"]);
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

	test.each([
		["a 429 on Network", route("/proxy/network/api", { status: 429, body: "slow down" })],
		["a 5xx on Network", route("/proxy/network/api", { status: 503, body: "updating" })]
	])("%s, with Protect found: Network is not not-found, so unknown", async (_name, networkRoute) => {
		const { auth, calls } = closure([networkRoute, startPage("/proxy/no-such-app/api"), app401("/proxy/protect/api")]);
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
});

describe("detect.host: nothing credentialed on any of the three requests", () => {
	test("after a login the control request carries no cookie, CSRF token or API key, and no redirect is followed", async () => {
		const { auth, calls } = closure([
			{ method: "POST", path: "/api/auth/login", ...uniFiOsLoginResponse() },
			app401("/proxy/network/api"),
			startPage("/proxy/no-such-app/api")
		]);
		await auth.call("session.login");
		expect(await auth.call("detect.host")).toBe("udm");
		expect(paths(calls)).toEqual(["/api/auth/login", "/proxy/network/api", "/proxy/no-such-app/api"]);
		for (const call of calls) {
			const names = Object.keys(call.headers ?? {}).map((name) => name.toLowerCase());
			expect(names, call.pathname).not.toContain("cookie");
			expect(names, call.pathname).not.toContain("x-csrf-token");
			expect(names, call.pathname).not.toContain("x-api-key");
		}
	});
});
