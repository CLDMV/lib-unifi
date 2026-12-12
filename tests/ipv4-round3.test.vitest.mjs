/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/ipv4-round3.test.vitest.mjs
 *	@Date: 2026-12-11T21:00:00-08:00 (1797048000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-11T21:00:00-08:00 (1797048000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Round 3 of CLDMV/lib-unifi#53: `clients.list` repairs a record's `fixed_ip` on the dual-lane path, `devices.ip.apply`
 * compares a device's live and configured address as the plan holds them (a non-IPv4 address included), the DNS record body is read
 * once, an undefined body field is not refused, and a rule alias matches through whitespace. Hand-written rows and documentation
 * addresses only (RFC 5737, RFC 7042).
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { fixture } from "./helpers/mock-fetch.mjs";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";
import { repairedRecordBody } from "../src/lib/normalize/dns-record.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const BOTH = { apiKey: "doc-api-key", ...LEGACY_CREDS };
const ok = { meta: { rc: "ok" }, data: [] };
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;

describe("clients.list repairs a fixed address", () => {
	const records = (fixedIp) => {
		const recs = fixture("legacy/user-records");
		return { ...recs, data: recs.data.map((row) => (row.use_fixedip && row.mac.endsWith(":01") ? { ...row, fixed_ip: fixedIp } : row)) };
	};
	const stations = (fixedIp) => {
		const sta = fixture("legacy/sta");
		return { ...sta, data: sta.data.map((row) => (row.use_fixedip ? { ...row, fixed_ip: fixedIp } : row)) };
	};
	const fixedOf = (clients, last) => clients.find((client) => client.mac.endsWith(last)).fixed;
	const CASES = [
		[" 192.0.2.010 ", "192.0.2.10"],
		["doc-host", "doc-host"]
	];

	test("both lanes configured: the record's fixed_ip, padded or not IPv4, is repaired or kept as sent", async () => {
		for (const [given, expected] of CASES) {
			const fetch = mockFetch([{ path: /\/rest\/user$/, body: records(given) }, ...officialRoutes(), ...legacyRoutes()]);
			const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH });
			for (const active of [true, false]) expect(fixedOf(await unifi.clients.list({ active }), ":01")).toBe(expected);
			await unifi.slothlet.shutdown();
		}
	});

	test("the legacy lane only: the connected client's fixed_ip, padded or not IPv4, is repaired or kept as sent", async () => {
		for (const [given, expected] of CASES) {
			const fetch = mockFetch([{ path: /\/stat\/sta$/, body: stations(given) }, ...legacyRoutes({ sta: false })]);
			const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
			expect(fixedOf(await unifi.clients.list({ active: true }), ":02")).toBe(expected);
			await unifi.slothlet.shutdown();
		}
	});
});

