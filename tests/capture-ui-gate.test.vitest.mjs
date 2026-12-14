/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui-gate.test.vitest.mjs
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
 * @fileoverview The capture tool's gate (DESIGN-70, tests/capture-ui/gate.mjs) against a fake console on local https: the gate is
 * the one file that reaches the network, it re-checks every request directly before sending, forwards no header from the page, and
 * allows exactly the listed GETs plus the one login and the one logout. No browser here; the browser-dependent behaviour has its own
 * run. All planted values are documentation values (RFC 2606 / 5737 / 3849 / 7042).
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeCert } from "./helpers/tls-cert.mjs";
import { openGate } from "./capture-ui/gate.mjs";
import { startFakeConsole } from "./helpers/capture-console-fake.mjs";

const SITE = "example-site";
const CREDENTIALS = { username: "planted-login-user", password: "planted-password-0001" };

let cert;
let scratch;
const consoles = [];

beforeEach(() => {
	scratch = mkdtempSync(join(tmpdir(), "capture-gate-"));
});
afterEach(async () => {
	await Promise.all(consoles.splice(0).map((fake) => fake.close()));
	rmSync(scratch, { recursive: true, force: true });
});

const open = async (options = {}) => {
	cert = cert ?? makeCert({ cn: "controller.example", sans: ["controller.example", "127.0.0.1"] });
	const fake = await startFakeConsole({ cert, answers: options.answers ?? {}, ...options.console });
	consoles.push(fake);
	const gate = openGate({
		baseUrl: fake.url,
		spkiPins: [cert.pin],
		credentials: { ...CREDENTIALS },
		site: SITE,
		...(options.mode ? { mode: options.mode } : {})
	});
	const login = await gate.login();
	return { gate, fake, login };
};

const json = (body, headers = {}) => ({
	status: 200,
	headers: { "content-type": "application/json", ...headers },
	body: JSON.stringify(body)
});

describe("what the gate sends", () => {
	test("the login goes once, as a POST to /api/auth/login, and the gate's own headers only", async () => {
		const { gate, fake, login } = await open();
		expect(login.ok).toBe(true);
		await expect(gate.login()).rejects.toThrow(/once/);
		const logins = fake.requests.filter((request) => request.path === "/api/auth/login");
		expect(logins).toHaveLength(1);
		expect(logins[0].method).toBe("POST");
		expect(
			Object.keys(logins[0].headers)
				.map((key) => key.toLowerCase())
				.sort()
		).toEqual(["accept", "content-type"]);
		// The body carries the credentials and nothing else; the cookie comes back as the session.
		expect(JSON.parse(logins[0].body)).toEqual({ username: CREDENTIALS.username, password: CREDENTIALS.password });
	});

	test("a listed GET is sent with the gate's own headers: Accept, the session cookie, never a page header", async () => {
		const { gate, fake } = await open({
			answers: { "/stat/sysinfo": json({ meta: { rc: "ok" }, data: [] }) }
		});
		const answer = await gate.read(`/proxy/network/api/s/${SITE}/stat/sysinfo`, {
			headers: { "X-Planted-Header": "planted-value", "X-HTTP-Method-Override": "PUT", cookie: "planted-cookie" }
		});
		expect(answer.status).toBe(200);
		const read = fake.requests.find((request) => request.path.endsWith("/stat/sysinfo"));
		expect(read.method).toBe("GET");
		expect(read.body).toBeUndefined();
		const names = Object.keys(read.headers)
			.map((key) => key.toLowerCase())
			.sort();
		expect(names).toEqual(["accept", "cookie"]);
		expect(read.headers.Cookie).toMatch(/^TOKEN=/);
		expect(read.headers.Cookie).not.toContain("planted-cookie");
		// The planted headers never reached the console.
		for (const name of ["x-planted-header", "x-http-method-override"]) expect(read.headers[name.toLowerCase()]).toBeUndefined();
	});

	test("the gate never sends a request body on a read, and a second read reuses the session", async () => {
		const { gate, fake } = await open();
		await gate.read("/proxy/network/api/stat/sites");
		await gate.read(`/proxy/network/api/s/${SITE}/stat/device`);
		const logins = fake.requests.filter((request) => request.path === "/api/auth/login");
		expect(logins).toHaveLength(1);
		for (const request of fake.requests.filter((request) => request.method === "GET")) {
			expect(request.body).toBeUndefined();
		}
	});
});

