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
 * `throwing` and `hang` list path fragments, `unreadable` maps one to a body that is not JSON, and `stallBody` lists fragments whose
 * answer's headers arrive but whose body never does (lib-unifi#69 M1).
 */
function mockFetch({
	refuse = {},
	throwing = [],
	hang = [],
	unreadable = {},
	stallBody = [],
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
			if (stallBody.some((needle) => path.includes(needle))) return stalledResponse();
			const headers = {};
			if (!cookieless) headers["set-cookie"] = `TOKEN=${P.cookie}; path=/; httponly`;
			headers["x-csrf-token"] = P.csrf;
			return new Response(tokenInBody ? JSON.stringify({ access_token: P.accessToken }) : "{}", { status: 200, headers });
		}
		for (const [needle, status] of Object.entries(refuse))
			if (path.includes(needle)) return new Response('{"detail":"refused"}', { status });
		if (throwing.some((needle) => path.includes(needle))) throw new TypeError(`boom ${P.host} ${P.ip}`);
		if (hang.some((needle) => path.includes(needle))) return new Promise(() => {});
		if (stallBody.some((needle) => path.includes(needle))) return stalledResponse();
		for (const [needle, body] of Object.entries(unreadable))
			if (path.includes(needle)) return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
		return answer(path);
	};
	return { fetch: fetchMock, calls };
}

