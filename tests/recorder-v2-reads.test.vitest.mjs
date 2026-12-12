/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/recorder-v2-reads.test.vitest.mjs
 *	@Date: 2026-12-11T19:26:00-08:00 (1797045960)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T19:36:25-08:00 (1797046585)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The recorder's four reads for the rows that are not ready yet (lib-unifi#49): the v2 devices list, the v2
 * `clients/active` and `clients/history` reads, and the legacy `stat/alluser` read. Driven by a mock fetch; nothing here touches
 * a network. All planted values are documentation values (RFC 2606 / 5737 / 3849 / 7042).
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as recorder from "./recorder.mjs";
import { createScrubber, scrub } from "./helpers/scrub.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "https://192.0.2.1";
const SITE = "example-site";
const CREDENTIALS = { username: "planted-login-user", password: "planted-password-0001", apiKey: null };

/** The four new reads: recorded name, lane pattern and the path the mock sees. */
const NEW_READS = [
	{ name: "legacy-v2-devices", pattern: "v2/api/site/{site}/devices", path: `/proxy/network/v2/api/site/${SITE}/devices` },
	{
		name: "legacy-v2-clients-active",
		pattern: "v2/api/site/{site}/clients/active",
		path: `/proxy/network/v2/api/site/${SITE}/clients/active`
	},
	{
		name: "legacy-v2-clients-history",
		pattern: "v2/api/site/{site}/clients/history",
		path: `/proxy/network/v2/api/site/${SITE}/clients/history`
	},
	{ name: "legacy-clients-alluser", pattern: "api/s/{site}/stat/alluser", path: `/proxy/network/api/s/${SITE}/stat/alluser` }
];

/** Identifiers a v2 answer could carry, planted into every new answer. */
const P = {
	mac: "00:00:5e:00:53:a1",
	mac2: "00:00:5e:00:53:a2",
	bareMac: "00005e0053a3",
	ip: "192.0.2.77",
	ip2: "198.51.100.77",
	host: "planted-host.home.arpa",
	person: "Planted Person Name",
	oui: "Planted Vendor Corp",
	ssid: "Planted-Network-SSID",
	note: "planted note text",
	hex24: "abcdef0123456789abcdef01",
	uuid: "9f8e7d6c-5b4a-4321-8abc-0123456789ab"
};

/** One planted row: every field name the brief lists, with an identifier-shaped value. */
const plantedRow = () => ({
	_id: P.hex24,
	id: P.uuid,
	mac: P.mac,
	ip: P.ip,
	last_ip: P.ip2,
	fixed_ip: P.ip2,
	use_fixedip: true,
	hostname: P.host,
	name: P.person,
	display_name: P.person,
	oui: P.oui,
	essid: P.ssid,
	bssid: P.bareMac,
	ap_mac: P.mac2,
	sw_mac: P.mac2,
	note: P.note,
	local_dns_record: P.host,
	last_seen: "2026-11-28T04:45:30-08:00",
	first_seen: 1795870053,
	fingerprint: { computed_engine: 1, confidence: 60, dev_cat: 9, dev_family: 8, dev_id: 7, dev_vendor: 6, os_name: P.person },
	is_wired: false,
	blocked: false
});
/** The proxied status document (#54 adds its table row; there is none yet) and the sites read the detect.sites row names. */
const STATUS_PATH = "/proxy/network/status";
const SITES_PATH = "/proxy/network/api/stat/sites";
const plantedStatus = () => ({
	meta: { rc: "ok", up: true, server_version: "9.3.43", uuid: P.uuid, hostname: P.host, name: P.person },
	data: []
});
const plantedSite = () => ({
	_id: P.hex24,
	name: "default",
	desc: P.person,
	anonymous_id: P.uuid,
	uuid: P.uuid,
	hostname: P.host,
	version: "9.3.43",
	server_version: "9.3.43",
	role: "admin",
	num_sta: 3
});
const PLANTED_VALUES = Object.values(P).filter((value) => value !== P.hex24 && value !== P.uuid);

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/**
 * A mock fetch: the four new reads answer a planted bare array (v2) or envelope (legacy), `refuse` maps a path fragment to a status,
 * everything else is a 404.
 */