describe("devices.ip.apply (device-config) and a device whose address is not IPv4", () => {
	const NET = { type: "static", netmask: "255.255.255.0", gateway: "198.51.100.1", dns1: "198.51.100.2" };
	const RULES = {
		sections: [
			{ id: "room", pattern: "\\bR(?<n>\\d{2})\\b", flags: "i", second: "n", ip: { third: 100, fourth: "second", fourthOffset: 40 } }
		],
		ip: { prefix: "198.51" }
	};
	const device = (live, config = live) => ({
		_id: "b1a2b3c4d5e6f7a8b9c0d105",
		mac: mac(5),
		ip: live,
		name: "R05 lobby",
		type: "uap",
		model: "U7PG2",
		adopted: true,
		config_network: { ...NET, ip: config }
	});
	const open = async (dev) => {
		const fetch = mockFetch([
			{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: [dev] } },
			{
				path: /\/rest\/user$/,
				body: { meta: { rc: "ok" }, data: [{ _id: "u1a2b3c4d5e6f7a8b9c0d105", mac: mac(5), name: "doc-client-5" }] }
			},
			{ path: /\/stat\/sta$/, body: ok },
			{ method: "PUT", path: /\/rest\/(user|device)\/[^/]+$/, body: ok },
			...legacyRoutes({ devices: false, userRecords: false, sta: false })
		]);
		return { unifi: await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS }), fetch };
	};
	const puts = (fetch) => fetch.calls.filter((call) => call.method === "PUT");

	test.each([
		["an IPv6 address", "2001:db8::5"],
		["a hostname", "doc-host"],
		["a padded IPv4 address", " 198.051.100.105 "]
	])("a device whose live and configured address is %s is applied, with one PUT", async (_label, live) => {
		const { unifi, fetch } = await open(device(live));
		const plan = await unifi.devices.ip.plan(RULES);
		const result = await unifi.devices.ip.apply(plan, { write: "device-config" });
		expect(result).toMatchObject({ ok: true, applied: 1, stale: 0 });
		expect(puts(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("a device whose address changed since the plan is still stale", async () => {
		const first = await open(device("198.51.100.105"));
		const plan = await first.unifi.devices.ip.plan(RULES);
		await first.unifi.slothlet.shutdown();
		const { unifi, fetch } = await open(device("198.51.100.106", "198.51.100.106"));
		const result = await unifi.devices.ip.apply(plan, { write: "device-config" });
		expect(result).toMatchObject({ ok: false, applied: 0, stale: 1 });
		expect(result.results[0]).toMatchObject({ status: "stale", reason: "current-changed" });
		expect(puts(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});

describe("a DNS record body is read once", () => {
	test("repairedRecordBody reads each field a single time, so what is checked is what is sent", () => {
		let reads = 0;
		let typeReads = 0;
		const body = { domain: "f.example.com", enabled: true };
		Object.defineProperty(body, "ipv4Address", { enumerable: true, get: () => (reads++ === 0 ? " 192.0.2.007" : "not-an-address") });
		Object.defineProperty(body, "type", { enumerable: true, get: () => (typeReads++ === 0 ? "A_RECORD" : "A") });
		const repaired = repairedRecordBody("dns.records.create", body);
		expect(repaired.ipv4Address).toBe("192.0.2.7");
		expect(reads).toBe(1);
		expect(typeReads).toBe(1);
	});

	test("a getter that flips after the first read cannot send a value that was not checked", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
		let reads = 0;
		const body = { type: "A_RECORD", domain: "f.example.com", enabled: true };
		Object.defineProperty(body, "ipv4Address", { enumerable: true, get: () => (reads++ === 0 ? "192.0.2.7" : "not-an-address") });
		await unifi.dns.records.create(body);
		const post = fetch.calls.find((call) => call.method === "POST" && call.pathname.endsWith("/dns/policies"));
		expect(JSON.parse(post.body).ipv4Address).toBe("192.0.2.7");
		await unifi.slothlet.shutdown();
	});

	test("an undefined ipv4Address is not refused (JSON drops the key, as it did before)", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
		const body = { type: "AAAA_RECORD", domain: "a.example.com", ipv6Address: "2001:db8::1", ipv4Address: undefined, enabled: true };
		await expect(unifi.dns.records.create(body)).resolves.toMatchObject({ ok: true });
		await expect(unifi.dns.records.update("p1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c", body)).resolves.toMatchObject({ ok: true });
		const post = fetch.calls.find((call) => call.method === "POST" && call.pathname.endsWith("/dns/policies"));
		expect(JSON.parse(post.body)).not.toHaveProperty("ipv4Address");
		expect(repairedRecordBody("x", { type: "A_RECORD", ipv4Address: undefined })).toHaveProperty("ipv4Address", undefined);
		await unifi.slothlet.shutdown();
	});
});

describe("a rule alias is matched through whitespace in the capture", () => {
	test("` X` reads as the alias X the way ` 5` reads as 5", async () => {
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(officialRoutes()), credentials: { apiKey: "doc-api-key" } });
		const rules = { sections: [{ id: "rec", pattern: "^REC(\\s?(?:\\d{1,3}|X))\\b", first: 1, aliases: { X: 100 } }] };
		expect(await unifi.devices.section.parse("REC X", rules)).toMatchObject({ rule: "rec", first: 100 });
		expect(await unifi.devices.section.parse("REC 5", rules)).toMatchObject({ rule: "rec", first: 5 });
		expect(await unifi.devices.section.parse("RECX", rules)).toMatchObject({ rule: "rec", first: 100 });
		await unifi.slothlet.shutdown();
	});
});
