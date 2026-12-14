/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/rows-contract.test.vitest.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797110400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-12T00:00:00-08:00 (1797110400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The contract suite (lib-unifi#63 step 2), against today's readers: for every row that has one, a hand-written sample
 * answer gives today's translated answer, and a common request gives that version's exact request body. This is the safety net the
 * readers move against (step 3): whatever a sample pins here has to keep answering the same way from wherever the reader is served.
 *
 * Two deliberate limits, both from the design:
 * - The samples pin **today's** shape. The one common answer ("The same answer everywhere") joins in step 8; these tests change once,
 *   with their sign-off, when it does. Only Network 11.1.61's samples are recording-compared — the others are from public sources, and
 *   the suite proves translation consistency, not version truth.
 * - The design's wrong answers (a start page, `{}`, a missing id) are only *characterised* here, as today's readers take them: some
 *   refuse (`ValidationError`), some drop the row, some pass it through. The uniform refusal joins in step 7a, and these pins change
 *   with it. A start page never reaches a reader through the walk today — the closure refuses a body that is not JSON first — so the
 *   start-page pins below characterise the reader on its own.
 *
 * A route without a reader (`handlerFor(rowId) === null`) answers as it came; there is nothing to contract. The coverage test pins
 * exactly that: every ready route either has a sample here or has no reader — so a reader added to a route without a sample fails
 * here until it gets one. Routes that are not ready are listed, never tested (and never sampled).
 */

import { describe, expect, test } from "vitest";
import { classify } from "../src/lib/classify.mjs";
import { handlerFor } from "../src/lib/rows/handlers.mjs";
import { ROWS } from "../src/lib/rows/table.mjs";
import { ValidationError } from "../src/lib/errors.mjs";

/* Samples. Documentation values throughout: 192.0.2.0/24, 198.51.100.0/24 and 203.0.113.0/24 addresses, 00:00:5e:00:53:* MACs,
 * example.com names, 24-hex record ids. */

const OID = (tail) => `5f3ac1d2e3f4a5b6c7d8e9${tail}`;

/** The read rows: `sample` is the answer the console sends, `expected` what today's reader makes of it. */
const READ_SAMPLES = [
	{
		id: "sites.list@official:sites",
		sample: [{ id: "site-0001", name: "Head Office", internalReference: "head-office", extra: "not ours" }, { id: "site-0002" }],
		expected: [
			{ id: "site-0001", name: "Head Office", internalReference: "head-office" },
			{ id: "site-0002", name: null, internalReference: null }
		]
	},
	{
		id: "sites.list@legacy:stat-sites",
		sample: [
			{ _id: OID("0a"), name: "Default", desc: "Default Site", attr_hidden_id: "default" },
			{ _id: OID("0b"), name: "Second" }
		],
		expected: [
			{ id: OID("0a"), name: "Default Site", internalReference: "default" },
			{ id: OID("0b"), name: "Second", internalReference: OID("0b") }
		]
	},
	{
		id: "networks.list@legacy:rest-networkconf",
		sample: [
			{
				_id: OID("01"),
				name: "Example LAN",
				purpose: "corporate",
				vlan: 20,
				vlan_enabled: true,
				ip_subnet: "192.0.2.1/24",
				dhcpd_enabled: true,
				dhcpd_start: "192.0.2.100",
				dhcpd_stop: "192.0.2.199",
				dhcpd_leasetime: 86400,
				dhcpd_dns_enabled: true,
				dhcpd_dns_1: "192.0.2.53",
				dhcpd_dns_2: "198.51.100.53",
				domain_name: "Example.COM."
			},
			// A WAN row is not a LAN network the DNS settings apply to: the reader drops it.
			{ _id: OID("02"), name: "Uplink", purpose: "wan", ip_subnet: "198.51.100.1/24" },
			// The older address pair: `ipaddr` + `ipaddr_subnet`, no `ip_subnet`, VLAN turned off.
			{
				_id: OID("03"),
				name: "Old LAN",
				purpose: "corporate",
				vlan: 5,
				vlan_enabled: false,
				ipaddr: "203.0.113.1",
				ipaddr_subnet: "255.255.255.0"
			}
		],
		expected: [
			{
				id: OID("01"),
				name: "Example LAN",
				vlan: 20,
				cidr: "192.0.2.0/24",
				gateway: "192.0.2.1",
				dhcp: { range: ["192.0.2.100", "192.0.2.199"], leaseSec: 86400 },
				dns: { servers: ["192.0.2.53", "198.51.100.53"], domain: "Example.COM." },
				kind: "corporate"
			},
			{
				id: OID("03"),
				name: "Old LAN",
				vlan: null,
				cidr: "203.0.113.0/24",
				gateway: "203.0.113.1",
				dhcp: { range: null, leaseSec: null },
				dns: { servers: [], domain: "" },
				kind: "corporate"
			}
		]
	},
	{
		id: "clients.list@official:clients",
		sample: [
			{
				id: "0b8c9d5e-0000-4000-8000-000000000001",
				type: "WIRED",
				ipAddress: "192.0.2.10",
				macAddress: "00:00:5E:00:53:01",
				connectedAt: "2026-12-12T00:00:00Z",
				access: { wired: true },
				uplinkDeviceId: "dev-uuid-1"
			},
			// No MAC on the overview row (the detail carries it): the row stays, with mac null.
			{ id: "0b8c9d5e-0000-4000-8000-000000000002", type: "Wireless", ipAddress: "192.0.2.11" },
			// A type that is neither WIRED nor WIRELESS is not ours to say.
			{ id: "0b8c9d5e-0000-4000-8000-000000000003", type: "GUEST" }
		],
		expected: [
			{
				mac: "00:00:5e:00:53:01",
				ip: "192.0.2.10",
				hostname: null,
				network: null,
				networkId: null,
				fixed: false,
				active: true,
				id: "0b8c9d5e-0000-4000-8000-000000000001",
				type: "wired",
				access: { wired: true },
				uplinkDeviceId: "dev-uuid-1",
				connectedAt: "2026-12-12T00:00:00Z"
			},
			{
				mac: null,
				ip: "192.0.2.11",
				hostname: null,
				network: null,
				networkId: null,
				fixed: false,
				active: true,
				id: "0b8c9d5e-0000-4000-8000-000000000002",
				type: "wireless",
				access: null,
				uplinkDeviceId: null,
				connectedAt: null
			},
			{
				mac: null,
				ip: null,
				hostname: null,
				network: null,
				networkId: null,
				fixed: false,
				active: true,
				id: "0b8c9d5e-0000-4000-8000-000000000003",
				type: null,
				access: null,
				uplinkDeviceId: null,
				connectedAt: null
			}
		]
	},
	{
		id: "clients.list@legacy:stat-sta",
		sample: [
			{
				_id: OID("c1"),
				mac: "00-00-5E-00-53-02",
				ip: "192.0.2.20",
				hostname: "laptop-1",
				name: "not the hostname",
				network: "Example LAN",
				network_id: OID("01"),
				use_fixedip: true,
				fixed_ip: "192.0.2.20"
			},
			// No valid MAC: the row is skipped, as it is skipped today.
			{ _id: OID("c2"), ip: "192.0.2.21" },
			// Fixed marked but no address: not fixed.
			{ _id: OID("c3"), mac: "00:00:5e:00:53:04", use_fixedip: true, name: "phone-1" }
		],
		expected: [
			{
				mac: "00:00:5e:00:53:02",
				ip: "192.0.2.20",
				hostname: "laptop-1",
				network: "Example LAN",
				networkId: OID("01"),
				fixed: "192.0.2.20",
				active: true,
				id: OID("c1")
			},
			{
				mac: "00:00:5e:00:53:04",
				ip: null,
				hostname: "phone-1",
				network: null,
				networkId: null,
				fixed: false,
				active: true,
				id: OID("c3")
			}
		]
	},
	{
		id: "clients.list@legacy:v2-clients-active",
		sample: [
			{ id: "conn-1", user_id: OID("c4"), mac: "00:00:5e:00:53:03", ip: "192.0.2.21", name: "phone-1", network_name: "Example LAN" },
			// The row's own id names the connection, not the record: with no record id the client has id null.
			{ id: "conn-2", user_id: "conn-2", mac: "00:00:5e:00:53:05" },
			{ id: "conn-3", mac: "00:00:5e:00:53:06" }
		],
		expected: [
			{
				mac: "00:00:5e:00:53:03",
				ip: "192.0.2.21",
				hostname: "phone-1",
				network: "Example LAN",
				networkId: null,
				fixed: false,
				active: true,
				id: OID("c4")
			},
			{
				mac: "00:00:5e:00:53:05",
				ip: null,
				hostname: null,
				network: null,
				networkId: null,
				fixed: false,
				active: true,
				id: null
			},
			{
				mac: "00:00:5e:00:53:06",
				ip: null,
				hostname: null,
				network: null,
				networkId: null,
				fixed: false,
				active: true,
				id: null
			}
		]
	},
	{
		id: "devices.list@legacy:v2-device",
		sample: [{ _id: OID("aa"), mac: "00:00:5e:00:53:aa", model: "U7-Pro", name: "switch-1" }, "not a device row", ["neither is this"]],
		expected: [{ _id: OID("aa"), mac: "00:00:5e:00:53:aa", model: "U7-Pro", name: "switch-1" }]
	},
	{
		id: "dns.records.list@official:dns-policies",
		sample: [
			{
				id: "pol-1",
				type: "A_RECORD",
				enabled: true,
				domain: "host-1.example.com",
				ttlSeconds: 300,
				ipv4Address: "192.0.2.10",
				metadata: { origin: "user" }
			},
			{ id: "pol-2", type: "FORWARD_DOMAIN", enabled: false, domain: "example.com", ipAddress: "192.0.2.53" },
			// A type the reader does not know yet: the row's own fields go through, ours dropped.
			{ id: "pol-3", type: "DNAME_RECORD", enabled: true, domain: "old.example.com", ttlSeconds: 60, target: "example.com", metadata: {} }
		],
		expected: [
			{
				id: "pol-1",
				type: "A_RECORD",
				enabled: true,
				domain: "host-1.example.com",
				ttl: 300,
				data: { ipv4Address: "192.0.2.10" },
				origin: "user"
			},
			{
				id: "pol-2",
				type: "FORWARD_DOMAIN",
				enabled: false,
				domain: "example.com",
				ttl: null,
				data: { ipAddress: "192.0.2.53" },
				origin: null
			},
			{
				id: "pol-3",
				type: "DNAME_RECORD",
				enabled: true,
				domain: "old.example.com",
				ttl: 60,
				data: { target: "example.com" },
				origin: null
			}
		]
	},
	{
		id: "dns.records.list@legacy:v2-static-dns",
		sample: [
			{ _id: OID("d1"), enabled: true, key: "host-1.example.com", record_type: "A", value: "192.0.2.10", ttl: 300 },
			{ _id: OID("d2"), enabled: true, key: "example.com", record_type: "forward", value: "192.0.2.53" },
			// The controller's own extra fields go through as they were sent; an absent one is not added.
			{ _id: OID("d3"), enabled: false, key: "example.com", record_type: "MX", value: "mail.example.com", port: 25, priority: 10 }
		],
		expected: [
			{ id: OID("d1"), type: "A", enabled: true, domain: "host-1.example.com", ttl: 300, data: { value: "192.0.2.10" }, origin: null },
			{ id: OID("d2"), type: "forward", enabled: true, domain: "example.com", ttl: null, data: { value: "192.0.2.53" }, origin: null },
			{
				id: OID("d3"),
				type: "MX",
				enabled: false,
				domain: "example.com",
				ttl: null,
				data: { value: "mail.example.com", port: 25, priority: 10 },
				origin: null
			}
		]
	},
	{
		// The same reader serves the rest/static-dns row (the same collection on the older path).
		id: "dns.records.list@legacy:rest-static-dns",
		sample: [{ _id: OID("d4"), enabled: true, key: "host-2.example.com", record_type: "A", value: "192.0.2.11" }],
		expected: [
			{ id: OID("d4"), type: "A", enabled: true, domain: "host-2.example.com", ttl: null, data: { value: "192.0.2.11" }, origin: null }
		]
	}
];

/** The write and read-command rows: `vars`/`input`/`form` are the common request, `expected` the exact body this version takes. */
const BUILD_SAMPLES = [
	{
		id: "networks.update@official:networks-id",
		vars: { id: "net-uuid-1" },
		input: { dns: ["198.51.100.53", ""], domain: "Example.COM." },
		detail: {
			id: "net-uuid-1",
			name: "Example LAN",
			vlanId: 20,
			metadata: { origin: "user" },
			ipv4Configuration: {
				hostIpAddress: "192.0.2.1",
				prefixLength: 24,
				dhcpConfiguration: {
					mode: "SERVER",
					leaseTimeSeconds: 86400,
					dnsServerIpAddressesOverride: ["192.0.2.53"],
					domainName: "example.com"
				}
			}
		},
		expected: {
			name: "Example LAN",
			vlanId: 20,
			ipv4Configuration: {
				hostIpAddress: "192.0.2.1",
				prefixLength: 24,
				dhcpConfiguration: {
					mode: "SERVER",
					leaseTimeSeconds: 86400,
					dnsServerIpAddressesOverride: ["198.51.100.53", ""],
					domainName: "example.com"
				}
			}
		}
	},
	{
		id: "networks.update@legacy:rest-networkconf-id",
		input: { dns: ["192.0.2.53", "198.51.100.53"], domain: "Example.COM." },
		expected: {
			dhcpd_dns_enabled: true,
			dhcpd_dns_1: "192.0.2.53",
			dhcpd_dns_2: "198.51.100.53",
			dhcpd_dns_3: "",
			dhcpd_dns_4: "",
			domain_name: "example.com"
		}
	},
	{
		id: "dns.forward.create@official:dns-policies",
		input: { domain: "Example.COM.", target: " 192.0.2.53 ", enabled: false },
		expected: { type: "FORWARD_DOMAIN", enabled: false, domain: "example.com", ipAddress: "192.0.2.53" }
	},
	{
		id: "dns.forward.update@official:dns-policies-id",
		input: { domain: "example.com", target: "192.0.2.53" },
		expected: { type: "FORWARD_DOMAIN", enabled: true, domain: "example.com", ipAddress: "192.0.2.53" }
	},
	{
		id: "dns.forward.create@legacy:v2-static-dns",
		input: { domain: "Example.COM.", target: "192.0.2.53" },
		expected: { enabled: true, key: "example.com", record_type: "forward", value: "192.0.2.53" }
	},
	{
		id: "dns.forward.create@legacy:rest-static-dns",
		input: { domain: "Example.COM.", target: "192.0.2.53", enabled: false },
		expected: { enabled: false, key: "example.com", record_type: "forward", value: "192.0.2.53" }
	},
	{
		id: "dns.forward.update@legacy:v2-static-dns-id",
		input: { domain: "example.com", target: "192.0.2.53" },
		expected: { enabled: true, key: "example.com", record_type: "forward", value: "192.0.2.53" }
	},
	{
		id: "dns.forward.update@legacy:rest-static-dns-id",
		input: { domain: "example.com", target: "192.0.2.53" },
		expected: { enabled: true, key: "example.com", record_type: "forward", value: "192.0.2.53" }
	},
	{
		// One object wrapped as the batch array: the v2 collection's own shape.
		id: "radius.users.create@legacy:v2-batch-add",
		input: { name: "radius-user-1", password: "[secret]", vlan: 30 },
		expected: [{ name: "radius-user-1", password: "[secret]", vlan: 30 }]
	},
	{
		id: "radius.users.create@legacy:rest-radiususer",
		input: [{ name: "radius-user-1" }, { name: "radius-user-2" }],
		expected: [{ name: "radius-user-1" }, { name: "radius-user-2" }]
	},
	{
		// One object per request: the batch goes out as an array of bodies, in order.
		id: "radius.users.create@legacy:rest-account",
		input: [{ name: "radius-user-1" }, { name: "radius-user-2" }],
		expected: [{ name: "radius-user-1" }, { name: "radius-user-2" }]
	},
	{
		// The v2 batch_update path carries no {id}, so a multi-row batch with distinct _ids goes out as given.
		id: "radius.users.update@legacy:v2-batch-update",
		input: [
			{ _id: OID("e1"), name: "radius-user-1" },
			{ _id: OID("e2"), name: "radius-user-2" }
		],
		expected: [
			{ _id: OID("e1"), name: "radius-user-1" },
			{ _id: OID("e2"), name: "radius-user-2" }
		]
	},
	{
		// The batch update whose path carries {id}: the rows' _ids must match the id argument.
		id: "radius.users.update@legacy:rest-radiususer-id",
		vars: { id: OID("e1") },
		input: [{ _id: OID("e1"), name: "radius-user-1" }],
		expected: [{ _id: OID("e1"), name: "radius-user-1" }]
	},
	{
		// The one-object update: the row's _id must match the id argument.
		id: "radius.users.update@legacy:rest-account-id",
		vars: { id: OID("e1") },
		input: { _id: OID("e1"), name: "radius-user-1" },
		expected: { _id: OID("e1"), name: "radius-user-1" }
	},
	{
		id: "clients.fixed.ip.set@legacy:rest-user-id",
		input: { ip: "192.0.2.30", networkId: OID("f1") },
		form: "with-network-id",
		expected: { fixed_ip: "192.0.2.30", use_fixedip: true, network_id: OID("f1") }
	},
	{
		id: "clients.fixed.ip.set@legacy:rest-user-id",
		input: { ip: "192.0.2.30", networkId: OID("f1") },
		form: "without-network-id",
		expected: { fixed_ip: "192.0.2.30", use_fixedip: true }
	},
	{ id: "admins.list@legacy:cmd-sitemgr", input: null, expected: { cmd: "get-admins" } }
];

describe("the contract suite: coverage", () => {
	const readyIds = new Set(ROWS.filter((row) => row.ready).map((row) => row.id));
	const readIds = READ_SAMPLES.map((sample) => sample.id);
	const buildIds = BUILD_SAMPLES.map((sample) => sample.id);

	test("every sample belongs to a ready route that has a reader, and no route is sampled twice in one table", () => {
		for (const id of [...readIds, ...buildIds]) {
			expect(readyIds.has(id), id).toBe(true);
			expect(handlerFor(id), id).not.toBe(null);
		}
		// The fixed-IP write appears twice (one sample per payload form); every other id is sampled once per table.
		const fixedIp = buildIds.filter((id) => id === "clients.fixed.ip.set@legacy:rest-user-id");
		const rest = [...readIds, ...buildIds].filter((id) => id !== "clients.fixed.ip.set@legacy:rest-user-id");
		expect(new Set(rest).size).toBe(rest.length);
		expect(fixedIp).toHaveLength(2);
	});

	test("every ready route either has a sample here or has no reader today", () => {
		for (const id of readyIds) {
			if ([...readIds, ...buildIds].includes(id)) expect(handlerFor(id), id).not.toBe(null);
			else expect(handlerFor(id), `${id} has a reader but no contract sample`).toBe(null);
		}
	});

	test("a route that is not ready has no reader and is never sampled", () => {
		for (const row of ROWS) {
			if (row.ready) continue;
			expect(handlerFor(row.id), row.id).toBe(null);
			expect([readIds, buildIds].flat(), row.id).not.toContain(row.id);
		}
	});
});

describe("the contract suite: reads", () => {
	for (const sample of READ_SAMPLES) {
		test(`${sample.id}: the sample answer gives the expected answer`, () => {
			const handler = handlerFor(sample.id);
			expect(handler?.normalise, sample.id).toBeTypeOf("function");
			expect(handler.normalise(structuredClone(sample.sample)), sample.id).toEqual(sample.expected);
		});
	}
});

describe("the contract suite: writes and read-commands", () => {
	for (const sample of BUILD_SAMPLES) {
		test(`${sample.id}${sample.form ? ` (${sample.form})` : ""}: the common request gives this version's exact request`, async () => {
			const handler = handlerFor(sample.id);
			expect(handler?.build, sample.id).toBeTypeOf("function");
			const reads = [];
			const body = await handler.build({
				vars: sample.vars ?? {},
				input: structuredClone(sample.input),
				form: sample.form ?? null,
				read: async (op, vars) => {
					reads.push([op, vars]);
					expect(sample.detail, sample.id).toBeDefined();
					return structuredClone(sample.detail);
				}
			});
			expect(body, sample.id).toEqual(sample.expected);
			// The one builder that reads first reads the stored network, once, by the id it was given.
			if (sample.id === "networks.update@official:networks-id")
				expect(reads, sample.id).toEqual([["networks.get", { id: sample.vars.id }]]);
			else expect(reads, sample.id).toEqual([]);
		});
	}
});

describe("the contract suite: the design's wrong answers, as today's readers take them", () => {
	// The uniform refusal joins in step 7a (DESIGN-63); these pins say what each reader does today, so the change is deliberate and
	// visible when it lands. `dropped` = the row leaves the list; `kept` = the row passes through with its fields null.
	const EMPTY_ROW = [
		["sites.list@official:sites", "dropped"],
		["sites.list@legacy:stat-sites", "dropped"],
		["networks.list@legacy:rest-networkconf", "kept"],
		["clients.list@official:clients", "kept"],
		["clients.list@legacy:stat-sta", "dropped"],
		["clients.list@legacy:v2-clients-active", "dropped"],
		["devices.list@legacy:v2-device", "kept"],
		["dns.records.list@official:dns-policies", "dropped"],
		["dns.records.list@legacy:v2-static-dns", "kept"],
		["dns.records.list@legacy:rest-static-dns", "kept"]
	];

	test("an empty row object, with no id of its own: dropped or kept with null fields, per reader", () => {
		for (const [id, what] of EMPTY_ROW) {
			const out = handlerFor(id).normalise([{}]);
			if (what === "dropped") expect(out, id).toEqual([]);
			else expect(out, id).not.toEqual([]);
		}
		// The kept rows today, in full: every field the reader sets, null where the row said nothing.
		expect(handlerFor("networks.list@legacy:rest-networkconf").normalise([{}]), "networks.list@legacy").toEqual([
			{
				id: null,
				name: null,
				vlan: null,
				cidr: null,
				gateway: null,
				dhcp: { range: null, leaseSec: null },
				dns: { servers: [], domain: "" },
				kind: null
			}
		]);
		expect(handlerFor("clients.list@official:clients").normalise([{}]), "clients.list@official").toEqual([
			{
				mac: null,
				ip: null,
				hostname: null,
				network: null,
				networkId: null,
				fixed: false,
				active: true,
				id: null,
				type: null,
				access: null,
				uplinkDeviceId: null,
				connectedAt: null
			}
		]);
		expect(handlerFor("dns.records.list@legacy:v2-static-dns").normalise([{}]), "dns.records.list@legacy").toEqual([
			{ id: null, type: null, enabled: false, domain: null, ttl: null, data: { value: null }, origin: null }
		]);
		expect(handlerFor("devices.list@legacy:v2-device").normalise([{}]), "devices.list@legacy:v2").toEqual([{}]);
	});

	test("a body that is not a list — the start page's shape at this layer — passes through as it came", () => {
		// The walk never hands a reader a start page today: the closure refuses a body that is not JSON first. This characterises the
		// reader alone, as step 7a will make it refuse.
		const startPage = "<!DOCTYPE html><title>UniFi</title>";
		for (const [id] of EMPTY_ROW) expect(handlerFor(id).normalise(startPage), id).toBe(startPage);
	});

	test("a list where no row has its id: the same per-reader outcome as the empty row", () => {
		// The id (or MAC) is the one field the design requires; today only some readers drop a row without it.
		expect(handlerFor("sites.list@official:sites").normalise([{ name: "no id" }]), "sites.list@official").toEqual([]);
		expect(handlerFor("clients.list@legacy:stat-sta").normalise([{ hostname: "no mac" }]), "clients.list@legacy:stat-sta").toEqual([]);
		expect(handlerFor("dns.records.list@official:dns-policies").normalise([{ domain: "no type" }]), "dns.records.list@official").toEqual(
			[]
		);
		expect(handlerFor("networks.list@legacy:rest-networkconf").normalise([{ name: "no id" }]), "networks.list@legacy").not.toEqual([]);
	});
});

describe("the contract suite: what today's readers refuse", () => {
	test("a RADIUS batch body refuses no rows, a non-object row, and an empty batch", () => {
		const build = handlerFor("radius.users.create@legacy:v2-batch-add").build;
		expect(() => build({ input: [] })).toThrow(ValidationError);
		expect(() => build({ input: "radius-user-1" })).toThrow(/one row object or a non-empty array/);
		expect(() => build({ input: [null] })).toThrow(ValidationError);
	});

	test("the one-object RADIUS update refuses a second row and an _id that differs from the id argument", () => {
		const build = handlerFor("radius.users.update@legacy:rest-account-id").build;
		expect(() => build({ vars: { id: OID("e1") }, input: [{ _id: OID("e2") }] })).toThrow(/differs from the id argument/);
		expect(() => build({ vars: { id: OID("e1") }, input: [{ name: "a" }, { name: "b" }] })).toThrow(/one row per request/);
		expect(build({ vars: { id: OID("e1") }, input: [{ name: "a" }] })).toEqual({ name: "a" });
	});

	test("the batch RADIUS update passes rows without _id and refuses a differing one", async () => {
		const build = handlerFor("radius.users.update@legacy:rest-radiususer-id").build;
		expect(await build({ vars: { id: OID("e1") }, input: [{ name: "a" }] })).toEqual([{ name: "a" }]);
		expect(() => build({ vars: { id: OID("e1") }, input: [{ _id: OID("e2") }] })).toThrow(/differs from the id argument/);
	});

	test("the fixed-IP write refuses an unknown form and a network id it was not given", () => {
		const build = handlerFor("clients.fixed.ip.set@legacy:rest-user-id").build;
		expect(() => build({ input: { ip: "192.0.2.30", networkId: null }, form: "with-network-id" })).toThrow(/no "with-network-id" form/);
		expect(() => build({ input: { ip: "192.0.2.30" }, form: "once-a-week" })).toThrow(/no "once-a-week" form/);
	});

	test("the network update refuses nothing and sends only dns and domain changes", () => {
		const build = handlerFor("networks.update@legacy:rest-networkconf-id").build;
		expect(build({ input: {} })).toEqual({});
		expect(build({ input: { dns: null, domain: null } })).toEqual({
			dhcpd_dns_enabled: false,
			dhcpd_dns_1: "",
			dhcpd_dns_2: "",
			dhcpd_dns_3: "",
			dhcpd_dns_4: "",
			domain_name: ""
		});
	});
});

describe("the contract suite: the design's wrong answers are refused (lib-unifi#63 step 7a)", () => {
	// The data check — `classify` against the row's own `valid` spec — refuses a start page, `{}` and a list whose no row has the
	// required field, for every ready row that states its shape, whatever lane or driver serves it: the design's "the same tests for
	// every driver". A row without a `valid` spec is checked no further; the official rows state none yet (their page shape is checked
	// at the transport layer, see data-check.test.vitest.mjs). `classify` unit rows are covered there too; this block checks the real
	// table.
	const checked = ROWS.filter((row) => row.ready && row.valid);
	const startPage = "<!DOCTYPE html><title>UniFi</title>";
	const listOf = (row, rows) => (row.valid.list === "$" ? rows : { [row.valid.list]: rows });

	test("every ready row that states its shape refuses a start page", () => {
		expect(checked.length).toBeGreaterThan(0);
		for (const row of checked) expect(classify({ body: startPage }, { row }).outcome, row.id).toBe("wrong-data");
	});

	test("every ready row that states its shape refuses `{}`", () => {
		for (const row of checked) expect(classify({ body: {} }, { row }).outcome, row.id).toBe("wrong-data");
	});

	test("every ready row that states its shape refuses a list whose no row has the required field (S7-1)", () => {
		for (const row of checked) {
			const [field] = Object.keys(row.valid.row);
			expect(field, row.id).toBeTypeOf("string");
			expect(classify({ body: listOf(row, [{ untouched: true }]) }, { row }).outcome, row.id).toBe("wrong-data");
		}
	});

	test("an empty list in the right place is not wrong, on every ready row that states its shape", () => {
		// The admins rows answer their empty list as `empty` (an empty admin list proves nothing), the rest as `answered`; neither is wrong.
		for (const row of checked) expect(classify({ body: listOf(row, []) }, { row }).outcome, row.id).not.toBe("wrong-data");
	});
});
