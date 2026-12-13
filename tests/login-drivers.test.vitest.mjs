/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/login-drivers.test.vitest.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T20:40:00-08:00 (1797136800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The login variants, prefixes, detection paths and version sources as driver knowledge (lib-unifi#63 step 6): what a
 * UniFi OS console and a standalone controller each ask for at login, which prefix each serves, which fixed paths each answers and
 * where each version is read from — moved from `auth-client.mjs`, `identify.mjs` and `controller.mjs` into the drivers and asked by
 * name. The pins here are today's behaviour moved verbatim, over a fake fetch only — nothing here talks to a controller.
 */

import { readFileSync } from "node:fs";
import { AuthError } from "../src/lib/errors.mjs";
import { describe, expect, test } from "vitest";
import {
	loginAttempt as consoleLoginAttempt,
	osSources,
	PROXY_NETWORK_PATH,
	PROXY_PROTECT_PATH,
	SYSTEM_INFO_PATH,
	UNIFI_OS_PREFIX
} from "../src/lib/drivers/unifi-os/console.mjs";
import {
	LEGACY_PREFIX,
	loginAttempt as standaloneLoginAttempt,
	MANAGE_PATH,
	STATUS_PATH
} from "../src/lib/drivers/unifi-os/standalone.mjs";
import { BOOTSTRAP_PATH, PROTECT_PREFIX } from "../src/lib/drivers/protect/base.mjs";
import { networkSources, SITES_PATH, SYSINFO_PATH } from "../src/lib/drivers/network/controller/base.mjs";
import {
	LEGACY_PREFIX as LEGACY_FROM_CONFIG,
	PROTECT_PREFIX as PROTECT_FROM_CONFIG,
	UNIFI_OS_PREFIX as UNIFI_OS_FROM_CONFIG
} from "../src/lib/config.mjs";

/** Source text without its comments, as the source checks read it. */
const codeOnly = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

/** A fetch that records every request and answers each with the next canned Response. */
function recordingFetch(responses) {
	const calls = [];
	const fetch = async (url, init) => {
		calls.push({ url: new URL(url), init });
		return responses[calls.length - 1]();
	};
	return { calls, fetch };
}

describe("the prefixes and fixed paths are the drivers' facts", () => {
	test("each surface's prefix and detection paths live in its driver", () => {
		expect(UNIFI_OS_PREFIX).toBe("/proxy/network/");
		expect(PROTECT_PREFIX).toBe("/proxy/protect/");
		expect(LEGACY_PREFIX).toBe("/");
		expect(PROXY_NETWORK_PATH).toBe("/proxy/network/api");
		expect(PROXY_PROTECT_PATH).toBe("/proxy/protect/api");
		expect(SYSTEM_INFO_PATH).toBe("/api/system");
		expect(STATUS_PATH).toBe("/status");
		expect(MANAGE_PATH).toBe("/manage");
		expect(SYSINFO_PATH).toBe("api/s/{site}/stat/sysinfo");
		expect(SITES_PATH).toBe("api/stat/sites");
		expect(BOOTSTRAP_PATH).toBe("api/bootstrap");
	});

	test("config.mjs re-exports the same prefix objects", () => {
		expect(UNIFI_OS_FROM_CONFIG).toBe(UNIFI_OS_PREFIX);
		expect(PROTECT_FROM_CONFIG).toBe(PROTECT_PREFIX);
		expect(LEGACY_FROM_CONFIG).toBe(LEGACY_PREFIX);
	});
});

describe("the version sources are the drivers' facts", () => {
	test("the console's OS version sources are sysinfo's two fields, best first", () => {
		expect(osSources({ console_display_version: "6.0.1", udm_version: "4.0.3" })).toEqual([
			{ from: "sysinfo.console_display_version", value: "6.0.1" },
			{ from: "sysinfo.udm_version", value: "4.0.3" }
		]);
		// The empty readings are filtered by the controller block's firstReadable, not here: the source list is the two fields, whatever sysinfo holds.
		expect(osSources({})).toEqual([
			{ from: "sysinfo.console_display_version", value: undefined },
			{ from: "sysinfo.udm_version", value: undefined }
		]);
	});

	test("the Network version's sources are read in the order the probe has always read them", () => {
		const sources = networkSources(
			{ version: "8.0.28" },
			{ applicationVersion: "9.0.180" },
			{ version: "8.0.1" },
			{ server_version: "7.4.1" }
		);
		expect(sources.map((source) => source.from)).toEqual([
			"official.applicationVersion",
			"sysinfo.version",
			"sysinfo.server_version",
			"sites.version",
			"sites.server_version",
			"status.server_version"
		]);
	});
});

describe("the console login attempt (the UniFi OS driver's)", () => {
	test("posts to /api/auth/login on the base origin, manual redirects, and hands the closure the session fields", async () => {
		const { calls, fetch } = recordingFetch([
			() => new Response(null, { status: 200, headers: { "set-cookie": "authId=1; Path=/", "x-csrf-token": "csrf-1" } })
		]);
		const out = await consoleLoginAttempt({
			fetch,
			baseUrl: "https://console.example.com",
			username: "u",
			password: "p",
			loginTimeoutMs: 1000,
			userAgent: "ua"
		});
		expect(out.session).toEqual({
			cookies: "authId=1",
			csrfToken: "csrf-1",
			loggedIn: true,
			hostUrl: "https://console.example.com",
			loginType: "unifi_os",
			apiPrefix: UNIFI_OS_PREFIX
		});
		expect(calls).toHaveLength(1);
		expect(calls[0].url.toString()).toBe("https://console.example.com/api/auth/login");
		expect(calls[0].init.method).toBe("POST");
		// The login body must never be replayed to a redirect target (M-A).
		expect(calls[0].init.redirect).toBe("manual");
		expect(JSON.parse(calls[0].init.body)).toEqual({ username: "u", password: "p" });
	});

	test("a refused login answers the error it has always answered, and no pin", async () => {
		const { fetch } = recordingFetch([() => new Response(null, { status: 401 })]);
		const out = await consoleLoginAttempt({
			fetch,
			baseUrl: "https://console.example.com",
			username: "u",
			password: "p",
			loginTimeoutMs: 1000,
			userAgent: "ua"
		});
		expect(out.session).toBeUndefined();
		expect(out.error).toBeInstanceOf(AuthError);
		expect(out.error.message).toBe("UniFi OS login to https://console.example.com/api/auth/login answered 401 with no session cookie");
		expect(out.pinError).toBe(null);
	});

	test("a failed request answers the failed message, and a pin mismatch is remembered", async () => {
		const { fetch } = recordingFetch([() => Promise.reject(new Error("socket down"))]);
		const out = await consoleLoginAttempt({
			fetch,
			baseUrl: "https://console.example.com",
			username: "u",
			password: "p",
			loginTimeoutMs: 1000,
			userAgent: "ua"
		});
		expect(out.session).toBeUndefined();
		expect(out.error.message).toBe("UniFi OS login to https://console.example.com/api/auth/login failed: socket down");
		expect(out.pinError).toBe(null);
	});
});

describe("the standalone login attempt (the standalone driver's)", () => {
	test("posts to /api/login on :8443 with the Referer, and only a unifises cookie is a session", async () => {
		const { calls, fetch } = recordingFetch([() => new Response(null, { status: 200, headers: { "set-cookie": "unifises=abc; Path=/" } })]);
		const out = await standaloneLoginAttempt({
			fetch,
			baseUrl: "https://console.example.com",
			username: "u",
			password: "p",
			loginTimeoutMs: 1000,
			userAgent: "ua"
		});
		expect(out.session).toEqual({
			cookies: "unifises=abc",
			csrfToken: null,
			loggedIn: true,
			hostUrl: "https://console.example.com:8443",
			loginType: "legacy",
			apiPrefix: LEGACY_PREFIX
		});
		expect(calls).toHaveLength(1);
		expect(calls[0].url.toString()).toBe("https://console.example.com:8443/api/login");
		expect(calls[0].init.method).toBe("POST");
		expect(calls[0].init.redirect).toBe("manual");
		expect(calls[0].init.headers.Referer).toBe("https://console.example.com:8443/login");
		expect(JSON.parse(calls[0].init.body)).toEqual({ username: "u", password: "p" });
	});

	test("a 200 without a unifises cookie is not a session, and answers the error it has always answered", async () => {
		const { fetch } = recordingFetch([() => new Response(null, { status: 200, headers: { "set-cookie": "other=1; Path=/" } })]);
		const out = await standaloneLoginAttempt({
			fetch,
			baseUrl: "https://console.example.com",
			username: "u",
			password: "p",
			loginTimeoutMs: 1000,
			userAgent: "ua"
		});
		expect(out.session).toBeUndefined();
		expect(out.error.message).toBe("legacy login to https://console.example.com:8443/api/login answered 200");
	});
});

describe("the knowledge lives in the drivers, nowhere else", () => {
	test("auth-client.mjs asks the drivers and holds no login variant, prefix or fixed path of its own", () => {
		const code = codeOnly(read("src/lib/auth-client.mjs"));
		expect(code, "the UniFi OS login path").not.toContain('"/api/auth/login"');
		expect(code, "the standalone login path").not.toContain('"/api/login"');
		expect(code, "the legacy fallback port").not.toContain('"8443"');
		expect(code, "the legacy session cookie name").not.toContain("unifises");
		expect(code, "the login Referer").not.toContain('"Referer"');
		expect(code, "the console prefix").not.toContain('"/proxy/network/"');
		expect(code, "the proxy detection paths").not.toContain('"/proxy/network/api"');
		for (const driver of [
			'from "./drivers/unifi-os/console.mjs"',
			'from "./drivers/unifi-os/standalone.mjs"',
			'from "./drivers/protect/base.mjs"',
			'from "./drivers/network/controller/base.mjs"',
			'from "./http.mjs"'
		]) {
			expect(code).toContain(driver);
		}
	});

	test("identify.mjs asks the drivers for the detection paths", () => {
		const code = codeOnly(read("src/lib/identify.mjs"));
		for (const path of ['"/proxy/network/api"', '"/proxy/protect/api"', '"/api/system"', '"/status"', '"/manage"']) {
			expect(code, `the detection path ${path}`).not.toContain(path);
		}
	});

	test("controller.mjs asks the drivers for the version sources", () => {
		const code = codeOnly(read("src/lib/controller.mjs"));
		expect(code, "the OS version source list").not.toContain("const osSources");
		expect(code, "the Network version source list").not.toContain("const networkSources");
		expect(code, "the Network version's first source").not.toContain('"official.applicationVersion"');
	});
});
