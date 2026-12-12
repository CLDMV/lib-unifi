/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/recorder-requests.test.vitest.mjs
 *	@Date: 2026-12-09T20:31:00-08:00 (1796877060)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T20:35:47-08:00 (1796877347)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The fixture recorder's request list (tests/recorder.mjs `record()`), driven by a mock fetch. Nothing here
 * touches a network: the recorder is handed a fake `fetch` and an output directory under the repo's gitignored `tmp/`.
 *
 * The recorder is the maintainer's tool: it may send GETs plus the one login POST and nothing else, every read must be one
 * the reads table names, and every identifier a controller could answer with must be gone from the files it writes.
 * All planted values below are documentation values (RFC 2606 / 5737 / 3849 / 7042); they only have to be recognisable.
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as recorder from "./recorder.mjs";
import { createScrubber, scrub } from "./helpers/scrub.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "https://192.0.2.1";
const SITE = "example-site";
const CREDENTIALS = { username: "planted-login-user", password: "planted-password-0001", apiKey: "planted-apikey-0001" };

/** The identifiers a controller could answer with, planted into every response. */
const P = {
	mac: "00:00:5e:00:53:a1",
	mac2: "00:00:5e:00:53:a2",
	bareMac: "00005e0053a3",
	ip: "192.0.2.77",
	ip2: "198.51.100.77",
	ipv6: "2001:db8:aaaa:bbbb::77",
	host: "planted-host.home.arpa",
	target: "planted-target.lan.home.arpa",
	email: "planted.person@example.com",
	person: "Planted Person Name",
	siteDesc: "Planted Site Description",
	token: "planted-token-0001",
	serial: "PLANTED-SERIAL-9",
	hex24: "abcdef0123456789abcdef01",
	uuid: "9f8e7d6c-5b4a-4321-8abc-0123456789ab",
	uuid2: "9f8e7d6c-5b4a-4321-8abc-0123456789ac"
};
const PLANTED_VALUES = Object.values(P);
const SECRETS = [CREDENTIALS.password, CREDENTIALS.apiKey, "planted-session-cookie", "planted-csrf-token"];

/** The reads the recorder is allowed to send (mirrors scratch FINDINGS.md): method + pattern, per lane. {site} and {siteId} are the run's. */
const LEGACY_PATTERNS = [
	"api/s/{site}/stat/sysinfo",
	"api/stat/sites",
	"api/s/{site}/stat/device",
	"api/s/{site}/stat/device/{mac}",
	"api/s/{site}/stat/sta",
	"api/s/{site}/rest/user",
	"api/s/{site}/rest/networkconf",
	"api/s/{site}/rest/portconf",
	"v2/api/site/{site}/static-dns",
	"api/s/{site}/rest/static-dns",
	"v2/api/site/{site}/radius/users",
	"v2/api/site/{site}/user",
	"v2/api/site/{site}/user/{id}",
	"api/s/{site}/rest/admin",
	"api/stat/admin",
	"api/bootstrap",
	"v2/api/site/{site}/devices",
	"v2/api/site/{site}/device",
	"v2/api/site/{site}/clients/active",
	"v2/api/site/{site}/clients/history",
	"api/s/{site}/stat/alluser",
	"status"
];
/** The policy ordering is read with a zone pair (lib-unifi#56); the pattern shows placeholders, never ids. */
const ORDERING_PATTERN =
	"sites/{siteId}/firewall/policies/ordering?sourceFirewallZoneId={sourceZoneId}&destinationFirewallZoneId={destinationZoneId}";
const OFFICIAL_TOP_PATTERNS = ["info", "sites", "pending-devices", "dpi/applications", "dpi/categories", "countries"];
const OFFICIAL_SITE_PATTERNS = [
	"sites/{siteId}/networks",
	"sites/{siteId}/networks/{id}",
	"sites/{siteId}/clients",
	"sites/{siteId}/clients/{id}",
	"sites/{siteId}/devices",
	"sites/{siteId}/devices/{id}",
	"sites/{siteId}/devices/{id}/statistics/latest",
	"sites/{siteId}/device-tags",
	"sites/{siteId}/dns/policies",
	"sites/{siteId}/firewall/policies",
	ORDERING_PATTERN,
	"sites/{siteId}/firewall/zones",
	"sites/{siteId}/acl-rules",
	"sites/{siteId}/acl-rules/ordering",
	"sites/{siteId}/traffic-matching-lists",
	"sites/{siteId}/wifi/broadcasts",
	"sites/{siteId}/wifi/broadcasts/{id}",
	"sites/{siteId}/radius/profiles",
	"sites/{siteId}/hotspot/vouchers",
	"sites/{siteId}/switching/lags",
	"sites/{siteId}/switching/lags/{id}",
	"sites/{siteId}/switching/switch-stacks",
	"sites/{siteId}/switching/switch-stacks/{id}",
	"sites/{siteId}/switching/mc-lag-domains",
	"sites/{siteId}/switching/mc-lag-domains/{id}",
	"sites/{siteId}/vpn/servers",
	"sites/{siteId}/vpn/site-to-site-tunnels",
	"sites/{siteId}/wans"
];
const ALLOWED_PATTERNS = new Set([
	...LEGACY_PATTERNS.map((p) => `legacy:${p}`),
	...OFFICIAL_TOP_PATTERNS.map((p) => `official:${p}`),
	...OFFICIAL_SITE_PATTERNS.map((p) => `official:${p}`)
]);

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** One official row carrying every kind of identifier. */
const officialRow = (id) => ({
	id,
	name: P.person,
	macAddress: P.mac,
	ipAddress: P.ip,
	hostname: P.host,
	serialNumber: P.serial,
	apiToken: P.token,
	deviceId: P.uuid2,
	type: "GATEWAY",
	state: "ONLINE",
	enabled: true
});
const page = (rows) => ({ offset: 0, limit: 25, count: rows.length, totalCount: rows.length, data: rows });