function mockFetch({ refuse = {}, apiKey = false } = {}) {
	const calls = [];
	const fetchMock = async (url, init = {}) => {
		const method = init.method ?? "GET";
		calls.push({ url: String(url), method, init });
		const path = new URL(String(url)).pathname;
		if (method === "POST") {
			return new Response("{}", {
				status: 200,
				headers: { "set-cookie": "TOKEN=planted-session-cookie; path=/; httponly", "x-csrf-token": "planted-csrf-token" }
			});
		}
		for (const [needle, status] of Object.entries(refuse))
			if (path.includes(needle)) return new Response('{"detail":"refused"}', { status });
		if (path === STATUS_PATH) return json(plantedStatus());
		if (path === SITES_PATH) return json({ meta: { rc: "ok" }, data: [plantedSite()] });
		const hit = NEW_READS.find((read) => read.path === path);
		if (hit) return json(path.includes("/v2/") ? [plantedRow()] : { meta: { rc: "ok" }, data: [plantedRow()] });
		if (apiKey && path === "/proxy/network/integration/v1/sites") return json({ data: [] });
		return new Response("not found", { status: 404 });
	};
	return { fetch: fetchMock, calls };
}

let scratch;
beforeEach(() => {
	mkdirSync(join(root, "tmp"), { recursive: true });
	scratch = mkdtempSync(join(root, "tmp", "recorder-v2-reads-"));
});
afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

const run = async (options = {}) => {
	const { fetch, calls } = mockFetch(options);
	const outDir = join(scratch, "out");
	const requests = await recorder.record({
		fetch,
		baseUrl: BASE,
		site: SITE,
		credentials: { ...CREDENTIALS, apiKey: options.apiKey ? "planted-apikey-0001" : null },
		outDir,
		log: () => {}
	});
	return { requests, calls, outDir };
};
const readJson = (outDir, file) => JSON.parse(readFileSync(join(outDir, file), "utf8"));

