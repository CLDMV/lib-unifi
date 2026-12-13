/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/recorder-protect.test.vitest.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T16:57:51-08:00 (1797123471)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The recorder's Protect-only mode (CLDMV/lib-unifi#69): the request plan and its safety. The mode runs against a
 * console whose Network application is not found: it logs in once, asks the frozen read list, and writes no answer values — only
 * statuses, media types, start-page and equals-control facts, and JSON field names and types. Nothing here touches a network: the
 * mode is handed a fake `fetch` and an output directory under the repo's gitignored `tmp/`. All planted values below are
 * documentation values (RFC 2606 / 5737 / 3849 / 7042).
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TlsPinError } from "../src/lib/errors.mjs";
import * as recorder from "./recorder.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "https://192.0.2.1";
const SITE = "example-site";
const CREDENTIALS = { username: "planted-login-user", password: "planted-password-0001", apiKey: "planted-apikey-0001" };

/** The identifiers a console could answer with, planted into every answer, header and error. */
const P = {
	mac: "00:00:5e:00:53:a1",
	mac2: "00:00:5e:00:53:a2",
	ip: "192.0.2.77",
	host: "planted-host.home.arpa",
	person: "Planted Person Name",
	camera: "Planted Camera Name",
	token: "planted-token-0001",
	cookie: "planted-session-cookie",
	csrf: "planted-csrf-token",
	accessToken: "planted-access-token-0001",
	hex24: "abcdef0123456789abcdef01",
	uuid: "9f8e7d6c-5b4a-4321-8abc-0123456789ab",
	uuid2: "9f8e7d6c-5b4a-4321-8abc-0123456789ac",
	stream: "rtsps://planted-stream.example.com:7441/planted",
	apiKey: "planted-apikey-0001",
	password: "planted-password-0001",
	serial: "PLANTED-SERIAL-9"
};
const MARKERS = Object.values(P);
/** The values the brief allows into the output: versions, digits and dots only. */
const VERSIONS = ["9.3.43", "4.1.13"];

const START_PAGE = `<!DOCTYPE html><html><head><title>UniFi OS</title></head><body>${P.host} ${P.person}</body></html>`;
const json = (body, status = 200, headers = {}) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const html = (text, status = 200) => new Response(text, { status, headers: { "content-type": "text/html" } });

/** The bootstrap's planted shape: objects keyed by an id, a MAC and a name, and keys and stream addresses as values. */
const bootstrap = () => ({
	version: "4.1.13",
	cameras: { [P.hex24]: { name: P.camera, host: P.host, rtsps: P.stream, channels: { [P.uuid]: { id: P.uuid2 } } } },
	users: { [P.person]: { role: "admin" } },
	macTable: { [P.mac]: { ip: P.ip, apMac: P.mac2 } },
	settings: { enabled: true, keys: [P.token], note: P.person }
});

/** The planted answer for one request path (after the base), or a 404. */
function answer(path) {
	if (path === "/proxy/no-such-app/api") return html(START_PAGE);
	if (path === "/proxy/network/api") return html(START_PAGE);
	if (path === "/proxy/protect/api") return json({ error: "api.err.Planted" });
	if (path === `/proxy/network/api/s/${SITE}/stat/sysinfo`)
		return json([{ version: "9.3.43", hostname: P.host, name: P.person, serial: P.serial }]);
	if (path === "/proxy/network/api/stat/sites")
		return json({ meta: { rc: "ok" }, data: [{ _id: P.hex24, name: "default", role: "admin", desc: P.person }] });
	if (path === `/proxy/network/api/s/${SITE}/stat/device`)
		return json({ meta: { rc: "ok" }, data: [{ mac: P.mac, ip: P.ip, name: P.person, serial: P.serial }] });
	if (path === "/proxy/network/status")
		return json({ meta: { rc: "ok", server_version: "9.3.43", uuid: P.uuid, hostname: P.host }, data: [] });
	if (path === "/proxy/network/integration/v1/info") return json({ applicationVersion: "9.3.43", hostname: P.host, apiKey: P.token });
	if (path === "/proxy/protect/api/bootstrap") return json(bootstrap());
	return new Response(`Cannot GET ${path}`, { status: 404 });
}

/**
 * A mock fetch: answers from `answer()`, keeps every call, and sends nothing anywhere. `refuse` maps a path fragment to a status,
 * `throwing` and `hang` list path fragments, `unreadable` maps one to a body that is not JSON.
 */