/** The planted answer for one request path (after `{base}`), or null for "not found". */
function answer(path, { overrides = {} } = {}) {
	for (const [needle, body] of Object.entries(overrides)) if (path.includes(needle)) return body;
	const rest = path.replace("/proxy/network/", "");
	const env = (rows) => ({ meta: { rc: "ok" }, data: rows });
	const legacyAdmin = {
		_id: P.hex24,
		name: P.person,
		email: P.email,
		role: "admin",
		is_super: true,
		isSuper: true,
		x_shadow: P.token,
		last_ip: P.ip,
		last_site_name: P.siteDesc
	};
	const dnsRows = [
		{ _id: P.hex24, enabled: true, key: P.host, record_type: "forward", value: P.ip, ttl: 300, comment: P.person },
		{ _id: P.uuid, enabled: true, key: P.target, record_type: "CNAME", value: P.host, ttl: 60, priority: 10, weight: 5, port: 53 },
		{ _id: P.hex24.replace("a", "b"), enabled: false, key: `www.${P.host}`, record_type: "A", value: P.ip2 }
	];
	if (rest === "api/s/example-site/stat/sysinfo") {
		return env([
			{
				version: "9.3.43",
				build: "atag_9.3.43_00000",
				hostname: P.host,
				name: P.person,
				ubnt_device_type: "UDMPRO",
				update_available: false,
				anonymous_controller_id: P.uuid,
				device_id: P.hex24,
				x_serial: P.serial
			}
		]);
	}
	if (rest === "api/stat/sites") return env([{ _id: P.hex24, name: "default", desc: P.siteDesc, attr_hidden_id: P.uuid }]);
	if (rest === "api/s/example-site/stat/device") {
		return env([
			{
				_id: P.hex24,
				mac: P.mac,
				ip: P.ip,
				name: P.person,
				type: "udm",
				model: "UDMPRO",
				serial: P.serial,
				x_authkey: P.token,
				config_network: {
					type: "static",
					ip: P.ip,
					netmask: "255.255.255.0",
					gateway: P.ip2,
					dns1: P.ip2,
					dns2: P.ipv6,
					dnssuffix: P.host,
					bonding_enabled: false
				},
				wan1: { ip: P.ip2, mac: P.mac2 },
				network_table: [{ ip_subnet: `${P.ip}/24`, name: P.person }]
			}
		]);
	}
	if (rest.startsWith("api/s/example-site/stat/device/")) {
		return env([
			{
				_id: P.hex24,
				mac: P.mac,
				ip: P.ip,
				name: P.person,
				type: "udm",
				serial: P.serial,
				config_network: { type: "dhcp", ip: P.ip2 },
				port_table: [{ port_idx: 1, name: P.person, mac: P.mac2 }]
			}
		]);
	}
	if (rest === "api/s/example-site/stat/sta")
		return env([
			{
				_id: P.hex24,
				mac: P.bareMac,
				ip: P.ip,
				hostname: P.host,
				fixed_ip: P.ip2,
				use_fixedip: true,
				network: P.person,
				last_seen_by_uap: P.mac2
			}
		]);
	if (rest === "api/s/example-site/rest/user")
		return env([
			{
				_id: P.hex24,
				mac: P.mac2,
				name: P.person,
				hostname: P.host,
				fixed_ip: P.ip,
				use_fixedip: true,
				local_dns_record: P.host,
				note: P.person
			}
		]);
	if (rest === "api/s/example-site/rest/networkconf") {
		return env([
			{
				_id: P.hex24,
				name: P.person,
				purpose: "corporate",
				ip_subnet: `${P.ip}/24`,
				ipaddr_subnet: `${P.ip2}/24`,
				networkgroup: "LAN",
				is_nat: true,
				dhcpd_gateway: P.ip,
				domain_name: P.host,
				vlan: 20,
				x_wan_password: P.token,
				wan_ip: P.ip2
			}
		]);
	}
	if (rest === "api/s/example-site/rest/portconf") return env([{ _id: P.hex24, name: P.person, poe_mode: "auto", x_secret: P.token }]);
	if (rest === "v2/api/site/example-site/static-dns" || rest === "api/s/example-site/rest/static-dns")
		return rest.startsWith("v2/") ? dnsRows : env(dnsRows);
	if (rest === "v2/api/site/example-site/radius/users") return [{ _id: P.hex24, name: P.person, x_password: P.token, vlan: 10 }];
	if (rest === "v2/api/site/example-site/user") return [legacyAdmin];
	if (rest.startsWith("v2/api/site/example-site/user/")) return legacyAdmin;
	if (rest === "api/s/example-site/rest/admin" || rest === "api/stat/admin") return env([legacyAdmin]);
	if (rest === "api/bootstrap") return null;
	// official lane
	if (path === "/proxy/network/integration/v1/info") return { applicationVersion: "9.3.43", apiKey: P.token, hostname: P.host };
	if (path === "/proxy/network/integration/v1/sites") return page([{ id: P.uuid, internalReference: SITE, name: P.person }]);
	if (/\/statistics\/latest$/.test(path))
		return {
			cpuUtilizationPct: 8.5,
			memoryUtilizationPct: 42.1,
			uptimeSec: 864000,
			lastHeartbeatAt: "2026-11-28T00:00:00Z",
			uplink: { rxRateBps: 1200, txRateBps: 340, ip: P.ip },
			interfaces: { radios: [{ frequencyGHz: 5, txRetriesPct: 1.2, mac: P.mac }] },
			macAddress: P.mac,
			serialNumber: P.serial
		};
	if (/firewall\/policies\/ordering$/.test(path))
		return { orderedFirewallPolicyIds: { beforeSystemDefined: [P.uuid], afterSystemDefined: [P.uuid2] }, owner: P.person };
	if (/acl-rules\/ordering$/.test(path)) return { orderedAclRuleIds: [P.uuid, P.uuid2], owner: P.person };
	if (/\/(networks|clients|devices|switching\/lags|switching\/switch-stacks|switching\/mc-lag-domains|wifi\/broadcasts)\/[^/]+$/.test(path))
		return officialRow(P.uuid);
	if (path.includes("/integration/v1/")) return page([officialRow(P.uuid)]);
	return null;
}