describe("the recorder's reads for the not-ready v2 rows (#49)", () => {
	test.each(NEW_READS)("$name is one GET on the legacy lane, on its own path, with no query and no body", async ({ pattern, path }) => {
		const { requests, calls } = await run();
		const request = requests.filter((r) => r.pattern === pattern);
		expect(request).toHaveLength(1);
		expect(request[0]).toMatchObject({ method: "GET", lane: "legacy" });
		expect(new URL(request[0].url).pathname).toBe(path);
		expect(new URL(request[0].url).search).toBe("");
		const call = calls.find((c) => new URL(c.url).pathname === path);
		expect(call.method).toBe("GET");
		expect(call.init.body).toBeUndefined();
		// The legacy lane's headers: session cookie and CSRF token, never the API key.
		expect(
			Object.keys(call.init.headers)
				.map((k) => k.toLowerCase())
				.sort()
		).toEqual(["accept", "cookie", "x-csrf-token"]);
	});

	test("the run still sends nothing but GETs and the one login POST", async () => {
		const { calls } = await run();
		expect(calls.filter((c) => c.method !== "GET")).toHaveLength(1);
		expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
		expect(calls.filter((c) => ["PATCH", "PUT", "DELETE"].includes(c.method))).toHaveLength(0);
	});

	test("the reads go out without an API_KEY too (legacy lane), before the official reads are skipped", async () => {
		const { requests, outDir } = await run();
		const patterns = requests.map((r) => r.pattern);
		for (const read of NEW_READS) expect(patterns).toContain(read.pattern);
		const index = readJson(outDir, "index.json");
		expect(index.reads.find((r) => r.name === "official")).toMatchObject({ status: "skipped" });
	});

	test.each(NEW_READS)("$name is written under its own name, as recorded in index.json", async ({ name }) => {
		const { outDir } = await run();
		const written = readJson(outDir, `${name}.json`);
		const rows = Array.isArray(written) ? written : written.data;
		expect(rows).toHaveLength(1);
		const index = readJson(outDir, "index.json");
		expect(index.reads.filter((r) => r.name === name)).toEqual([
			expect.objectContaining({ method: "GET", lane: "legacy", status: "recorded" })
		]);
	});

	test.each(NEW_READS)("$name carries none of the planted identifiers", async ({ name }) => {
		const { outDir } = await run();
		const text = readFileSync(join(outDir, `${name}.json`), "utf8");
		for (const value of PLANTED_VALUES) expect(text.includes(value), `${name} kept ${value}`).toBe(false);
		for (const value of [P.hex24, P.uuid]) expect(text.includes(value), `${name} kept ${value}`).toBe(false);
		// The field names stay, so the shape can be read.
		const rows = JSON.parse(text);
		const row = Array.isArray(rows) ? rows[0] : rows.data[0];
		for (const key of ["mac", "ip", "hostname", "name", "oui", "fingerprint", "last_seen"]) {
			expect(row, `${name} dropped ${key}`).toHaveProperty(key);
		}
	});

	test.each([404, 400, 401, 500])("a %i on every new read is recorded as failed and the run goes on", async (status) => {
		const refuse = Object.fromEntries(NEW_READS.map((read) => [read.path, status]));
		const { requests, outDir } = await run({ refuse });
		const index = readJson(outDir, "index.json");
		for (const read of NEW_READS) {
			expect(
				index.reads.find((r) => r.name === read.name),
				read.name
			).toMatchObject({ status: "failed", reason: `http ${status}` });
		}
		// The run was not cut short: the reads after the new ones (the official skip entry) are still there.
		expect(index.reads.find((r) => r.name === "official")).toMatchObject({ status: "skipped" });
		expect(requests.filter((r) => r.method === "GET").length).toBeGreaterThanOrEqual(NEW_READS.length);
	});

	test("one refused read does not stop the other three", async () => {
		const { outDir } = await run({ refuse: { "/clients/active": 400 } });
		const index = readJson(outDir, "index.json");
		expect(index.reads.find((r) => r.name === "legacy-v2-clients-active")).toMatchObject({ status: "failed", reason: "http 400" });
		for (const name of ["legacy-v2-devices", "legacy-v2-clients-history", "legacy-clients-alluser"]) {
			expect(
				index.reads.find((r) => r.name === name),
				name
			).toMatchObject({ status: "recorded" });
		}
	});
});

describe("the scrubber on the new endpoints (#49)", () => {
	const ENDPOINTS = NEW_READS.map((read) => read.name);

	test.each(ENDPOINTS)("%s: a vendor (oui) string never survives, the key does", (endpoint) => {
		const out = scrub([{ mac: P.mac, oui: P.oui }], createScrubber(), endpoint);
		expect(JSON.stringify(out).includes(P.oui)).toBe(false);
		expect(out[0]).toHaveProperty("oui");
		expect(out[0].mac).toMatch(/^00:00:5e:00:53:/);
		expect(out[0].mac).not.toBe(P.mac);
	});

	test.each(ENDPOINTS)("%s: names, hosts, addresses, notes and timestamps are scrubbed under their v2 field names", (endpoint) => {
		const out = scrub([plantedRow()], createScrubber(), endpoint);
		const text = JSON.stringify(out);
		for (const value of PLANTED_VALUES) expect(text.includes(value), `${endpoint} kept ${value}`).toBe(false);
		expect(out[0].last_seen).toBe("2026-11-28T12:45:30Z");
		expect(out[0].ip).toMatch(/^(192\.0\.2|198\.51\.100|203\.0\.113)\./);
	});

	test.each(ENDPOINTS)("%s: a key the shape does not carry is dropped, numbers included", (endpoint) => {
		const out = scrub([{ mac: P.mac, hostname_unknown: P.host, serialNumber: 987654321, ip_int: 3232235777 }], createScrubber(), endpoint);
		expect(Object.keys(out[0])).toEqual(["mac"]);
	});

	test("the v2 answers may be a bare array or an envelope", () => {
		const bare = scrub([plantedRow()], createScrubber(), "legacy-v2-clients-active");
		const wrapped = scrub({ data: [plantedRow()], totalCount: 1 }, createScrubber(), "legacy-v2-clients-active");
		expect(Array.isArray(bare)).toBe(true);
		expect(wrapped.data).toHaveLength(1);
		expect(wrapped.totalCount).toBe(1);
	});
});