function mockFetch({
	refuse = {},
	throwing = [],
	hang = [],
	unreadable = {},
	cookieless = false,
	tokenInBody = false,
	failLogin = false
} = {}) {
	const calls = [];
	const fetchMock = async (url, init = {}) => {
		const method = init.method ?? "GET";
		calls.push({ url: String(url), method, init });
		const path = new URL(String(url)).pathname;
		if (method === "POST" && path === "/api/auth/login") {
			if (failLogin) return new Response("{}", { status: 403 });
			const headers = {};
			if (!cookieless) headers["set-cookie"] = `TOKEN=${P.cookie}; path=/; httponly`;
			headers["x-csrf-token"] = P.csrf;
			return new Response(tokenInBody ? JSON.stringify({ access_token: P.accessToken }) : "{}", { status: 200, headers });
		}
		for (const [needle, status] of Object.entries(refuse))
			if (path.includes(needle)) return new Response('{"detail":"refused"}', { status });
		if (throwing.some((needle) => path.includes(needle))) throw new TypeError(`boom ${P.host} ${P.ip}`);
		if (hang.some((needle) => path.includes(needle))) return new Promise(() => {});
		for (const [needle, body] of Object.entries(unreadable))
			if (path.includes(needle)) return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
		return answer(path);
	};
	return { fetch: fetchMock, calls };
}

let scratch;
beforeEach(() => {
	mkdirSync(join(root, "tmp"), { recursive: true });
	scratch = mkdtempSync(join(root, "tmp", "recorder-protect-"));
});
afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

const run = async (options = {}) => {
	const { fetch, calls } = mockFetch(options);
	const outDir = join(scratch, "out");
	const logs = [];
	const requests = await recorder.recordProtectOnly({
		fetch,
		baseUrl: BASE,
		site: SITE,
		credentials: { ...CREDENTIALS },
		outDir,
		log: (line) => logs.push(line),
		...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {})
	});
	return { requests, calls, outDir, logs };
};
const readIndex = (outDir) => JSON.parse(readFileSync(join(outDir, "index.json"), "utf8"));

describe("the frozen request list", () => {
	test("holds one login POST and GETs, nothing else", () => {
		const entries = [...recorder.PROTECT_READS, recorder.PROTECT_LOGIN];
		expect(recorder.PROTECT_READS.length).toBe(9);
		const nonGet = entries.filter((entry) => entry.method !== "GET");
		expect(nonGet).toHaveLength(1);
		expect(nonGet[0]).toMatchObject({ name: "login", method: "POST", path: "/api/auth/login" });
		for (const read of recorder.PROTECT_READS) {
			expect(read.path.startsWith("/proxy/"), read.path).toBe(true);
			expect(read.lane === "legacy" || read.lane === "official" || read.lane === "probe", read.name).toBe(true);
		}
	});

	test("the run logs in once and asks the trimmed plan: the without-login asks are left out, and index.json says which", async () => {
		const { requests, calls, outDir } = await run();
		const nonGet = requests.filter((request) => request.method !== "GET");
		expect(nonGet).toHaveLength(1);
		expect(nonGet[0]).toMatchObject({ method: "POST", pattern: "/api/auth/login", lane: "login" });
		expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
		// The reads: nine names, `info` asked twice (with the session, then with the API key).
		const gets = requests.filter((request) => request.method === "GET");
		expect(gets).toHaveLength(10);
		const names = gets.map((request) => request.pattern);
		for (const read of recorder.PROTECT_READS) expect(names, read.name).toContain(read.path);
		expect(names.filter((path) => path === "/proxy/network/integration/v1/info")).toHaveLength(2);
		// What actually went out is exactly the returned list, nothing more.
		expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual(requests.map((request) => `${request.method} ${request.url}`));
		const index = readIndex(outDir);
		expect(index.withoutLogin.asked).toEqual([]);
		expect(index.withoutLogin.leftOut).toEqual(recorder.PROTECT_READS.map((read) => read.name));
	});

	test("every request goes to the base origin, on a frozen path, with no query", async () => {
		const { requests } = await run();
		const paths = new Set(recorder.PROTECT_READS.map((read) => read.path.replace("{site}", SITE)));
		for (const request of requests) {
			const url = new URL(request.url);
			expect(url.origin).toBe(BASE);
			expect(url.search, request.url).toBe("");
			if (request.method === "GET") expect(paths.has(url.pathname), url.pathname).toBe(true);
		}
	});

	test("a session ask carries the cookie and CSRF token, the key ask only the API key, and neither ever both", async () => {
		const { calls } = await run();
		const keysOf = (call) =>
			Object.keys(call.init.headers ?? {})
				.map((key) => key.toLowerCase())
				.sort();
		const login = calls.find((call) => call.method === "POST");
		expect(keysOf(login)).toEqual(["accept", "content-type"]);
		const withKey = calls.filter((call) => call.init.headers?.["X-API-KEY"]);
		expect(withKey).toHaveLength(1);
		for (const call of withKey) {
			expect(keysOf(call), call.url).toEqual(["accept", "x-api-key"]);
			expect(call.init.headers["X-API-KEY"]).toBe(CREDENTIALS.apiKey);
		}
		const withSession = calls.filter((call) => call.method === "GET" && !call.init.headers?.["X-API-KEY"]);
		expect(withSession.length).toBe(9);
		for (const call of withSession) {
			expect(keysOf(call), call.url).toEqual(["accept", "cookie", "x-csrf-token"]);
			expect(call.init.headers.Cookie).toBe(`TOKEN=${P.cookie}`);
		}
	});
});