/**
 * A mock fetch: answers from `answer()`, keeps every call, and sends nothing anywhere.
 * @param {{ overrides?: Record<string, any>, failing?: string[], throwing?: string[] }} [options]
 */
function mockFetch(options = {}) {
	const calls = [];
	const fetchMock = async (url, init = {}) => {
		const method = init.method ?? "GET";
		calls.push({ url: String(url), method, init });
		const path = new URL(String(url)).pathname;
		if (method === "POST" && path === "/api/auth/login") {
			return new Response("{}", {
				status: 200,
				headers: { "set-cookie": "TOKEN=planted-session-cookie; path=/; httponly", "x-csrf-token": "planted-csrf-token" }
			});
		}
		if (options.throwing?.some((needle) => path.includes(needle))) throw new TypeError(`boom ${P.host} ${P.ip}`);
		if (options.failing?.some((needle) => path.includes(needle))) return new Response(`{"detail":"${P.person}"}`, { status: 500 });
		const body = answer(path, options);
		if (body === null) return new Response(`Cannot GET ${path}`, { status: 404 });
		return json(body);
	};
	return { fetch: fetchMock, calls };
}

let scratch;
beforeEach(() => {
	mkdirSync(join(root, "tmp"), { recursive: true });
	scratch = mkdtempSync(join(root, "tmp", "recorder-requests-"));
});
afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

const run = async (options = {}) => {
	const { fetch, calls } = mockFetch(options);
	const outDir = join(scratch, "out");
	const logs = [];
	const requests = await recorder.record({
		fetch,
		baseUrl: BASE,
		site: SITE,
		credentials: { ...CREDENTIALS },
		outDir,
		log: (line) => logs.push(line)
	});
	return { requests, calls, outDir, logs };
};
const readOutput = (outDir) => {
	const files = readdirSync(outDir);
	return { files, text: files.map((f) => readFileSync(join(outDir, f), "utf8")).join("\n") };
};