describe("what the gate refuses before sending", () => {
	test("paths the rules refuse, and queries that are not listed, are never sent and are listed as blocked", async () => {
		const { gate, fake } = await open();
		for (const url of [
			`/proxy/network/api/s/${SITE}/stat/sys%69nfo`,
			`/proxy/network/api/s/${SITE}/stat/../stat/sysinfo`,
			`/proxy/network/api/s/${SITE}/stat/sysinfo;x=y`,
			`/proxy/network/api/s/other-site/stat/sysinfo`,
			`/proxy/network/api/s/${SITE}/stat/sysinfo?v=1`,
			"/proxy/network/integration/v1/info",
			"/app.js"
		]) {
			await expect(gate.read(url), url).rejects.toThrow(/blocked|refused/);
		}
		expect(fake.requests.filter((request) => request.method === "GET" && !request.path.startsWith("/api/auth/"))).toHaveLength(0);
		const blocked = gate.blocked();
		expect(blocked.length).toBeGreaterThanOrEqual(7);
		for (const entry of blocked) expect(entry.method).toBe("GET");
	});

	test("a POST from the page is never sent and is listed as a possible read", async () => {
		const { gate, fake } = await open();
		await expect(gate.read(`/proxy/network/api/s/${SITE}/stat/sysinfo`, { method: "POST" })).rejects.toThrow(/possible read|blocked/);
		expect(fake.requests.filter((request) => request.method === "POST" && request.path !== "/api/auth/login")).toHaveLength(0);
		expect(gate.blocked().some((entry) => entry.listed === "possible read" && entry.method === "POST")).toBe(true);
	});

	test("the logout is sent once, with the csrf token, and a second logout is refused", async () => {
		const { gate, fake } = await open();
		await gate.logout();
		await expect(gate.logout()).rejects.toThrow(/once/);
		const logouts = fake.requests.filter((request) => request.path === "/api/auth/logout");
		expect(logouts).toHaveLength(1);
		const names = Object.keys(logouts[0].headers)
			.map((key) => key.toLowerCase())
			.sort();
		expect(names).toEqual(["accept", "content-type", "x-csrf-token"]);
	});
});

describe("redirects", () => {
	test("a redirect to a listed read is followed by the gate itself, and the page never sees a 3xx", async () => {
		const { gate, fake } = await open({
			answers: {
				"/stat/sysinfo": { status: 302, headers: { location: "/proxy/network/api/stat/sites" } },
				"/stat/sites": json({ meta: { rc: "ok" }, data: ["redirected to stat/sites"] })
			}
		});
		const answer = await gate.read(`/proxy/network/api/s/${SITE}/stat/sysinfo`);
		expect(answer.status).toBe(200);
		expect(answer.body).toContain("sites");
		// Two hops, both sent by the gate: the redirect and the target.
		expect(fake.requests.filter((request) => request.method === "GET")).toHaveLength(2);
	});

	test("a redirect to a refused path, or too many hops, is blocked and never followed past the rule", async () => {
		const { gate, fake } = await open({
			answers: {
				"/stat/sysinfo": { status: 302, headers: { location: "/proxy/network/integration/v1/info" } }
			}
		});
		await expect(gate.read(`/proxy/network/api/s/${SITE}/stat/sysinfo`)).rejects.toThrow(/redirect/);
		expect(fake.requests.filter((request) => request.path.includes("integration"))).toHaveLength(0);
	});

	test("a redirect loop between two listed reads still stops at the hop limit", async () => {
		const { gate, fake } = await open({
			answers: {
				"/stat/sysinfo": { status: 302, headers: { location: "/proxy/network/api/stat/sites" } },
				"/stat/sites": { status: 302, headers: { location: `/proxy/network/api/s/${SITE}/stat/sysinfo` } }
			}
		});
		await expect(gate.read(`/proxy/network/api/s/${SITE}/stat/sysinfo`)).rejects.toThrow(/redirect/);
		expect(fake.requests.filter((request) => request.method === "GET").length).toBeLessThanOrEqual(6);
	});

	test("each hop is checked again: a redirect chain to a same-shaped path still follows, but a loop stops at five", async () => {
		const { gate, fake } = await open({
			answers: {
				"/stat/device": { status: 302, headers: { location: `/proxy/network/api/s/${SITE}/stat/device-loop` } },
				"/stat/device-loop": { status: 302, headers: { location: `/proxy/network/api/s/${SITE}/stat/device` } }
			}
		});
		await expect(gate.read(`/proxy/network/api/s/${SITE}/stat/device`)).rejects.toThrow(/redirect/);
		const reads = fake.requests.filter((request) => request.method === "GET");
		expect(reads.length).toBeLessThanOrEqual(6);
	});
});

