/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/auth.test.vitest.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T04:56:07-08:00 (1795870567)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };

describe("legacy login", () => {
	test("UniFi OS login captures the session cookie and the CSRF token", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const clients = await unifi.clients.list();
		expect(clients.length).toBeGreaterThan(0);
		const login = fetch.calls.find((call) => call.pathname === "/api/auth/login");
		expect(login).toBeTruthy();
		expect(login.method).toBe("POST");
		expect(JSON.parse(login.body)).toEqual({ username: "digby", password: "doc-password" });
		const read = fetch.calls.find((call) => call.pathname === "/proxy/network/api/s/default/stat/sta");
		expect(read.headers.Cookie).toBe("TOKEN=doc-token-cookie");
		expect(read.headers["X-Csrf-Token"]).toBe("doc-csrf-token-0001");
		await unifi.slothlet.shutdown();
	});

	test("falls back to the legacy :8443 login when the UniFi OS attempt fails", async () => {
		const routes = [
			{ method: "POST", path: "/api/auth/login", status: 401, body: { meta: { rc: "error", msg: "api.err.Invalid" } } },
			{ method: "POST", path: "/api/login", status: 200, setCookie: ["unifises=doc-legacy-cookie; Path=/"], body: "" },
			...legacyRoutes({ login: "none" })
		];
		const fetch = mockFetch(routes);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const caps = await unifi.capabilities();
		expect(caps.networks).toBe("legacy");
		const fallback = fetch.calls.find((call) => call.pathname === "/api/login");
		expect(fallback).toBeTruthy();
		expect(fallback.headers.Referer).toBe(`${CONTROLLER}:8443/login`);
		// The legacy session rides subsequent calls — on the ORIGIN the login
		// succeeded on, port included (the classic controller answers on :8443,
		// while baseUrl names :443; matching pathname alone would let the reads
		// silently go to the wrong port).
		const read = fetch.calls.find((call) => call.pathname === "/api/s/default/rest/networkconf");
		expect(read.headers.Cookie).toBe("unifises=doc-legacy-cookie");
		expect(new URL(read.url).host).toBe("192.0.2.1:8443");
		const sysinfo = fetch.calls.find((call) => call.pathname === "/api/s/default/stat/sysinfo");
		expect(sysinfo).toBeTruthy();
		expect(new URL(sysinfo.url).host).toBe("192.0.2.1:8443");
		for (const call of fetch.calls) {
			const isLogin = call.pathname === "/api/auth/login" || call.pathname === "/api/login";
			if (
				!isLogin &&
				(call.pathname.startsWith("/api/") ||
					call.pathname.includes("/rest/") ||
					call.pathname.includes("/stat/") ||
					call.pathname.includes("/v2/"))
			) {
				expect(new URL(call.url).host, call.url).toBe("192.0.2.1:8443");
			}
		}
		await unifi.slothlet.shutdown();
	});

	test("a login without the unifises cookie is not a legacy session", async () => {
		const routes = [
			{ method: "POST", path: "/api/auth/login", status: 401, body: { meta: { rc: "error", msg: "api.err.Invalid" } } },
			{ method: "POST", path: "/api/login", status: 200, setCookie: ["other=cookie; Path=/"], body: "" },
			...legacyRoutes({ login: "none" })
		];
		const fetch = mockFetch(routes);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		// The probe classifies; the auth failure rides the report.
		const caps = await unifi.capabilities();
		expect(caps.authError).toMatchObject({ code: "AUTH_LOGIN_FAILED" });
		expect(fetch.calls.filter((call) => call.pathname === "/api/login")).toHaveLength(1);
		await expect(unifi.clients.list()).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		await unifi.slothlet.shutdown();
	});

	test("both attempts failing reports both attempts on the capability report", async () => {
		const fetch = mockFetch(legacyRoutes({ login: "none" }));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const caps = await unifi.capabilities();
		expect(caps.authError).toMatchObject({ code: "AUTH_LOGIN_FAILED" });
		expect(caps.authError.attempts).toHaveLength(2);
		await expect(unifi.clients.list()).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		await unifi.slothlet.shutdown();
	});

	test("an incomplete legacy account (no password) probes to none and refuses the legacy-only write", async () => {
		const fetch = mockFetch([]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { legacy: { username: "digby" } } });
		const caps = await unifi.capabilities();
		expect(caps.networks).toBe("none");
		// The fixed-IP write is legacy-only; the official surface is not configured either.
		await expect(unifi.clients.fixed.ip.set("00:00:5e:00:53:01", "192.0.2.10")).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE",
			capability: "fixedIp"
		});
		expect(fetch.calls).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a 401 mid-session clears the session and re-logs in once", async () => {
		let staCalls = 0;
		// The capability probe's client_list read is the first sta call (succeeds);
		// clients.list's read is the second (401 -> re-login -> retry succeeds).
		const fetch = mockFetch([
			{
				method: "POST",
				path: "/api/auth/login",
				...legacyRoutes().find((route) => route.method === "POST" && route.path === "/api/auth/login")
			},
			...legacyRoutes({ login: "none", sta: false }),
			{
				path: /\/stat\/sta$/,
				match: () => {
					staCalls += 1;
					return staCalls === 2;
				},
				status: 401,
				body: { meta: { rc: "error", msg: "api.err.LoginRequired" } }
			},
			{ path: /\/stat\/sta$/, body: { meta: { rc: "ok" }, data: [] } }
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const clients = await unifi.clients.list();
		expect(clients).toEqual([]);
		// Two logins: the probe's, plus the re-login after the 401.
		expect(fetch.calls.filter((call) => call.pathname === "/api/auth/login")).toHaveLength(2);
		expect(staCalls).toBe(3);
		await unifi.slothlet.shutdown();
	});

	test("an IPv6-literal baseUrl keeps its origin and the fallback goes to :8443 (review S-A)", async () => {
		const fetch = mockFetch(legacyRoutes({ login: "legacy" }));
		const unifi = await createUnifi({ baseUrl: "https://[2001:db8::1]", fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		// The UniFi OS attempt kept the literal at its default port; the legacy
		// fallback forced :8443 on the literal — no port mangled by string surgery.
		expect(fetch.calls.some((call) => call.pathname === "/api/auth/login" && new URL(call.url).host === "[2001:db8::1]")).toBe(true);
		const fallback = fetch.calls.find((call) => call.pathname === "/api/login");
		expect(new URL(fallback.url).host).toBe("[2001:db8::1]:8443");
		// And the reads ride the fallback origin.
		const read = fetch.calls.find((call) => call.pathname === "/api/s/default/rest/networkconf");
		expect(new URL(read.url).host).toBe("[2001:db8::1]:8443");
		await unifi.slothlet.shutdown();
	});

	test("a custom port on the baseUrl is kept for the UniFi OS attempt (review S-A)", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: "https://192.0.2.1:10443", fetch, credentials: LEGACY_CREDS });
		await unifi.clients.list();
		const login = fetch.calls.find((call) => call.pathname === "/api/auth/login");
		expect(new URL(login.url).host).toBe("192.0.2.1:10443");
		// And the session's reads carry the custom port too (the session origin
		// is the origin the OS login succeeded on; the UniFi OS prefix is the
		// library's own /proxy/network/).
		const sysinfo = fetch.calls.find((call) => call.pathname.endsWith("/stat/sysinfo"));
		expect(new URL(sysinfo.url).host).toBe("192.0.2.1:10443");
		await unifi.slothlet.shutdown();
	});
});