describe("the recorder's request list", () => {
	test("exports record() and returns the request list", async () => {
		const { requests } = await run();
		expect(Array.isArray(requests)).toBe(true);
		expect(requests.length).toBeGreaterThan(20);
		for (const request of requests) expect(Object.keys(request).sort()).toEqual(["lane", "method", "pattern", "url"]);
	});

	test("(a) nothing but GETs, plus the single login POST", async () => {
		const { requests, calls } = await run();
		const nonGet = requests.filter((r) => r.method !== "GET");
		expect(nonGet).toHaveLength(1);
		expect(nonGet[0]).toMatchObject({ method: "POST", pattern: "api/auth/login", lane: "login" });
		expect(new URL(nonGet[0].url).pathname).toBe("/api/auth/login");
		// The list is what actually went over the (mock) wire, nothing more and nothing less.
		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(requests.map((r) => `${r.method} ${r.url}`));
		for (const call of calls.filter((c) => c.method === "GET")) {
			expect(call.init.body, call.url).toBeUndefined();
			expect(call.init.redirect, call.url).toBe("manual");
		}
		expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
	});

	test("(b) every read is one the reads table names, on the lane's own prefix; only the policy ordering carries a query", async () => {
		const { requests } = await run();
		for (const request of requests.filter((r) => r.method === "GET")) {
			expect(ALLOWED_PATTERNS.has(`${request.lane}:${request.pattern}`), `${request.lane}:${request.pattern}`).toBe(true);
			const url = new URL(request.url);
			expect(url.origin).toBe(BASE);
			// The mock's zones read answers one zone, so the pair is that zone twice.
			expect(url.search).toBe(
				request.pattern === ORDERING_PATTERN ? `?sourceFirewallZoneId=${P.uuid}&destinationFirewallZoneId=${P.uuid}` : ""
			);
			// The Protect bootstrap is the one legacy read that is served by the Protect application (lib-unifi#57).
			const legacyPrefix = request.pattern === "api/bootstrap" ? "/proxy/protect/" : "/proxy/network/";
			expect(url.pathname.startsWith(request.lane === "legacy" ? legacyPrefix : "/proxy/network/integration/v1/")).toBe(true);
		}
		// Every pattern in the table is actually read when the controller answers the lists.
		const seen = new Set(requests.filter((r) => r.method === "GET").map((r) => `${r.lane}:${r.pattern}`));
		for (const expected of ALLOWED_PATTERNS) expect(seen.has(expected), expected).toBe(true);
	});

	test("the issue reads are in: static-dns v1 (#10), admins (#11), forward rows (#13), gateway rows and networks (#25)", async () => {
		const { requests } = await run();
		const urls = requests.map((r) => new URL(r.url).pathname);
		for (const wanted of [
			`/proxy/network/api/s/${SITE}/rest/static-dns`,
			`/proxy/network/api/s/${SITE}/rest/admin`,
			"/proxy/network/api/stat/admin",
			`/proxy/network/v2/api/site/${SITE}/user`,
			`/proxy/network/v2/api/site/${SITE}/static-dns`,
			`/proxy/network/api/s/${SITE}/stat/device`,
			`/proxy/network/api/s/${SITE}/rest/networkconf`,
			`/proxy/network/api/s/${SITE}/stat/sysinfo`
		]) {
			expect(urls, wanted).toContain(wanted);
		}
		// The get-admins command is a POST; the recorder never sends it.
		expect(urls.some((u) => u.includes("cmd/sitemgr"))).toBe(false);
	});

	test("detail reads use the first row's id from the list answer, never a hostile one", async () => {
		const { requests } = await run();
		const paths = requests.map((r) => new URL(r.url).pathname);
		expect(paths).toContain(`/proxy/network/api/s/${SITE}/stat/device/${P.mac}`);
		expect(paths).toContain(`/proxy/network/v2/api/site/${SITE}/user/${P.hex24}`);
		expect(paths).toContain(`/proxy/network/integration/v1/sites/${P.uuid}/devices/${P.uuid}/statistics/latest`);

		const hostile = await run({
			overrides: {
				"integration/v1/sites/9f8e7d6c-5b4a-4321-8abc-0123456789ab/clients": page([{ ...officialRow("../../../etc"), id: "../../../etc" }]),
				[`/api/s/${SITE}/stat/device`]: { meta: { rc: "ok" }, data: [{ mac: "00:00:5e:00:53:a1/../../rest/user" }] }
			}
		});
		for (const request of hostile.requests) {
			expect(request.url, request.url).not.toContain("..");
			expect(request.url, request.url).not.toContain("etc");
		}
		expect(hostile.requests.some((r) => r.pattern === "sites/{siteId}/clients/{id}")).toBe(false);
		expect(hostile.requests.some((r) => r.pattern === "api/s/{site}/stat/device/{mac}")).toBe(false);
	});

	test("a read that fails (HTTP error or thrown) is recorded as failed and the run goes on", async () => {
		const { requests, outDir } = await run({ failing: ["/rest/admin"], throwing: ["/stat/sysinfo", "/dns/policies"] });
		expect(requests.some((r) => r.pattern === "api/s/{site}/rest/admin")).toBe(true);
		expect(requests.some((r) => r.pattern === "sites/{siteId}/wans")).toBe(true);
		const { files, text } = readOutput(outDir);
		expect(files).toContain("index.json");
		const index = JSON.parse(readFileSync(join(outDir, "index.json"), "utf8"));
		const byName = Object.fromEntries(index.reads.map((r) => [r.name, r]));
		expect(byName["legacy-admins-rest"]).toMatchObject({ status: "failed", reason: "http 500" });
		expect(byName["legacy-sysinfo"]).toMatchObject({ status: "failed" });
		expect(byName["legacy-bootstrap"]).toMatchObject({ status: "failed", reason: "http 404" });
		expect(byName["legacy-admins-stat"]).toMatchObject({ status: "recorded" });
		// A failed read leaves no answer file and no error text from the controller or the thrown error.
		expect(files).not.toContain("legacy-admins-rest.json");
		for (const value of PLANTED_VALUES) expect(text.includes(value), value).toBe(false);
	});

	test("a failed login stops the run before any read and says so", async () => {
		const calls = [];
		const fetchMock = async (url, init = {}) => {
			calls.push(`${init.method ?? "GET"} ${url}`);
			return new Response("{}", { status: 403 });
		};
		await expect(
			recorder.record({
				fetch: fetchMock,
				baseUrl: BASE,
				site: SITE,
				credentials: { ...CREDENTIALS },
				outDir: join(scratch, "out"),
				log: () => {}
			})
		).rejects.toThrow(/login failed: 403/);
		expect(calls).toEqual([`POST ${BASE}/api/auth/login`]);
	});

	test("without an API key the official lane is skipped cleanly, and index.json says skipped", async () => {
		const { fetch } = mockFetch();
		const outDir = join(scratch, "out");
		const requests = await recorder.record({
			fetch,
			baseUrl: BASE,
			site: SITE,
			credentials: { username: "u", password: "p" },
			outDir,
			log: () => {}
		});
		expect(requests.some((r) => r.lane === "official")).toBe(false);
		expect(requests.some((r) => r.lane === "legacy")).toBe(true);
		const index = JSON.parse(readFileSync(join(outDir, "index.json"), "utf8"));
		const official = index.reads.filter((r) => r.lane === "official");
		expect(official).toHaveLength(1);
		expect(official[0]).toMatchObject({ status: "skipped", reason: "no API_KEY" });
	});
});