describe("the request guard", () => {
	test("any other method throws with nothing sent", async () => {
		const { fetch, calls } = mockFetch();
		const ask = recorder.protectSender({ fetch, baseUrl: BASE, site: SITE, credentials: { ...CREDENTIALS } });
		for (const method of ["PUT", "POST", "DELETE", "PATCH", "HEAD"]) {
			await expect(ask("network-sysinfo", { method }), method).rejects.toThrow(/never sends|frozen/);
		}
		expect(calls).toHaveLength(0);
	});

	test("a name outside the frozen list throws with nothing sent", async () => {
		const { fetch, calls } = mockFetch();
		const ask = recorder.protectSender({ fetch, baseUrl: BASE, site: SITE, credentials: { ...CREDENTIALS } });
		await expect(ask("made-up-read")).rejects.toThrow(/frozen/);
		await expect(ask("")).rejects.toThrow(/frozen/);
		expect(calls).toHaveLength(0);
	});

	test("the login is sent once: a second login ask throws, and no retry follows a refusal", async () => {
		const { fetch, calls } = mockFetch();
		const ask = recorder.protectSender({ fetch, baseUrl: BASE, site: SITE, credentials: { ...CREDENTIALS } });
		const first = await ask("login", { method: "POST" });
		expect(first.status).toBe(200);
		await expect(ask("login", { method: "POST" })).rejects.toThrow(/once/);
		expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
		expect(calls).toHaveLength(1);
	});

	test("a run never sends more than 12 requests after the login", async () => {
		const { fetch, calls } = mockFetch();
		const ask = recorder.protectSender({ fetch, baseUrl: BASE, site: SITE, credentials: { ...CREDENTIALS } });
		await ask("login", { method: "POST" });
		for (let i = 0; i < 12; i++) await ask("network-sysinfo");
		expect(calls).toHaveLength(13);
		await expect(ask("network-sysinfo")).rejects.toThrow(/12/);
		expect(calls).toHaveLength(13);
	});

	test("a variant the read's lane does not carry is refused before anything is sent", async () => {
		const { fetch, calls } = mockFetch();
		const ask = recorder.protectSender({ fetch, baseUrl: BASE, site: SITE, credentials: { ...CREDENTIALS } });
		await expect(ask("network-sysinfo", { variant: "key" })).rejects.toThrow(/key/);
		await expect(ask("network-sysinfo", { variant: "made-up" })).rejects.toThrow(/variant/);
		expect(calls).toHaveLength(0);
	});

	test("a without-login ask carries neither the cookie, the CSRF token nor the API key", async () => {
		const { fetch, calls } = mockFetch();
		const ask = recorder.protectSender({ fetch, baseUrl: BASE, site: SITE, credentials: { ...CREDENTIALS } });
		await ask("login", { method: "POST" });
		await ask("network-sysinfo", { variant: "no-login" });
		expect(
			Object.keys(calls.at(-1).init.headers)
				.map((key) => key.toLowerCase())
				.sort()
		).toEqual(["accept"]);
	});
});