describe("the discovery mode at the gate", () => {
	test("unknown Network reads pass with the rules of the discovery mode, and the bad words are refused", async () => {
		const { gate, fake } = await open({ mode: "discover" });
		const answer = await gate.read(`/proxy/network/api/s/${SITE}/stat/whatever-new`);
		expect(answer.status).toBe(200);
		await expect(gate.read(`/proxy/network/api/s/${SITE}/speed-test`)).rejects.toThrow(/blocked|refused/);
		await expect(gate.read(`/proxy/network/api/s/${SITE}/stat/sysinfo?cmd=list`)).rejects.toThrow(/blocked|refused/);
		// The console's own api stays exact in discovery too.
		await expect(gate.read("/api/some/new/read")).rejects.toThrow(/blocked|refused/);
		expect(fake.requests.filter((request) => request.method === "GET").map((request) => request.path)).toEqual([
			`/proxy/network/api/s/${SITE}/stat/whatever-new`
		]);
	});
});

describe("the per-read limits", () => {
	test("an answer over 20 MB is refused, and one that never ends times out at 30 s", async () => {
		const big = "x".repeat(21 * 1024 * 1024);
		const { gate } = await open({
			answers: {
				"/stat/sysinfo": { status: 200, headers: { "content-type": "application/json" }, body: big }
			}
		});
		await expect(gate.read(`/proxy/network/api/s/${SITE}/stat/sysinfo`)).rejects.toThrow(/20 MB|too large/);
		// A hanging answer: the fake keeps the request open; the gate gives up at its own limit.
		const hanging = await startFakeConsole({ cert, hang: ["/stat/device"] });
		consoles.push(hanging);
		const gate2 = openGate({
			baseUrl: hanging.url,
			spkiPins: [cert.pin],
			credentials: { ...CREDENTIALS },
			site: SITE,
			readTimeoutMs: 300
		});
		await gate2.login();
		await expect(gate2.read(`/proxy/network/api/s/${SITE}/stat/device`)).rejects.toThrow(/timed out|too long/);
	});
});