describe("what the recorder writes", () => {
	test("(c) no planted identifier or credential survives in any output file, for every endpoint", async () => {
		const { outDir } = await run();
		const { files, text } = readOutput(outDir);
		expect(files.length).toBeGreaterThan(30);
		for (const value of [...PLANTED_VALUES, ...SECRETS, P.mac.toUpperCase(), P.hex24.toUpperCase()]) {
			expect(text.includes(value), `leaked ${value}`).toBe(false);
		}
		// Output stays under the out dir and nothing is written next to it.
		expect(readdirSync(scratch)).toEqual(["out"]);
	});

	test("(c) every new endpoint has an output file, and what is structural survives", async () => {
		const { outDir } = await run();
		const read = (name) => JSON.parse(readFileSync(join(outDir, `${name}.json`), "utf8"));
		for (const name of [
			"legacy-static-dns-v1",
			"legacy-admins-rest",
			"legacy-admins-stat",
			"legacy-admin-detail",
			"legacy-device-detail",
			"official-client-detail",
			"official-device-detail",
			"official-device-statistics",
			"official-network-detail",
			"official-lag-detail",
			"official-switch-stack-detail",
			"official-mc-lag-detail",
			"official-wifi-broadcast-detail",
			"official-firewall-policy-ordering",
			"official-acl-ordering"
		]) {
			expect(read(name)._source, name).toMatch(/never committed/);
		}
		// #13: the forward-domain row's type and structural fields are kept, its names and values are not.
		const rows = read("legacy-static-dns");
		expect(Array.isArray(rows)).toBe(true);
		expect(rows[0]).toMatchObject({ record_type: "forward", enabled: true, ttl: 300 });
		expect(rows[1]).toMatchObject({ record_type: "CNAME", priority: 10, weight: 5, port: 53 });
		expect(rows[0].key).not.toBe(P.host);
		expect(read("legacy-static-dns-v1").data[0].record_type).toBe("forward");
		// #25: a gateway row keeps how it gets its address (type, mask), not the addresses.
		const gateway = read("legacy-devices").data[0];
		expect(gateway.type).toBe("udm");
		expect(gateway.config_network).toMatchObject({ type: "static", netmask: "255.255.255.0", bonding_enabled: false });
		expect(gateway.config_network.ip).toMatch(/^(192\.0\.2|198\.51\.100|203\.0\.113)\./);
		expect(gateway.config_network.ip).not.toBe(P.ip);
		expect(gateway).not.toHaveProperty("serial");
		expect(gateway).not.toHaveProperty("x_authkey");
		expect(gateway).not.toHaveProperty("wan1");
		const network = read("legacy-networkconf").data[0];
		expect(network).toMatchObject({ purpose: "corporate", networkgroup: "LAN", is_nat: true });
		expect(network.ip_subnet).toMatch(/\/24$/);
		expect(network.ip_subnet).not.toContain(P.ip);
		// #11: admins keep role flags, not who they are.
		for (const name of ["legacy-admins", "legacy-admins-rest", "legacy-admins-stat", "legacy-admin-detail"]) {
			const answerBody = read(name);
			const admin = Array.isArray(answerBody) ? answerBody[0] : (answerBody.data?.[0] ?? answerBody);
			expect(admin, name).not.toHaveProperty("x_shadow");
			expect(admin, name).not.toHaveProperty("last_ip");
			expect(admin, name).not.toHaveProperty("last_site_name");
			expect(admin.email, name).not.toBe(P.email);
		}
		expect(read("legacy-admins-rest").data[0].is_super).toBe(true);
		// #12: the version fields.
		expect(read("legacy-sysinfo").data[0]).toMatchObject({ version: "9.3.43", ubnt_device_type: "UDMPRO", update_available: false });
		expect(read("official-info").applicationVersion).toBe("9.3.43");
		// Statistics and orderings keep their shape.
		expect(read("official-device-statistics")).toMatchObject({ cpuUtilizationPct: 8.5, uptimeSec: 864000 });
		expect(read("official-firewall-policy-ordering").orderedFirewallPolicyIds.beforeSystemDefined).toHaveLength(1);
		expect(read("official-acl-ordering").orderedAclRuleIds).toHaveLength(2);
	});
});