describe("what the run writes", () => {
	test("index.json carries the mode, the version, the role, the login outcome and the files — and no marker value anywhere", async () => {
		const { outDir, logs } = await run();
		const index = readIndex(outDir);
		expect(index.mode).toBe("protect-only");
		expect(index.networkVersion).toBe("9.3.43");
		expect(index.role).toBe("admin");
		expect(index.login).toEqual({ sessionCookie: true, tokenInBody: false });
		expect(index.files).toEqual(["index.json"]);
		expect(readdirSync(outDir)).toEqual(["index.json"]);
		const text = readFileSync(join(outDir, "index.json"), "utf8");
		for (const marker of [...MARKERS, ...VERSIONS]) {
			// Versions are the one allowed value; the planted ones here are exactly the versions above.
			if (VERSIONS.includes(marker)) continue;
			expect(text.includes(marker), `leaked ${marker}`).toBe(false);
		}
		for (const line of logs) {
			for (const marker of MARKERS) expect(line.includes(marker), `${line} has ${marker}`).toBe(false);
		}
	});

	test("each read's summary: the HTTP status, the media type, the start page, equals-control, and the field names and types", async () => {
		const { outDir } = await run();
		const index = readIndex(outDir);
		const byName = Object.fromEntries(index.reads.map((entry) => [entry.name, entry]));
		// The control answer: a start page; the two proxy probes answer the same page.
		expect(byName["control-path"]).toMatchObject({
			status: "recorded",
			http: 200,
			mediaType: "text/html",
			startPage: true,
			equalsControl: true
		});
		expect(byName["control-path"].fields).toBe(null);
		expect(byName["network-api"]).toMatchObject({ status: "recorded", http: 200, startPage: true, equalsControl: true });
		// The Network reads answer JSON; their field names and types are written, their values are not.
		expect(byName["network-sysinfo"]).toMatchObject({
			status: "recorded",
			http: 200,
			mediaType: "application/json",
			startPage: false,
			equalsControl: false
		});
		expect(byName["network-sysinfo"].fields).toEqual([{ version: "9.3.43", hostname: "string", name: "string", serial: "string" }]);
		expect(byName["network-sites"].fields).toMatchObject({ data: [{ role: "string" }] });
		// The bootstrap: objects keyed by an id, a MAC and a name have their keys replaced.
		const bootstrapFields = byName["protect-bootstrap"].fields;
		expect(bootstrapFields.version).toBe("4.1.13");
		expect(Object.keys(bootstrapFields.cameras)).toEqual(["{key}"]);
		expect(bootstrapFields.cameras["{key}"]).toEqual({
			name: "string",
			host: "string",
			rtsps: "string",
			channels: { "{key}": { id: "string" } }
		});
		expect(Object.keys(bootstrapFields.users)).toEqual(["{key}"]);
		expect(Object.keys(bootstrapFields.macTable)).toEqual(["{key}"]);
		expect(bootstrapFields.settings).toEqual({ enabled: "boolean", keys: ["string"], note: "string" });
	});

	test("the bootstrap's keys and stream addresses never reach the output", async () => {
		const { outDir } = await run();
		const text = readFileSync(join(outDir, "index.json"), "utf8");
		for (const marker of [P.stream, P.token, P.hex24, P.uuid, P.uuid2, P.mac, P.person, P.camera, P.host, P.ip]) {
			expect(text.includes(marker), `leaked ${marker}`).toBe(false);
		}
	});
});