describe("the r1 should-fixes at the gate", () => {
	test("a failed login cannot be followed by a second login (lib-unifi#70 r1 should-fix 12)", async () => {
		const fake = await startFakeConsole({
			cert,
			answers: {
				"/api/auth/login": { status: 401, headers: { "content-type": "application/json" }, body: JSON.stringify({ meta: { rc: "error" } }) }
			}
		});
		consoles.push(fake);
		const gate = openGate({ baseUrl: fake.url, spkiPins: [cert.pin], credentials: { ...CREDENTIALS }, site: SITE });
		await expect(gate.login()).rejects.toThrow(/refused/);
		await expect(gate.login()).rejects.toThrow("the gate logs in once");
		// A read is refused too: the run is over.
		await expect(gate.read(`/proxy/network/api/s/${SITE}/stat/sysinfo`)).rejects.toThrow();
	});

	test("the gate gives the mask a session check, not the values (lib-unifi#70 r1 should-fix 7)", async () => {
		const { gate } = await open({
			answers: {
				"/api/auth/login": {
					status: 200,
					headers: { "content-type": "application/json", "set-cookie": "TOKEN=made-up-session-token-0001; Path=/" },
					body: JSON.stringify({ meta: { rc: "ok" }, csrfToken: "made-up-csrf-token-0001" })
				}
			}
		});
		expect(gate).not.toHaveProperty("session");
		// The cookie header, the bare value after the =, and the csrf token are the session's own; nothing else is.
		expect(gate.isSessionValue("TOKEN=made-up-session-token-0001")).toBe(true);
		expect(gate.isSessionValue("made-up-session-token-0001")).toBe(true);
		expect(gate.isSessionValue("made-up-csrf-token-0001")).toBe(true);
		expect(gate.isSessionValue("made-up-session-token-0002")).toBe(false);
		expect(gate.isSessionValue("TOKEN=made-up-session-token-0002")).toBe(false);
		expect(gate.isSessionValue("")).toBe(false);
		expect(gate.isSessionValue(42)).toBe(false);
	});
});

describe("the r2 gate fixes (lib-unifi#70 r2)", () => {
	test("a failed logout closes the gate: no read goes out and no second logout is sent (M3)", async () => {
		const fake = await startFakeConsole({
			cert,
			answers: {
				"/api/auth/login": {
					status: 200,
					headers: { "content-type": "application/json", "set-cookie": "TOKEN=made-up-session-token-0002; Path=/" },
					body: JSON.stringify({ meta: { rc: "ok" }, csrfToken: "made-up-csrf-token-0002" })
				},
				"/api/auth/logout": {
					status: 500,
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ meta: { rc: "error" } })
				}
			}
		});
		consoles.push(fake);
		const gate = openGate({ baseUrl: fake.url, spkiPins: [cert.pin], credentials: { ...CREDENTIALS }, site: SITE });
		await gate.login();
		// The gate cannot do better than stop when the console refuses the logout: the logout resolves, and the gate is closed.
		await gate.logout();
		// Once the logout failed, the run is over: a read goes nowhere and a second logout is refused.
		await expect(gate.read("/api/users/self")).rejects.toThrow(/logged out/);
		await expect(gate.logout()).rejects.toThrow(/once/);
		const logouts = fake.requests.filter((request) => request.path === "/api/auth/logout");
		expect(logouts).toHaveLength(1);
		expect(fake.requests.filter((request) => request.path === "/api/users/self")).toHaveLength(0);
	});

	test("a logout that never answers also closes the gate (M3)", async () => {
		const fake = await startFakeConsole({ cert, hang: ["/api/auth/logout"] });
		consoles.push(fake);
		const gate = openGate({
			baseUrl: fake.url,
			spkiPins: [cert.pin],
			credentials: { ...CREDENTIALS },
			site: SITE,
			readTimeoutMs: 300
		});
		await gate.login();
		await expect(gate.logout()).rejects.toThrow();
		await expect(gate.read("/api/users/self")).rejects.toThrow(/logged out/);
		await expect(gate.logout()).rejects.toThrow(/once/);
		const logouts = fake.requests.filter((request) => request.path === "/api/auth/logout");
		expect(logouts).toHaveLength(1);
		expect(fake.requests.filter((request) => request.path === "/api/users/self")).toHaveLength(0);
	});

	test("a login that fails in transport closes the gate: no read goes out (L1)", async () => {
		const fake = await startFakeConsole({ cert, hang: ["/api/auth/login"] });
		consoles.push(fake);
		const gate = openGate({
			baseUrl: fake.url,
			spkiPins: [cert.pin],
			credentials: { ...CREDENTIALS },
			site: SITE,
			readTimeoutMs: 300
		});
		await expect(gate.login()).rejects.toThrow();
		await expect(gate.read("/api/users/self")).rejects.toThrow(/login failed/);
		expect(fake.requests.filter((request) => request.path === "/api/users/self")).toHaveLength(0);
	});
});