describe("the status document and the sites read, for the version question (#54)", () => {
	test("/status is read once, as a GET through the proxied form, on the legacy lane, with no query", async () => {
		const { requests, calls } = await run();
		const status = requests.filter((r) => r.pattern === "status");
		expect(status).toHaveLength(1);
		expect(status[0]).toMatchObject({ method: "GET", lane: "legacy" });
		expect(new URL(status[0].url).pathname).toBe(STATUS_PATH);
		expect(new URL(status[0].url).search).toBe("");
		const call = calls.find((c) => new URL(c.url).pathname === STATUS_PATH);
		expect(call.method).toBe("GET");
		expect(call.init.body).toBeUndefined();
		expect(calls.filter((c) => c.method !== "GET")).toHaveLength(1);
	});

	test("/status is written as legacy-status.json: scrubbed, and the version fields survive", async () => {
		const { outDir } = await run();
		const written = readJson(outDir, "legacy-status.json");
		const text = JSON.stringify(written);
		for (const value of [P.host, P.person, P.uuid]) expect(text.includes(value), `kept ${value}`).toBe(false);
		expect(written.meta.server_version).toBe("9.3.43");
		expect(written.meta.up).toBe(true);
		expect(written.meta).toHaveProperty("uuid");
		const index = readJson(outDir, "index.json");
		expect(index.reads.find((r) => r.name === "legacy-status")).toMatchObject({ method: "GET", lane: "legacy", status: "recorded" });
	});

	test.each([404, 400, 401, 500])("a %i on /status is recorded as failed and the run goes on", async (status) => {
		const { outDir } = await run({ refuse: { [STATUS_PATH]: status } });
		const index = readJson(outDir, "index.json");
		expect(index.reads.find((r) => r.name === "legacy-status")).toMatchObject({ status: "failed", reason: `http ${status}` });
		expect(index.reads.find((r) => r.name === "legacy-clients-alluser")).toMatchObject({ status: "recorded" });
		expect(index.reads.find((r) => r.name === "official")).toMatchObject({ status: "skipped" });
	});

	test("the sites read (detect.sites: api/stat/sites) keeps version and server_version and scrubs the rest", async () => {
		const { requests, outDir } = await run();
		expect(requests.filter((r) => r.pattern === "api/stat/sites")).toHaveLength(1);
		const written = readJson(outDir, "legacy-sites.json");
		const row = written.data[0];
		expect(row.version).toBe("9.3.43");
		expect(row.server_version).toBe("9.3.43");
		const text = JSON.stringify(written);
		for (const value of [P.host, P.person, P.uuid, P.hex24]) expect(text.includes(value), `kept ${value}`).toBe(false);
		expect(row).toHaveProperty("anonymous_id");
		expect(row).toHaveProperty("uuid");
		expect(row).toHaveProperty("hostname");
	});

	test("status and sites rows: names, descriptions, hostname, uuid and anonymous_id never survive the scrubber", () => {
		const status = scrub(plantedStatus(), createScrubber(), "legacy-status");
		const site = scrub({ data: [plantedSite()] }, createScrubber(), "legacy-sites");
		for (const out of [status, site]) {
			const text = JSON.stringify(out);
			for (const value of [P.host, P.person, P.uuid, P.hex24]) expect(text.includes(value), `kept ${value}`).toBe(false);
		}
	});
});