describe("answers that refuse, hang or cannot be read", () => {
	test("a refusal is one more read with its HTTP status, and the run goes on", async () => {
		const { outDir } = await run({ refuse: { "/stat/sysinfo": 404, "/integration/v1/info": 401 } });
		const index = readIndex(outDir);
		const byName = Object.fromEntries(index.reads.map((entry) => [entry.name, entry]));
		expect(byName["network-sysinfo"]).toMatchObject({ status: "recorded", http: 404, startPage: false });
		expect(byName["network-info"]).toMatchObject({ status: "recorded", http: 401 });
		expect(byName["protect-bootstrap"]).toMatchObject({ status: "recorded", http: 200 });
	});

	test("a read that never answers is a failed entry and the run goes on", async () => {
		const { outDir } = await run({ hang: ["/stat/device"], timeoutMs: 50 });
		const index = readIndex(outDir);
		const byName = Object.fromEntries(index.reads.map((entry) => [entry.name, entry]));
		expect(byName["network-devices"]).toMatchObject({ status: "failed", reason: "error TimeoutError" });
		expect(byName["network-status"]).toMatchObject({ status: "recorded" });
	});

	test("an unreadable body is recorded with no fields and no body text", async () => {
		const { outDir } = await run({ unreadable: { "/stat/sysinfo": "not json at all {{{" } });
		const index = readIndex(outDir);
		const byName = Object.fromEntries(index.reads.map((entry) => [entry.name, entry]));
		expect(byName["network-sysinfo"]).toMatchObject({ status: "recorded", http: 200, mediaType: "application/json" });
		expect(byName["network-sysinfo"].fields).toBe(null);
	});

	test("every Network read refused ends the run normally, and the output says nothing in it needs checking for values", async () => {
		const { outDir, logs } = await run({
			refuse: {
				"/proxy/network/api/s/": 404,
				"/proxy/network/api/stat/": 404,
				"/proxy/network/status": 404,
				"/integration/v1/info": 403,
				"/proxy/network/api": 404
			}
		});
		const index = readIndex(outDir);
		expect(index.note).toMatch(/nothing in this output needs checking for values/);
		expect(index.note).toMatch(/look/);
		expect(logs.some((line) => line.includes("every Network read was refused"))).toBe(true);
		// The run ended normally: the Protect reads and the control answer are still there.
		const byName = Object.fromEntries(index.reads.map((entry) => [entry.name, entry]));
		expect(byName["protect-bootstrap"]).toMatchObject({ status: "recorded", http: 200 });
		expect(byName["control-path"]).toMatchObject({ status: "recorded", http: 200 });
	});

	test("a Network read that answers means no such note", async () => {
		const { outDir } = await run();
		const index = readIndex(outDir);
		expect(index.note).toBeUndefined();
	});
});

describe("the login outcome", () => {
	test("a session cookie only", async () => {
		const { outDir } = await run();
		expect(readIndex(outDir).login).toEqual({ sessionCookie: true, tokenInBody: false });
	});

	test("a token in the body only (#39)", async () => {
		const { outDir } = await run({ cookieless: true, tokenInBody: true });
		expect(readIndex(outDir).login).toEqual({ sessionCookie: false, tokenInBody: true });
	});

	test("both — and the token value never appears", async () => {
		const { outDir } = await run({ tokenInBody: true });
		const index = readIndex(outDir);
		expect(index.login).toEqual({ sessionCookie: true, tokenInBody: true });
		expect(readFileSync(join(outDir, "index.json"), "utf8").includes(P.accessToken)).toBe(false);
	});
});

describe("a pin error in the middle of the run", () => {
	test("ends the run with the TlsPinError; index.json is still written", async () => {
		const urls = [];
		const send = async (url) => {
			urls.push(url);
			if (urls.length === 1) return new Response("{}", { status: 200, headers: { "x-csrf-token": "example-csrf-0001" } });
			throw new TlsPinError("TLS_PIN_MISMATCH", "mismatch", { observedPin: "sha256/example" });
		};
		const outDir = join(scratch, "out");
		await expect(
			recorder.recordProtectOnly({
				fetch: send,
				baseUrl: BASE,
				credentials: { username: "example-user", password: "example-password-0001" },
				outDir,
				log() {}
			})
		).rejects.toMatchObject({ name: "TlsPinError", code: "TLS_PIN_MISMATCH" });
		expect(urls).toHaveLength(2);
		const index = readIndex(outDir);
		expect(index.reads).toHaveLength(1);
		expect(index.reads[0]).toMatchObject({ name: "control-path", status: "stopped", reason: "tls pin" });
	});
});

describe("a failed login stops the run before any read", () => {
	test("the error names the status and nothing else was sent", async () => {
		const { fetch, calls } = mockFetch({ failLogin: true });
		await expect(
			recorder.recordProtectOnly({
				fetch,
				baseUrl: BASE,
				site: SITE,
				credentials: { ...CREDENTIALS },
				outDir: join(scratch, "out"),
				log: () => {}
			})
		).rejects.toThrow(/login failed: 403/);
		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({ method: "POST" });
		expect(new URL(calls[0].url).pathname).toBe("/api/auth/login");
	});
});
