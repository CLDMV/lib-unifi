/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/ipv4-sites.test.vitest.mjs
 *	@Date: 2026-12-11T18:39:24-08:00 (1797043164)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T18:39:51-08:00 (1797043191)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Every site that reads an IPv4 address repairs it, then validates it, through the one reader (CLDMV/lib-unifi#53):
 * the `devices.ip.set` options and the device's own `config_network`, the `ip_subnet` reader, the client, device and DNS record
 * outputs, the DNS record request bodies, the topology rule reader and `detectController`. Hand-written rows and documentation
 * addresses only (RFC 5737, RFC 7042).
 */

import { describe, expect, test } from "vitest";
import { createUnifi, detectController } from "@cldmv/lib-unifi";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";
import { legacyClientFromStaRow, legacyClientRecordFromUserRow, officialClientFromRow } from "../src/lib/normalize/client.mjs";
import { legacyNetworkFromRow } from "../src/lib/normalize/network.mjs";
import { isIpLiteral, legacyStaticDnsFromRow, officialPolicyFromRow, repairedRecordBody } from "../src/lib/normalize/dns-record.mjs";
import { readDevice } from "../src/lib/devices/row.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const API_KEY = { apiKey: "doc-api-key" };
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const ok = { meta: { rc: "ok" }, data: [] };
const POLICY_ID = "p1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c";
const bodyOf = (call) => JSON.parse(call.body);
const writeCalls = (fetch) => fetch.calls.filter((call) => call.method !== "GET" && !/\/auth\/login$|\/api\/login$/.test(call.pathname));
// A padded or zero-led address, a trimmed one with leading zeros: none of these is a canonical dotted quad.
const PADDED = /\s\d|\d\s|\.0\d/;

const STATIC = { type: "static", ip: "192.0.2.10", netmask: "255.255.255.0", gateway: "192.0.2.1", dns1: "192.0.2.2" };
const device = (n, extra = {}) => ({
	_id: `b1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	mac: mac(n),
	ip: `192.0.2.${n % 250}`,
	name: "doc-ap",
	type: "uap",
	model: "U7PG2",
	adopted: true,
	config_network: { ...STATIC },
	...extra
});

async function openLegacy(devices) {
	const fetch = mockFetch([
		{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: devices } },
		{ method: "PUT", path: /\/rest\/device\/[^/]+$/, body: ok },
		...legacyRoutes({ devices: false })
	]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	return { unifi, fetch };
}

describe("devices.ip.set repairs the netmask, gateway, dns1 and dns2 options", () => {
	test("a padded or zero-led option is sent in canonical form", async () => {
		const { unifi, fetch } = await openLegacy([device(49, { config_network: { type: "dhcp" } })]);
		const result = await unifi.devices.ip.set(mac(49), "192.0.2.50", {
			netmask: " 255.255.255.000 ",
			gateway: " 192.0.2.001",
			dns1: "192.000.002.002 ",
			dns2: " 198.051.100.002"
		});
		expect(result.ok).toBe(true);
		const put = writeCalls(fetch).find((call) => call.method === "PUT");
		expect(bodyOf(put).config_network).toMatchObject({
			type: "static",
			ip: "192.0.2.50",
			netmask: "255.255.255.0",
			gateway: "192.0.2.1",
			dns1: "192.0.2.2",
			dns2: "198.51.100.2"
		});
		expect(put.body).not.toMatch(PADDED);
		await unifi.slothlet.shutdown();
	});

	test("a dry run carries the canonical options and sends nothing", async () => {
		const { unifi, fetch } = await openLegacy([device(49, { config_network: { type: "dhcp" } })]);
		const preview = await unifi.devices.ip.set(mac(49), "192.0.2.50", {
			netmask: "255.255.255.000",
			gateway: "192.0.2.001",
			dns1: " 192.0.2.002 ",
			dryRun: true
		});
		expect(preview.dryRun).toBe(true);
		expect(JSON.stringify(preview.request)).toContain('"gateway":"192.0.2.1"');
		expect(JSON.stringify(preview.request)).toContain('"dns1":"192.0.2.2"');
		expect(JSON.stringify(preview.request)).toContain('"netmask":"255.255.255.0"');
		expect(JSON.stringify(preview.request)).not.toMatch(PADDED);
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test.each([
		["a netmask that is not contiguous", { netmask: "255.0.255.0" }, "VALIDATION_DEVICE_NETMASK"],
		["a netmask that is a hostname", { netmask: "doc-host" }, "VALIDATION_DEVICE_NETMASK"],
		["a gateway that is a hostname", { gateway: "doc-host" }, "VALIDATION_IP"],
		["a gateway with an octet over 255", { gateway: " 192.0.2.256" }, "VALIDATION_IP"],
		["a dns1 with an octet over 255", { dns1: "192.0.2.256" }, "VALIDATION_IP"],
		["a dns2 that is a number", { dns2: 3 }, "VALIDATION_IP"],
		["a dns2 that is an IPv6 literal", { dns2: "2001:db8::1" }, "VALIDATION_IP"]
	])("still refuses %s", async (_label, options, code) => {
		const { unifi, fetch } = await openLegacy([device(49)]);
		await expect(unifi.devices.ip.set(mac(49), "192.0.2.50", options)).rejects.toMatchObject({ code });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});

describe("devices.ip.set repairs the device's own config_network", () => {
	test("a padded static block is sent canonical, whether or not an option replaces a field", async () => {
		const padded = {
			type: "static",
			ip: "192.0.2.010",
			netmask: " 255.255.255.000",
			gateway: " 192.0.2.001 ",
			dns1: "192.000.002.002",
			dns2: " 198.051.100.002 "
		};
		const { unifi, fetch } = await openLegacy([device(49, { config_network: padded })]);
		await unifi.devices.ip.set(mac(49), "192.0.2.50");
		const [put] = writeCalls(fetch).filter((call) => call.method === "PUT");
		expect(bodyOf(put).config_network).toMatchObject({
			ip: "192.0.2.50",
			netmask: "255.255.255.0",
			gateway: "192.0.2.1",
			dns1: "192.0.2.2",
			dns2: "198.51.100.2"
		});
		expect(put.body).not.toMatch(PADDED);
		await unifi.slothlet.shutdown();
	});

	test("a device dns server that is not IPv4 is kept as the device has it", async () => {
		const { unifi, fetch } = await openLegacy([device(49, { config_network: { ...STATIC, dns2: "doc-dns" } })]);
		await unifi.devices.ip.set(mac(49), "192.0.2.50");
		const [put] = writeCalls(fetch).filter((call) => call.method === "PUT");
		expect(bodyOf(put).config_network).toMatchObject({ dns1: "192.0.2.2", dns2: "doc-dns" });
		await unifi.slothlet.shutdown();
	});

	test("a device gateway that is not an address is refused", async () => {
		const { unifi, fetch } = await openLegacy([device(49, { config_network: { ...STATIC, gateway: "doc-host" } })]);
		await expect(unifi.devices.ip.set(mac(49), "192.0.2.50")).rejects.toMatchObject({ code: "VALIDATION_IP" });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});

describe("the network reader", () => {
	test("ip_subnet is trimmed as a whole and its host repaired", () => {
		const network = legacyNetworkFromRow({ _id: "n1", name: "doc-net", purpose: "corporate", ip_subnet: " 192.000.002.001/24 \n" });
		expect(network).toMatchObject({ gateway: "192.0.2.1", cidr: "192.0.2.0/24" });
	});

	test("the ipaddr pair reads a netmask with whitespace", () => {
		const network = legacyNetworkFromRow({
			_id: "n1",
			name: "doc-net",
			purpose: "corporate",
			ipaddr: "198.51.100.001",
			ipaddr_subnet: " 255.255.255.0 "
		});
		expect(network).toMatchObject({ gateway: "198.51.100.1", cidr: "198.51.100.0/24" });
	});

	test("an ip_subnet that is not an address with a prefix is still not a cidr", () => {
		expect(legacyNetworkFromRow({ _id: "n1", purpose: "corporate", ip_subnet: "doc-host/24" }).cidr).toBeNull();
		expect(legacyNetworkFromRow({ _id: "n1", purpose: "corporate", ip_subnet: "192.0.2.256/24" }).cidr).toBeNull();
		expect(legacyNetworkFromRow({ _id: "n1", purpose: "corporate", ip_subnet: "192.0.2.1/33" }).cidr).toBeNull();
	});
});

describe("the normalizers return a canonical IPv4 address, and anything else as sent", () => {
	test("the legacy connected client: ip and fixed", () => {
		const row = { mac: mac(1), ip: " 192.0.2.007 ", use_fixedip: true, fixed_ip: "192.0.2.008" };
		expect(legacyClientFromStaRow(row)).toMatchObject({ ip: "192.0.2.7", fixed: "192.0.2.8" });
		expect(legacyClientFromStaRow({ ...row, ip: "doc-host", fixed_ip: "not-an-ip" })).toMatchObject({ ip: "doc-host", fixed: "not-an-ip" });
		expect(legacyClientFromStaRow({ mac: mac(1) })).toMatchObject({ ip: null, fixed: false });
	});

	test("the legacy client record: ip from fixed_ip, then last_ip", () => {
		expect(legacyClientRecordFromUserRow({ mac: mac(1), fixed_ip: " 192.0.2.009", use_fixedip: true })).toMatchObject({
			ip: "192.0.2.9",
			fixed: "192.0.2.9"
		});
		expect(legacyClientRecordFromUserRow({ mac: mac(1), last_ip: "192.0.2.010" })).toMatchObject({ ip: "192.0.2.10", fixed: false });
		expect(legacyClientRecordFromUserRow({ mac: mac(1), last_ip: "doc-host" })).toMatchObject({ ip: "doc-host" });
		expect(legacyClientRecordFromUserRow({ mac: mac(1) })).toMatchObject({ ip: null });
	});

	test("the official connected client", () => {
		expect(officialClientFromRow({ id: "c1", macAddress: mac(1), type: "WIRED", ipAddress: " 192.0.2.011" })).toMatchObject({
			ip: "192.0.2.11"
		});
		expect(officialClientFromRow({ id: "c1", macAddress: mac(1), type: "WIRED", ipAddress: "doc-host" })).toMatchObject({ ip: "doc-host" });
		expect(officialClientFromRow({ id: "c1", macAddress: mac(1), type: "WIRED" })).toMatchObject({ ip: null });
	});

	test("the device row's ip, on both lanes", () => {
		expect(readDevice({ _id: "d1", mac: mac(2), ip: " 192.0.2.012" }).ip).toBe("192.0.2.12");
		expect(readDevice({ id: "d1", macAddress: mac(2), ipAddress: "192.000.002.013 " }).ip).toBe("192.0.2.13");
		expect(readDevice({ _id: "d1", mac: mac(2), ip: "doc-host" }).ip).toBe("doc-host");
		expect(readDevice({ _id: "d1", mac: mac(2) }).ip).toBeNull();
	});

	test("the DNS record's ipv4Address and forward ipAddress", () => {
		const base = { id: POLICY_ID, enabled: true, domain: "nas.example.com" };
		expect(officialPolicyFromRow({ ...base, type: "A_RECORD", ipv4Address: " 192.0.2.050" }).data).toEqual({ ipv4Address: "192.0.2.50" });
		expect(officialPolicyFromRow({ ...base, type: "A_RECORD", ipv4Address: "doc-host" }).data).toEqual({ ipv4Address: "doc-host" });
		expect(officialPolicyFromRow({ ...base, type: "A_RECORD" }).data).toEqual({ ipv4Address: null });
		expect(officialPolicyFromRow({ ...base, type: "FORWARD_DOMAIN", ipAddress: "192.0.2.066 " }).data).toEqual({ ipAddress: "192.0.2.66" });
		expect(officialPolicyFromRow({ ...base, type: "FORWARD_DOMAIN", ipAddress: "2001:db8::1" }).data).toEqual({ ipAddress: "2001:db8::1" });
	});

	test("the legacy static-DNS value is repaired for an A record and a forward rule only", () => {
		const row = { _id: "r1", enabled: true, key: "nas.example.com" };
		expect(legacyStaticDnsFromRow({ ...row, record_type: "A", value: " 192.0.2.050" }).data.value).toBe("192.0.2.50");
		expect(legacyStaticDnsFromRow({ ...row, record_type: "forward", value: "192.0.2.066" }).data.value).toBe("192.0.2.66");
		expect(legacyStaticDnsFromRow({ ...row, record_type: "TXT", value: " 192.0.2.050" }).data.value).toBe(" 192.0.2.050");
		expect(legacyStaticDnsFromRow({ ...row, record_type: "A", value: "doc-host" }).data.value).toBe("doc-host");
	});
});

describe("isIpLiteral", () => {
	test("reads an IPv4 literal through the one reader and an IPv6 literal as before", () => {
		expect(isIpLiteral(" 192.0.2.050 ")).toBe(true);
		expect(isIpLiteral("2001:db8::1")).toBe(true);
		expect(isIpLiteral("192.0.2.256")).toBe(false);
		expect(isIpLiteral("doc-host.example.com")).toBe(false);
		expect(isIpLiteral(5)).toBe(false);
	});
});

describe("dns.records.create and dns.records.update", () => {
	const A = { type: "A_RECORD", enabled: true, domain: "nas.example.com" };

	test("create repairs ipv4Address on the wire and in a dry run", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		const dry = await unifi.dns.records.create({ ...A, ipv4Address: " 192.0.2.060 " }, { dryRun: true });
		expect(dry.request.body).toMatchObject({ ipv4Address: "192.0.2.60" });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.dns.records.create({ ...A, ipv4Address: "192.000.002.061" });
		const [post] = writeCalls(fetch);
		expect(bodyOf(post)).toMatchObject({ type: "A_RECORD", ipv4Address: "192.0.2.61" });
		await unifi.slothlet.shutdown();
	});

	test("update repairs ipv4Address on the wire and in a dry run", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		const dry = await unifi.dns.records.update(POLICY_ID, { ...A, ipv4Address: "192.0.2.062 " }, { dryRun: true });
		expect(dry.request.body).toMatchObject({ ipv4Address: "192.0.2.62" });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.dns.records.update(POLICY_ID, { ...A, ipv4Address: " 192.0.2.063" });
		const [put] = writeCalls(fetch);
		expect(bodyOf(put)).toMatchObject({ ipv4Address: "192.0.2.63" });
		await unifi.slothlet.shutdown();
	});

	test.each([
		["a hostname", "doc-host"],
		["an octet over 255", "192.0.2.256"],
		["an empty string", ""],
		["a number", 5],
		["null", null],
		["an IPv6 literal", "2001:db8::1"]
	])("both refuse ipv4Address as %s with VALIDATION_IP, in a dry run too, and send nothing", async (_label, value) => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		const body = { ...A, ipv4Address: value };
		await expect(unifi.dns.records.create(body)).rejects.toMatchObject({ code: "VALIDATION_IP" });
		await expect(unifi.dns.records.create(body, { dryRun: true })).rejects.toMatchObject({ code: "VALIDATION_IP" });
		await expect(unifi.dns.records.update(POLICY_ID, body)).rejects.toMatchObject({ code: "VALIDATION_IP" });
		await expect(unifi.dns.records.update(POLICY_ID, body, { dryRun: true })).rejects.toMatchObject({ code: "VALIDATION_IP" });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a body with no IPv4 field goes out as it came", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		const body = { type: "CNAME_RECORD", enabled: true, domain: "www.example.com", targetDomain: "example.com" };
		await unifi.dns.records.create(body);
		const [post] = writeCalls(fetch);
		expect(bodyOf(post)).toEqual(body);
		await unifi.slothlet.shutdown();
	});

	test("repairedRecordBody reads the legacy A-record value only for an A record, and leaves its argument alone", () => {
		const given = { record_type: "A", key: "nas.example.com", value: " 192.0.2.064" };
		expect(repairedRecordBody("dns.records.create", given)).toEqual({ record_type: "A", key: "nas.example.com", value: "192.0.2.64" });
		expect(given.value).toBe(" 192.0.2.064");
		expect(() => repairedRecordBody("dns.records.create", { record_type: "A", value: "doc-host" })).toThrow(/IPv4 address/);
		expect(repairedRecordBody("dns.records.create", { record_type: "TXT", value: "doc-host" })).toEqual({
			record_type: "TXT",
			value: "doc-host"
		});
	});
});

describe("devices.ip.target reads the topology prefix through the one reader", () => {
	const RULES = {
		sections: [
			{
				id: "ap",
				pattern: "\\bPOD(?<pod>\\d{1,3})\\.(?<slot>\\d{1,2})\\b",
				first: "pod",
				second: "slot",
				ip: { third: "first", fourth: "second", fourthOffset: 40 }
			}
		]
	};
	const row = (extra = {}) => ({
		_id: "b1a2b3c4d5e6f7a8b9c0d1e2",
		mac: mac(10),
		ip: "198.51.100.55",
		model: "U7PG2",
		type: "uap",
		name: "POD100.07",
		...extra
	});

	test("a current address that is not IPv4 gives no-current-ip, not a crash or a made-up address", async () => {
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(officialRoutes()), credentials: API_KEY });
		for (const ip of ["doc-host", "2001:db8::1", "198.51.100.256"]) {
			expect(await unifi.devices.ip.target(row({ ip }), RULES)).toMatchObject({ ip: null, reason: "no-current-ip" });
		}
		await unifi.slothlet.shutdown();
	});

	test("a padded current address gives its canonical prefix", async () => {
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(officialRoutes()), credentials: API_KEY });
		expect(await unifi.devices.ip.target(row({ ip: " 198.051.100.055 " }), RULES)).toMatchObject({ ip: "198.51.100.47", reason: null });
		await unifi.slothlet.shutdown();
	});

	test("an explicit ip.prefix is trimmed and read as decimal", async () => {
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(officialRoutes()), credentials: API_KEY });
		const rules = { ...RULES, ip: { prefix: " 198.051 " } };
		expect(await unifi.devices.ip.target(row({ ip: undefined }), rules)).toMatchObject({ ip: "198.51.100.47" });
		await expect(unifi.devices.ip.target(row(), { ...RULES, ip: { prefix: "203.0.113" } })).rejects.toMatchObject({
			code: "VALIDATION_RULES_INVALID"
		});
		await expect(unifi.devices.ip.target(row(), { ...RULES, ip: { prefix: "203.256" } })).rejects.toMatchObject({
			code: "VALIDATION_RULES_INVALID"
		});
		await unifi.slothlet.shutdown();
	});
});

describe("devices.section.parse reads a name capture as an octet through the one reader", () => {
	test("a capture with surrounding whitespace is trimmed, one over 255 or with letters is not a number", async () => {
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(officialRoutes()), credentials: API_KEY });
		const rules = { sections: [{ id: "ap", pattern: "\\bPOD(\\s?\\d{1,3})\\.(\\d{1,2})\\b", first: 1, second: 2 }] };
		expect(await unifi.devices.section.parse("POD 100.07", rules)).toMatchObject({ rule: "ap", first: 100, second: 7 });
		expect(await unifi.devices.section.parse("POD100.07", rules)).toMatchObject({ first: 100, second: 7 });
		expect(await unifi.devices.section.parse("POD 256.07", rules)).toBeNull();
		await unifi.slothlet.shutdown();
	});
});

describe("detectController reads the address through the one reader", () => {
	test("a padded or zero-led gateway is repaired into the origin", async () => {
		expect(await detectController({ gateway: async () => " 198.051.100.001 " })).toEqual({
			baseUrl: "https://198.51.100.1",
			source: "gateway"
		});
	});

	test("a padded interface address is repaired into the origin", async () => {
		const networkInterfaces = () => ({ eth0: [{ family: "IPv4", internal: false, address: " 198.51.100.007" }] });
		expect(await detectController({ source: "interface", networkInterfaces })).toEqual({
			baseUrl: "https://198.51.100.1",
			source: "interface"
		});
	});

	test.each([
		["a hostname", "doc-host"],
		["an octet over 255", "198.51.100.256"],
		["loopback", " 127.0.0.1"],
		["a CIDR", "198.51.100.1/24"]
	])("still refuses a gateway that is %s", async (_label, bad) => {
		await expect(detectController({ gateway: async () => bad })).rejects.toMatchObject({ code: "DETECT_GATEWAY_INVALID" });
	});

	test("an interface address that is not IPv4, or reserved, is skipped", async () => {
		const networkInterfaces = () => ({
			eth0: [
				{ family: "IPv4", internal: false, address: "doc-host" },
				{ family: "IPv4", internal: false, address: " 169.254.0.5" },
				{ family: "IPv4", internal: false, address: "203.0.113.9" }
			]
		});
		expect(await detectController({ source: "interface", networkInterfaces })).toEqual({
			baseUrl: "https://203.0.113.1",
			source: "interface"
		});
	});
});