describe("identifiers under uuid, anonymous_id, oui and the fingerprint never survive, in any value type (#49 r2)", () => {
	const HEX32 = "9F8E7D6C5B4A43218ABC0123456789AB";
	const SHAPES = [HEX32, HEX32.toLowerCase(), "planted-console-uuid-xyz", "anon:PLANTED42", 123456789, "123456789"];
	const wrap = (endpoint, fields) => (endpoint === "legacy-status" ? { meta: { rc: "ok", ...fields }, data: [] } : { data: [fields] });

	test.each(["legacy-status", "legacy-sites"])("%s: uuid and anonymous_id are replaced whatever their shape or type", (endpoint) => {
		for (const shape of SHAPES) {
			for (const key of ["uuid", "anonymous_id"]) {
				const out = scrub(wrap(endpoint, { [key]: shape }), createScrubber(), endpoint);
				const text = JSON.stringify(out);
				expect(text.includes(String(shape)), `${endpoint} kept ${key}=${shape}`).toBe(false);
				expect(text, `${endpoint} dropped ${key}`).toContain(`"${key}"`);
			}
		}
	});

	const CLIENT_ENDPOINTS = ["legacy-v2-clients-active", "legacy-v2-clients-history", "legacy-clients-alluser", "legacy-v2-devices"];
	test.each(CLIENT_ENDPOINTS)("%s: uuid and anonymous_id are replaced whatever their shape or type", (endpoint) => {
		for (const shape of SHAPES) {
			const out = scrub([{ uuid: shape, anonymous_id: shape }], createScrubber(), endpoint);
			expect(JSON.stringify(out).includes(String(shape)), `${endpoint} kept ${shape}`).toBe(false);
		}
	});

	test.each(CLIENT_ENDPOINTS)("%s: fingerprint strings go through the name scrubber, numbers are catalogue ids and stay", (endpoint) => {
		const out = scrub(
			[
				{ fingerprint: "Planted Persons iPhone" },
				{
					fingerprint: {
						dev_vendor: "Planted Vendor",
						dev_family: "Planted Family",
						dev_cat: "Planted Cat",
						computed_engine: "Planted Free",
						os_name: "Planted OS",
						dev_cat_x: "dropped"
					}
				},
				{ fingerprint: { dev_cat: 9, dev_family: 8, computed_engine: 1, confidence: 60, dev_vendor: 6 } }
			],
			createScrubber(),
			endpoint
		);
		const text = JSON.stringify(out);
		for (const planted of ["Planted Persons iPhone", "Planted Vendor", "Planted Family", "Planted Cat", "Planted Free", "Planted OS"]) {
			expect(text.includes(planted), `${endpoint} kept ${planted}`).toBe(false);
		}
		expect(out[2].fingerprint).toMatchObject({ dev_cat: 9, dev_family: 8, computed_engine: 1, confidence: 60, dev_vendor: 6 });
	});

	test.each(CLIENT_ENDPOINTS)("%s: a numeric oui is replaced, the key stays", (endpoint) => {
		const out = scrub([{ oui: 1234567, mac: P.mac }], createScrubber(), endpoint);
		expect(JSON.stringify(out).includes("1234567")).toBe(false);
		expect(out[0]).toHaveProperty("oui");
	});

	test.each(CLIENT_ENDPOINTS)("%s: every kept key is replaced when its value is not of the shape the key carries", (endpoint) => {
		const out = scrub(
			[
				{
					_id: "planted-client-id",
					id: "plantedmac-ish",
					site_id: "planted-site",
					network_id: "planted-net",
					user_id: "planted-user",
					last_connection_network_id: "planted-lastnet",
					mac: "AABB.CCDD.EEFF",
					ap_mac: "planted ap",
					ip: "planted host.home.arpa",
					last_ip: "planted-last",
					fixed_ip: "planted fixed",
					type: "planted laptop",
					status: "planted box online",
					state: "planted state",
					version: "planted host",
					displayable_version: "planted v",
					channel: "planted chan",
					sw_port: "planted port",
					uptime: "planted up",
					first_seen: "planted fs",
					last_seen: "planted lastseen text",
					blocked: "planted blk",
					is_guest: "Planted Guest",
					is_wired: "planted wired",
					noted: "planted noted",
					use_fixedip: "planted fixedip",
					local_dns_record_enabled: "planted dnsflag"
				}
			],
			createScrubber(),
			endpoint
		);
		const text = JSON.stringify(out);
		for (const planted of [
			"planted-client-id",
			"plantedmac-ish",
			"planted-site",
			"planted-net",
			"planted-user",
			"planted-lastnet",
			"AABB.CCDD.EEFF",
			"planted ap",
			"planted host",
			"planted-last",
			"planted fixed",
			"planted laptop",
			"planted box",
			"planted state",
			"planted v",
			"planted chan",
			"planted port",
			"planted up",
			"planted fs",
			"planted lastseen",
			"planted blk",
			"Planted Guest",
			"planted wired",
			"planted noted",
			"planted fixedip",
			"planted dnsflag"
		]) {
			expect(text.includes(planted), `${endpoint} kept ${planted}`).toBe(false);
		}
	});

	test.each(CLIENT_ENDPOINTS)("%s: real-shaped values for those keys are kept", (endpoint) => {
		const row = {
			type: "WIRED",
			status: "ONLINE",
			version: "9.3.43",
			channel: 36,
			sw_port: 4,
			uptime: 86400,
			first_seen: 1795870053,
			last_seen: "2026-11-28T04:45:30-08:00",
			blocked: false,
			is_guest: false,
			is_wired: true,
			use_fixedip: true,
			fixed_ip: "192.0.2.10",
			_id: "abcdef0123456789abcdef01"
		};
		const out = scrub([row], createScrubber(), endpoint)[0];
		expect(out).toMatchObject({
			type: "WIRED",
			status: "ONLINE",
			channel: 36,
			blocked: false,
			is_wired: true,
			use_fixedip: true,
			last_seen: "2026-11-28T12:45:30Z"
		});
		if (endpoint === "legacy-v2-devices") expect(out.version).toBe("9.3.43");
		expect(out.fixed_ip).toMatch(/^(192\.0\.2|198\.51\.100|203\.0\.113)\./);
		expect(out._id).not.toBe(row._id);
	});
});