describe("the scrubber on the new reads", () => {
	test("a stat/sta `network` string is a network name and is replaced; an id-style key keeps its pattern pass", () => {
		const out = scrub({ data: [{ mac: P.mac, network: P.person }] }, createScrubber(), "legacy-clients");
		expect(out.data[0].network).not.toBe(P.person);
		expect(JSON.stringify(out)).not.toContain(P.person);
		const official = scrub({ data: [{ id: P.uuid, networkId: P.uuid2 }] }, createScrubber(), "official-clients");
		expect(official.data[0].networkId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
		expect(official.data[0].networkId).not.toBe(P.uuid2);
	});

	test("a contiguous netmask is kept as written; a netmask-looking value under another key, or a non-mask under `netmask`, is scrubbed", () => {
		const kept = scrub({ data: [{ config_network: { netmask: "255.255.255.0" } }] }, createScrubber(), "legacy-devices");
		expect(kept.data[0].config_network.netmask).toBe("255.255.255.0");
		for (const bad of ["255.0.255.0", "192.0.2.77", "256.255.255.0"]) {
			const out = scrub({ data: [{ config_network: { netmask: bad } }] }, createScrubber(), "legacy-devices");
			expect(out.data[0].config_network.netmask, bad).not.toBe(bad);
		}
		const other = scrub({ data: [{ config_network: { gateway: "255.255.255.0" } }] }, createScrubber(), "legacy-devices");
		expect(other.data[0].config_network.gateway).not.toBe("255.255.255.0");
	});
});

describe("the fetch seam", () => {
	test("createFetch(env) is the one place the CLI's fetch comes from, and today it is the global fetch", () => {
		expect(recorder.createFetch({ BASE_URL: BASE })).toBe(globalThis.fetch);
		expect(recorder.createFetch({})).toBe(globalThis.fetch);
	});
});

describe("headers per lane", () => {
	const keysOf = (call) =>
		Object.keys(call.init.headers ?? {})
			.map((k) => k.toLowerCase())
			.sort();

	test("the login POST carries neither the API key nor a CSRF token nor a cookie", async () => {
		const { calls } = await run();
		const login = calls.find((c) => c.method === "POST");
		expect(keysOf(login)).toEqual(["accept", "content-type"]);
	});

	test("an official read sends only X-API-KEY and Accept: never a cookie or a CSRF token", async () => {
		const { calls, requests } = await run();
		const official = calls.filter((c, i) => requests[i].lane === "official");
		expect(official.length).toBeGreaterThan(20);
		for (const call of official) {
			expect(keysOf(call), call.url).toEqual(["accept", "x-api-key"]);
			expect(call.init.headers["X-API-KEY"]).toBe(CREDENTIALS.apiKey);
		}
	});

	test("a legacy read sends only the cookie, the CSRF token and Accept: never the API key", async () => {
		const { calls, requests } = await run();
		const legacy = calls.filter((c, i) => requests[i].lane === "legacy");
		expect(legacy.length).toBeGreaterThan(10);
		for (const call of legacy) {
			expect(keysOf(call), call.url).toEqual(["accept", "cookie", "x-csrf-token"]);
			expect(call.init.headers.Cookie).toBe("TOKEN=planted-session-cookie");
		}
	});
});

describe("what the maintainer's run showed", () => {
	test("a user-chosen label is replaced, and the same name maps to the same stand-in across endpoints", () => {
		const scrubber = createScrubber();
		const networks = scrub({ data: [{ name: "Planted Net" }, { name: "Other Net" }] }, scrubber, "legacy-networkconf");
		const clients = scrub(
			{
				data: [
					{ mac: P.mac, network: "Planted Net" },
					{ mac: P.mac2, network: "Other Net" }
				]
			},
			scrubber,
			"legacy-clients"
		);
		const records = scrub({ data: [{ _id: P.hex24, last_connection_network_name: "Planted Net" }] }, scrubber, "legacy-user-records");
		expect(clients.data[0].network).toBe(networks.data[0].name);
		expect(clients.data[1].network).toBe(networks.data[1].name);
		expect(records.data[0].last_connection_network_name).toBe(networks.data[0].name);
		expect(networks.data[0].name).not.toBe(networks.data[1].name);
		for (const real of ["Planted Net", "Other Net"]) expect(JSON.stringify([networks, clients, records]).includes(real)).toBe(false);
		// A TXT record's text is free text, not structure.
		const dns = scrub(
			{ data: [{ id: P.uuid, type: "TXT_RECORD", text: "v=spf1 planted-text" }] },
			createScrubber(),
			"official-dns-policies"
		);
		expect(JSON.stringify(dns)).not.toContain("planted-text");
	});

	test("sysinfo's timezone becomes a fixed stand-in", () => {
		const out = scrub({ data: [{ version: "9.3.43", timezone: "America/Los_Angeles" }] }, createScrubber(), "legacy-sysinfo");
		expect(out.data[0].timezone).toBe("Etc/UTC");
		expect(out.data[0].version).toBe("9.3.43");
	});

	test("a top-level array stays an array, each element scrubbed; an empty one stays empty", async () => {
		const { outDir } = await run({ overrides: { "v2/api/site/example-site/static-dns": [] } });
		const radius = JSON.parse(readFileSync(join(outDir, "legacy-radius-users.json"), "utf8"));
		expect(Array.isArray(radius)).toBe(true);
		expect(radius).toHaveLength(1);
		expect(radius[0]).toMatchObject({ vlan: 10 });
		expect(JSON.stringify(radius)).not.toContain(P.token);
		expect(radius[0].name).not.toBe(P.person);
		expect(JSON.parse(readFileSync(join(outDir, "legacy-static-dns.json"), "utf8"))).toEqual([]);
		// The provenance for an array file lives in index.json.
		expect(JSON.parse(readFileSync(join(outDir, "index.json"), "utf8"))._source).toMatch(/never committed/);
	});

	test("legacy-sites uses the legacy site fields: ids and the description are scrubbed, flags and counts kept", () => {
		const out = scrub(
			{
				data: [
					{
						_id: P.hex24,
						name: "default",
						desc: P.siteDesc,
						attr_hidden_id: "default",
						attr_no_delete: true,
						device_count: 4,
						role: "admin",
						num_new_alarms: 0,
						internalReference: "official-shape",
						health: [{ subsystem: "wlan", status: "ok", num_adopted: 3, num_sta: 9, gw_mac: P.mac, lan_ip: P.ip, wan_ip: P.ip2 }]
					}
				]
			},
			createScrubber(),
			"legacy-sites"
		);
		const site = out.data[0];
		expect(site).toMatchObject({ attr_no_delete: true, device_count: 4, role: "admin", num_new_alarms: 0 });
		expect(site.health[0]).toEqual({ subsystem: "wlan", status: "ok", num_adopted: 3, num_sta: 9 });
		expect(site).not.toHaveProperty("internalReference");
		expect(site._id).not.toBe(P.hex24);
		expect(site.desc).not.toBe(P.siteDesc);
		expect(JSON.stringify(out)).not.toContain(P.mac);
	});

	test("field discovery: networkconf DHCP/subnet keys, device system-stats and uplink, and portconf's current keys survive", () => {
		const net = scrub(
			{
				data: [
					{
						ip_subnet: `${P.ip}/24`,
						dhcpd_enabled: true,
						dhcpd_start: P.ip,
						dhcpd_stop: P.ip2,
						dhcpd_leasetime: 86400,
						dhcpd_gateway_enabled: false,
						dhcpd_ntp_1: P.ip,
						dhcpdv6_enabled: false,
						ipv6_interface_type: "none",
						internet_access_enabled: true,
						network_isolation_enabled: false,
						x_wan_password: P.token
					}
				]
			},
			createScrubber(),
			"legacy-networkconf"
		);
		expect(net.data[0]).toMatchObject({
			dhcpd_enabled: true,
			dhcpd_leasetime: 86400,
			dhcpd_gateway_enabled: false,
			dhcpdv6_enabled: false,
			ipv6_interface_type: "none",
			internet_access_enabled: true,
			network_isolation_enabled: false
		});
		expect(net.data[0].dhcpd_start).toMatch(/^(192\.0\.2|198\.51\.100|203\.0\.113)\./);
		expect(net.data[0]).not.toHaveProperty("x_wan_password");
		const dev = scrub(
			{
				data: [
					{
						mac: P.mac,
						"system-stats": { cpu: "12.5", mem: "40.1", uptime: "864000" },
						sys_stats: { loadavg_1: "0.4", mem_total: 1024, mem_used: 512 },
						uplink: {
							speed: 1000,
							up: true,
							full_duplex: true,
							ip: P.ip,
							mac: P.mac2,
							netmask: "255.255.255.0",
							media: "GE",
							type: "wire",
							"rx_bytes-r": 10,
							port_idx: 3,
							secret_thing: P.token
						}
					}
				]
			},
			createScrubber(),
			"legacy-devices"
		);
		expect(dev.data[0]["system-stats"]).toEqual({ cpu: "12.5", mem: "40.1", uptime: "864000" });
		expect(dev.data[0].sys_stats).toEqual({ loadavg_1: "0.4", mem_total: 1024, mem_used: 512 });
		expect(dev.data[0].uplink).toMatchObject({
			speed: 1000,
			up: true,
			full_duplex: true,
			media: "GE",
			type: "wire",
			netmask: "255.255.255.0",
			"rx_bytes-r": 10,
			port_idx: 3
		});
		expect(dev.data[0].uplink.ip).not.toBe(P.ip);
		expect(dev.data[0].uplink).not.toHaveProperty("secret_thing");
		const port = scrub(
			{
				data: [
					{
						name: P.person,
						forward: "customize",
						dot1x_ctrl: "force_authorized",
						full_duplex: false,
						egress_rate_limit_kbps_enabled: false,
						stormctrl_bcast_enabled: true,
						stormctrl_bcast_rate: 100,
						tagged_vlan_mgmt: "auto",
						native_networkconf_id: P.hex24,
						port_security_mac_address: [P.mac]
					}
				]
			},
			createScrubber(),
			"legacy-portconf"
		);
		expect(port.data[0]).toMatchObject({
			forward: "customize",
			dot1x_ctrl: "force_authorized",
			full_duplex: false,
			egress_rate_limit_kbps_enabled: false,
			stormctrl_bcast_enabled: true,
			stormctrl_bcast_rate: 100,
			tagged_vlan_mgmt: "auto"
		});
		expect(port.data[0].native_networkconf_id).not.toBe(P.hex24);
		expect(JSON.stringify(port)).not.toContain(P.mac);
	});

	test("a failed read's console line names the path pattern under <controller>, never the host, the site or an id", async () => {
		const { logs } = await run({ failing: ["/rest/admin", "/devices/"], throwing: ["/stat/sysinfo"] });
		const failed = logs.filter((line) => line.startsWith("read failed"));
		expect(failed.length).toBeGreaterThanOrEqual(3);
		expect(failed.some((line) => line.includes("<controller>/proxy/network/api/s/{site}/rest/admin"))).toBe(true);
		for (const line of logs) {
			for (const value of [new URL(BASE).host, SITE, P.uuid, P.mac, "https://", "http://"])
				expect(line.includes(value), `${line} has ${value}`).toBe(false);
		}
	});
});

describe("review round 2: scrubber", () => {
	const ipLike = /^(?:(?:192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}|2001:db8:[0-9a-f:]+)$/;

	test("(M-1) static-dns value: only a bare IPv4/IPv6 survives (as a documentation address); TXT text and single-word targets are replaced", () => {
		const rows = [
			{ record_type: "A", key: P.host, value: P.ip },
			{ record_type: "AAAA", key: P.host, value: P.ipv6 },
			{ record_type: "forward", key: P.host, value: P.ip2 },
			{ record_type: "TXT", key: P.host, value: "planted-verification=Planted Person Name owner" },
			{ record_type: "CNAME", key: P.host, value: "plantedhost" },
			{ record_type: "MX", key: P.host, value: "mailhost" },
			{ record_type: "NS", key: P.host, value: "ns.planted.home.arpa" },
			{ record_type: "SRV", key: P.host, value: "10 5 5060 sipplanted" }
		];
		for (const endpoint of ["legacy-static-dns", "legacy-static-dns-v1"]) {
			const out = scrub({ data: rows.map((row) => ({ ...row })) }, createScrubber(), endpoint);
			for (const kept of out.data.slice(0, 3)) expect(kept.value, `${endpoint} ${kept.record_type}`).toMatch(ipLike);
			for (const replaced of out.data.slice(3))
				expect(replaced.value, `${endpoint} ${replaced.record_type}`).toMatch(/^value-example(-\d+)?$/);
			for (const planted of ["verification", "Planted Person", "plantedhost", "mailhost", "planted.home.arpa", "sipplanted"]) {
				expect(JSON.stringify(out).includes(planted), `${endpoint} kept ${planted}`).toBe(false);
			}
		}
		// A numeric value is not an address either.
		expect(scrub({ data: [{ value: 5551234 }] }, createScrubber(), "legacy-static-dns").data[0].value).not.toBe(5551234);
	});

	test("(M-1) through record(): a TXT row and a single-word CNAME target never reach the files, v2 and v1", async () => {
		const rows = [
			{ _id: P.hex24, enabled: true, key: P.host, record_type: "TXT", value: "planted-verification=Planted Person Name owner" },
			{ _id: P.uuid, enabled: true, key: P.target, record_type: "CNAME", value: "plantedhost" }
		];
		const { outDir } = await run({
			overrides: { "v2/api/site/example-site/static-dns": rows, "api/s/example-site/rest/static-dns": { meta: { rc: "ok" }, data: rows } }
		});
		for (const name of ["legacy-static-dns", "legacy-static-dns-v1"]) {
			const text = readFileSync(join(outDir, `${name}.json`), "utf8");
			for (const planted of ["verification", "Planted Person", "plantedhost"])
				expect(text.includes(planted), `${name} ${planted}`).toBe(false);
		}
	});

	test("(S-2) a non-IP value under dnssuffix, dhcpd_ntp_*, local_dns_record and dhcpd_*_server is replaced; an IP keeps its shape", () => {
		const net = scrub(
			{
				data: [
					{
						dhcpd_ntp_1: "plantedntp",
						dhcpd_ntp_2: P.ip,
						dhcpd_boot_server: "plantedboot",
						dhcpd_tftp_server: P.ip2,
						dhcpd_unifi_controller: "plantedctl"
					}
				]
			},
			createScrubber(),
			"legacy-networkconf"
		);
		expect(net.data[0].dhcpd_ntp_1).toMatch(/^dhcpd-ntp-1-example/);
		expect(net.data[0].dhcpd_ntp_2).toMatch(/^(192\.0\.2|198\.51\.100|203\.0\.113)\./);
		const dev = scrub(
			{ data: [{ config_network: { type: "static", dnssuffix: "plantedsuffix" }, mac: P.mac }] },
			createScrubber(),
			"legacy-devices"
		);
		expect(dev.data[0].config_network.dnssuffix).toMatch(/^dnssuffix-example/);
		const rec = scrub({ data: [{ _id: P.hex24, local_dns_record: "planted-laptop" }] }, createScrubber(), "legacy-user-records");
		expect(rec.data[0].local_dns_record).toMatch(/^local-dns-record-example/);
		expect(JSON.stringify([net, dev, rec])).not.toMatch(/planted(ntp|boot|ctl|suffix|-laptop)/);
	});

	test("(N-1) a number under a name-like key, network or text gets the number stand-in; counts such as num_user are kept", () => {
		const out = scrub(
			{ data: [{ name: 5551234, hostname: 98765, network: 4455, last_connection_network_name: 123456 }] },
			createScrubber(),
			"legacy-user-records"
		);
		for (const value of [5551234, 98765, 4455, 123456]) expect(JSON.stringify(out).includes(String(value)), String(value)).toBe(false);
		const dns = scrub({ data: [{ id: P.uuid, text: 12345 }] }, createScrubber(), "official-dns-policies");
		expect(JSON.stringify(dns)).not.toContain("12345");
		const site = scrub({ data: [{ _id: P.hex24, health: [{ subsystem: "wlan", num_user: 7 }] }] }, createScrubber(), "legacy-sites");
		expect(site.data[0].health[0].num_user).toBe(7);
	});

	test('(N-2) attr_hidden_id is kept only when it is "default"', () => {
		const out = scrub({ data: [{ attr_hidden_id: "default" }, { attr_hidden_id: "plantedsitehidden" }] }, createScrubber(), "legacy-sites");
		expect(out.data[0].attr_hidden_id).toBe("default");
		expect(out.data[1].attr_hidden_id).not.toBe("plantedsitehidden");
	});

	test("(N-3) meta.msg is kept only as an api.err.* code", () => {
		const keep = scrub({ meta: { rc: "error", msg: "api.err.NoPermission" }, data: [] }, createScrubber(), "legacy-admins");
		expect(keep.meta.msg).toBe("api.err.NoPermission");
		const replaced = scrub(
			{ meta: { rc: "error", msg: "api.err.Planted Person Name plantedhost" }, data: [] },
			createScrubber(),
			"legacy-admins"
		);
		expect(JSON.stringify(replaced)).not.toMatch(/Planted|plantedhost/);
		const free = scrub({ meta: { rc: "error", msg: "Planted free text" }, data: [] }, createScrubber(), "legacy-admins");
		expect(JSON.stringify(free)).not.toContain("Planted");
	});

	test("(N-4) an ISO timestamp with an offset is rewritten to Z with the time shifted", () => {
		const out = scrub(
			{
				data: [
					{ id: P.uuid, connectedAt: "2026-11-28T00:30:00-08:00" },
					{ id: P.uuid2, connectedAt: "2026-11-28T10:15:30.250+05:30" },
					{ id: P.uuid, connectedAt: "2026-11-28T00:00:00Z" }
				]
			},
			createScrubber(),
			"official-clients"
		);
		expect(out.data.map((row) => row.connectedAt)).toEqual(["2026-11-28T08:30:00Z", "2026-11-28T04:45:30.250Z", "2026-11-28T00:00:00Z"]);
	});

	test("(N-5) nameservers keep their IP shape (documentation addresses), not the name stand-in", () => {
		const out = scrub(
			{ data: [{ mac: P.mac, uplink: { nameservers: [P.ip, P.ip2, "plantedresolver"] } }] },
			createScrubber(),
			"legacy-devices"
		);
		const servers = out.data[0].uplink.nameservers;
		expect(servers[0]).toMatch(ipLike);
		expect(servers[1]).toMatch(ipLike);
		expect(servers[2]).not.toBe("plantedresolver");
		expect(JSON.stringify(out)).not.toContain(P.ip);
	});
});

describe("review round 2: recorder", () => {
	test("(N-6) a malformed BASE_URL gives one fixed line that does not echo it, and nothing is sent", async () => {
		const { fetch, calls } = mockFetch();
		for (const baseUrl of ["not a url planted-secret", "ftp://planted-secret.example.com", "planted-secret"]) {
			let message = "";
			try {
				await recorder.record({ fetch, baseUrl, site: SITE, credentials: { ...CREDENTIALS }, outDir: join(scratch, "out"), log: () => {} });
			} catch (err) {
				message = err.message;
			}
			expect(message, baseUrl).toMatch(/^BASE_URL is not a valid http\(s\) URL/);
			expect(message.split("\n")).toHaveLength(1);
			expect(message.includes("planted-secret")).toBe(false);
		}
		expect(calls).toHaveLength(0);
	});

	test("(N-7) when --site matches no official site the first one is used, with one log line that does not name the site", async () => {
		const logs = [];
		const { fetch } = mockFetch();
		await recorder.record({
			fetch,
			baseUrl: BASE,
			site: "no-such-site-planted",
			credentials: { ...CREDENTIALS },
			outDir: join(scratch, "out"),
			log: (line) => logs.push(line)
		});
		const fallback = logs.filter((line) => line.includes("no official site matches"));
		expect(fallback).toHaveLength(1);
		expect(fallback[0].includes("no-such-site-planted")).toBe(false);
		const matched = [];
		await recorder.record({
			fetch: mockFetch().fetch,
			baseUrl: BASE,
			site: SITE,
			credentials: { ...CREDENTIALS },
			outDir: join(scratch, "out2"),
			log: (line) => matched.push(line)
		});
		expect(matched.some((line) => line.includes("no official site matches"))).toBe(false);
	});
});