/** A 200 whose headers arrive and whose body never does: one byte, then the stream stays open (lib-unifi#69 M1). */
function stalledResponse() {
	return new Response(
		new ReadableStream({
			start(controller) {
				controller.enqueue(new TextEncoder().encode("{"));
			}
		}),
		{ status: 200, headers: { "content-type": "application/json" } }
	);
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

	test("the plan asks every read first without a login, then the login, then with the session (lib-unifi#69 S4)", async () => {
		const { requests, calls, outDir } = await run();
		const nonGet = requests.filter((request) => request.method !== "GET");
		expect(nonGet).toHaveLength(1);
		expect(nonGet[0]).toMatchObject({ method: "POST", pattern: "/api/auth/login", lane: "login" });
		// The login is the tenth request: nine without-login asks go first — the comparison with the session asks is the point.
		expect(requests[9]).toBe(nonGet[0]);
		expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
		const gets = requests.filter((request) => request.method === "GET");
		expect(gets).toHaveLength(19); // 9 without a login + 9 with the session + 1 with the API key
		// The first nine are the without-login asks, in the frozen list's order.
		expect(gets.slice(0, 9).map((request) => request.pattern)).toEqual(recorder.PROTECT_READS.map((read) => read.path));
		const names = gets.map((request) => request.pattern);
		for (const read of recorder.PROTECT_READS) expect(names, read.name).toContain(read.path);
		expect(names.filter((path) => path === "/proxy/network/integration/v1/info")).toHaveLength(3); // without login, session, key
		// What actually went out is exactly the returned list, nothing more.
		expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual(requests.map((request) => `${request.method} ${request.url}`));
		const index = readIndex(outDir);
		expect(index.asked["no-login"]).toEqual(recorder.PROTECT_READS.map((read) => read.name));
		// The budget is post-login only, so nothing is ever left out.
		expect(index.asked).not.toHaveProperty("leftOut");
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
		const withSession = calls.filter((call) => call.method === "GET" && call.init.headers?.Cookie);
		expect(withSession.length).toBe(9);
		for (const call of withSession) {
			expect(keysOf(call), call.url).toEqual(["accept", "cookie", "x-csrf-token"]);
			expect(call.init.headers.Cookie).toBe(`TOKEN=${P.cookie}`);
		}
		// The without-login asks carry none of the three.
		const withoutLogin = calls.filter((call) => call.method === "GET" && !call.init.headers?.Cookie && !call.init.headers?.["X-API-KEY"]);
		expect(withoutLogin.length).toBe(9);
		for (const call of withoutLogin) expect(keysOf(call), call.url).toEqual(["accept"]);
	});

	test("the frozen list is frozen (lib-unifi#69 S2)", () => {
		expect(Object.isFrozen(recorder.PROTECT_READS)).toBe(true);
		for (const read of recorder.PROTECT_READS) expect(Object.isFrozen(read), read.name).toBe(true);
		expect(Object.isFrozen(recorder.PROTECT_LOGIN)).toBe(true);
	});

	test("every request is sent with redirect: manual (lib-unifi#69)", async () => {
		const { calls } = await run();
		expect(calls.length).toBeGreaterThan(0);
		for (const call of calls) expect(call.init.redirect, call.url).toBe("manual");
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
		expect(first.response.status).toBe(200);
		await expect(ask("login", { method: "POST" })).rejects.toThrow(/once/);
		expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
		expect(calls).toHaveLength(1);
	});

	test("a session or key ask before the login throws with nothing sent (lib-unifi#69)", async () => {
		const { fetch, calls } = mockFetch();
		const ask = recorder.protectSender({ fetch, baseUrl: BASE, site: SITE, credentials: { ...CREDENTIALS } });
		await expect(ask("network-sysinfo", { variant: "session" })).rejects.toThrow(/after the login/);
		await expect(ask("network-info", { variant: "key" })).rejects.toThrow(/after the login/);
		expect(calls).toHaveLength(0);
		// A without-login ask before the login is the point of the pre-login plan.
		await ask("network-sysinfo", { variant: "no-login" });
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

	test("a without-login ask carries neither the cookie, the CSRF token nor the API key (lib-unifi#69 r2 S-d)", async () => {
		const { fetch, calls } = mockFetch();
		const ask = recorder.protectSender({ fetch, baseUrl: BASE, site: SITE, credentials: { ...CREDENTIALS } });
		await ask("network-sysinfo", { variant: "no-login" });
		// Before the login, the same read is asked without a login once per run.
		await expect(ask("network-sysinfo", { variant: "no-login" })).rejects.toThrow(/once per run/);
		await ask("login", { method: "POST" });
		const noLogin = calls.filter((call) => call.method === "GET");
		expect(noLogin).toHaveLength(1);
		expect(
			Object.keys(noLogin[0].init.headers)
				.map((key) => key.toLowerCase())
				.sort()
		).toEqual(["accept"]);
		// Once the login is sent, a without-login ask is refused — the first ask of a read or a repeat alike.
		await expect(ask("protect-bootstrap", { variant: "no-login" })).rejects.toThrow(/before the login/);
		await expect(ask("network-sysinfo", { variant: "no-login" })).rejects.toThrow(/before the login/);
		expect(calls.filter((call) => call.method === "GET")).toHaveLength(1);
	});
});

describe("what the run writes", () => {
	test("index.json carries the mode, the version, the role, the login outcome and the files — and no marker value anywhere", async () => {
		const { outDir, logs } = await run();
		const index = readIndex(outDir);
		expect(index.mode).toBe("protect-only");
		expect(index.network.version).toBe("9.3.43");
		expect(index.role).toBe("admin");
		expect(index.login).toEqual({ cookie: true, token: false });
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
			media: "text/html",
			matches: { start: true, control: true }
		});
		expect(byName["control-path"].fields).toBe(null);
		expect(byName["network-api"]).toMatchObject({ status: "recorded", http: 200, matches: { start: true, control: true } });
		// The Network reads answer JSON; their field names and types are written, their values are not.
		expect(byName["network-sysinfo"]).toMatchObject({
			status: "recorded",
			http: 200,
			media: "application/json",
			matches: { start: false, control: false }
		});
		expect(byName["network-sysinfo"].fields).toEqual([{ version: "9.3.43", hostname: "string", name: "string", serial: "string" }]);
		// The possible name maps go to the index's top-level `check` list only: no per-entry copy (lib-unifi#69 r3).
		for (const entry of index.reads) expect(entry).not.toHaveProperty("check");
		// The sites read answers a {meta, data} envelope: under R1 a whole envelope collapses, with every distinct child shape
		// under {key} (lib-unifi#69 r3 S2-c) — the envelope keeps its data shape, and no key of it is shown.
		expect(byName["network-sites"].fields).toEqual({
			// The row's own `_id` is a data key, so it is replaced inside the row's shape too; two distinct child shapes are marked.
			"{key}": { "{shapes}": [{ rc: "string" }, [{ desc: "string", name: "string", role: "string", "{key}": "string" }]] }
		});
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

	test("the possible name maps are listed in check by their path into reads (lib-unifi#69 r2 S-a)", async () => {
		const { outDir } = await run();
		const index = readIndex(outDir);
		// The bootstrap's name-keyed primitive maps: their paths, with the entry's index in `reads`, for the owner's hand check.
		expect(index.check.filter((path) => path.includes("users.{key}"))).toEqual([
			"reads[8].fields.users.{key}",
			"reads[18].fields.users.{key}"
		]);
		expect(index.check).toContain("reads[8].fields.macTable.{key}");
		expect(index.check).toContain("reads[18].fields.macTable.{key}");
	});

	test("a session control-path ask that throws leaves the session comparison off (lib-unifi#69 r2 N-c)", async () => {
		let n = 0;
		const send = async (url, init = {}) => {
			n++;
			const path = new URL(String(url)).pathname;
			if ((init.method ?? "GET") === "POST" && path === "/api/auth/login")
				return new Response("{}", { status: 200, headers: { "set-cookie": `TOKEN=${P.cookie}; path=/`, "x-csrf-token": P.csrf } });
			// The session control-path ask (the 11th request) throws; every other read answers.
			if (n === 11) throw new TypeError(`boom ${P.host}`);
			return answer(path);
		};
		const outDir = join(scratch, "out");
		await recorder.recordProtectOnly({ fetch: send, baseUrl: BASE, site: SITE, credentials: { ...CREDENTIALS }, outDir, log: () => {} });
		const byName = Object.fromEntries(readIndex(outDir).reads.map((entry) => [entry.name, entry]));
		// The no-login pass compared against the without-login control text; the session pass must not compare against it.
		expect(byName["control-path"].status).toBe("failed");
		expect(byName["network-api"].matches).toEqual({ start: true, control: null });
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
		expect(byName["network-sysinfo"]).toMatchObject({ status: "recorded", http: 404, matches: { start: false } });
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
		expect(byName["network-sysinfo"]).toMatchObject({ status: "recorded", http: 200, media: "application/json" });
		expect(byName["network-sysinfo"].fields).toBe(null);
	});

	test("every Network read refused ends the run normally, and the note asks the owner to look at the bootstrap's field names", async () => {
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
		// The values are absent, but the Protect bootstrap's field names still need the owner's look (lib-unifi#69 r2 S-b).
		expect(index.note).toMatch(/no answer values are in this output/);
		expect(index.note).toMatch(/field names still need the owner's look/);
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

	test("a start-page answer counts as refused for the note (lib-unifi#69 S3)", async () => {
		// `/proxy/network/api` keeps answering the UniFi OS start page; every other Network read is refused. The note says every
		// Network read was refused anyway — a start page is not a Network answer.
		const { outDir } = await run({
			refuse: { "/proxy/network/api/s/": 404, "/proxy/network/api/stat/": 404, "/proxy/network/status": 404, "/integration/v1/info": 403 }
		});
		const index = readIndex(outDir);
		// The S-b note: no answer values, and the Protect bootstrap's field names still need the owner's look.
		expect(index.note).toMatch(/no answer values are in this output/);
		expect(index.note).toMatch(/field names still need the owner's look/);
	});
});

describe("a stalled body cannot hang the run (lib-unifi#69 M1)", () => {
	test("a read whose body stalls after the headers ends within the timeout, and the run goes on", async () => {
		const started = Date.now();
		const { outDir } = await run({ stallBody: ["/stat/device"], timeoutMs: 100 });
		expect(Date.now() - started).toBeLessThan(5000);
		const index = readIndex(outDir);
		const devices = index.reads.filter((entry) => entry.name === "network-devices");
		expect(devices.some((entry) => entry.status === "failed" && entry.reason === "error TimeoutError")).toBe(true);
		// The reads after the stalled one still ran.
		const byName = Object.fromEntries(index.reads.map((entry) => [entry.name, entry]));
		expect(byName["protect-bootstrap"]).toMatchObject({ status: "recorded" });
	});

	test("a login whose body stalls ends the run with the timeout, and index.json is still written", async () => {
		const started = Date.now();
		const { fetch, calls } = mockFetch({ stallBody: ["/api/auth/login"] });
		await expect(
			recorder.recordProtectOnly({
				fetch,
				baseUrl: BASE,
				site: SITE,
				credentials: { ...CREDENTIALS },
				outDir: join(scratch, "out"),
				log: () => {},
				timeoutMs: 100
			})
		).rejects.toMatchObject({ name: "TimeoutError" });
		expect(Date.now() - started).toBeLessThan(5000);
		// The nine without-login asks went out first; the stalled login is the tenth request and the run stopped there.
		expect(calls).toHaveLength(10);
		expect(calls[9]).toMatchObject({ method: "POST" });
		expect(new URL(calls[9].url).pathname).toBe("/api/auth/login");
		expect(readIndex(join(scratch, "out")).mode).toBe("protect-only");
	});
});

describe("the base URL is an origin, nothing more (lib-unifi#69 N1)", () => {
	test.each([
		["a path", "https://192.0.2.1/manage"],
		["a query", `${BASE}/?x=1`],
		["a fragment", `${BASE}/#x`]
	])("%s in BASE_URL is refused before anything is sent", async (_name, baseUrl) => {
		const { fetch, calls } = mockFetch();
		await expect(
			recorder.recordProtectOnly({
				fetch,
				baseUrl,
				site: SITE,
				credentials: { ...CREDENTIALS },
				outDir: join(scratch, "out"),
				log: () => {}
			})
		).rejects.toThrow(/^BASE_URL is not a valid http\(s\) URL/);
		expect(calls).toHaveLength(0);
	});

	test("a trailing slash is accepted and the request goes to the origin", async () => {
		const { fetch, calls } = mockFetch();
		const ask = recorder.protectSender({ fetch, baseUrl: `${BASE}/`, site: SITE, credentials: { ...CREDENTIALS } });
		await ask("network-api", { variant: "no-login" });
		expect(new URL(calls[0].url).origin).toBe(BASE);
	});
});

describe("the login outcome", () => {
	test("a session cookie only", async () => {
		const { outDir } = await run();
		expect(readIndex(outDir).login).toEqual({ cookie: true, token: false });
	});

	test("a token in the body only (#39)", async () => {
		const { outDir } = await run({ cookieless: true, tokenInBody: true });
		expect(readIndex(outDir).login).toEqual({ cookie: false, token: true });
	});

	test("both — and the token value never appears", async () => {
		const { outDir } = await run({ tokenInBody: true });
		const index = readIndex(outDir);
		expect(index.login).toEqual({ cookie: true, token: true });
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
		// The without-login asks go first now, so the mismatch hits on the second no-login ask.
		expect(urls).toHaveLength(2);
		const index = readIndex(outDir);
		expect(index.reads).toHaveLength(2);
		expect(index.reads[0]).toMatchObject({ name: "control-path", status: "recorded" });
		expect(index.reads[1]).toMatchObject({ name: "network-api", status: "stopped", reason: "tls pin" });
		// asked lists what was actually sent — the two no-login asks the run got through, not the whole plan (lib-unifi#69 r3).
		expect(index.asked["no-login"]).toEqual(["control-path", "network-api"]);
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
		// The nine without-login asks went out first (they need no login); the failed login is the tenth request, and nothing after it.
		expect(calls).toHaveLength(10);
		expect(calls[9]).toMatchObject({ method: "POST" });
		expect(new URL(calls[9].url).pathname).toBe("/api/auth/login");
		for (const call of calls.slice(0, 9)) expect(call.init.headers?.Cookie, call.url).toBeUndefined();
	});
});