describe("a read that never answers stops at a timeout and the run goes on (#49 r2)", () => {
	test("a fetch that never resolves is recorded as an error and the later reads still go out", async () => {
		const calls = [];
		const hang = `/proxy/network/v2/api/site/${SITE}/clients/active`;
		const send = (url, init = {}) => {
			calls.push(new URL(String(url)).pathname);
			if ((init.method ?? "GET") === "POST") {
				return Promise.resolve(new Response("{}", { status: 200, headers: { "x-csrf-token": "planted-csrf-token" } }));
			}
			if (new URL(String(url)).pathname === hang) return new Promise(() => {});
			return Promise.resolve(new Response("not found", { status: 404 }));
		};
		const outDir = join(scratch, "out");
		await recorder.record({
			fetch: send,
			baseUrl: BASE,
			site: SITE,
			credentials: { ...CREDENTIALS },
			outDir,
			timeoutMs: 50,
			log: () => {}
		});
		const index = readJson(outDir, "index.json");
		expect(index.reads.find((r) => r.name === "legacy-v2-clients-active")).toMatchObject({
			status: "failed",
			reason: "error TimeoutError"
		});
		expect(calls).toContain(`/proxy/network/api/s/${SITE}/stat/alluser`);
		expect(index.reads.find((r) => r.name === "legacy-status")).toMatchObject({ status: "failed", reason: "http 404" });
	});
});
