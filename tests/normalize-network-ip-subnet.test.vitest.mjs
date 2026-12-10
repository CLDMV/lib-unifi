/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/normalize-network-ip-subnet.test.vitest.mjs
 *	@Date: 2026-12-09T21:28:10-08:00 (1796880490)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T21:32:02-08:00 (1796880722)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { legacyNetworkFromRow } from "../src/lib/normalize/network.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const rows = fixture("legacy/networkconf-ip-subnet").data;
const byName = (name) => legacyNetworkFromRow(rows.find((row) => row.name === name));

describe("legacyNetworkFromRow: ip_subnet (the real controller shape)", () => {
	test("a /24 row: the gateway is the host part, the cidr is the network address", () => {
		expect(byName("Corporate")).toMatchObject({ gateway: "192.0.2.1", cidr: "192.0.2.0/24", kind: "corporate" });
	});

	test("host bits are masked for a prefix that is not on an octet boundary", () => {
		expect(byName("Guest")).toMatchObject({ gateway: "198.51.100.129", cidr: "198.51.100.128/25", vlan: 30 });
		expect(byName("Remote Users")).toMatchObject({ gateway: "203.0.113.1", cidr: "203.0.113.0/28" });
	});

	test("the DHCP range still comes from the row", () => {
		expect(byName("Corporate").dhcp).toEqual({ range: ["192.0.2.100", "192.0.2.199"], leaseSec: 86400 });
	});

	test("a WAN row is dropped", () => {
		expect(byName("WAN")).toBeNull();
	});

	test("a row with neither ip_subnet nor the old pair has a null cidr and gateway", () => {
		expect(legacyNetworkFromRow({ _id: "x", name: "Bare", purpose: "corporate" })).toMatchObject({ cidr: null, gateway: null });
	});
});

describe("legacyNetworkFromRow: the ipaddr + ipaddr_subnet fallback", () => {
	test("an older row without ip_subnet reads the pair", () => {
		const row = { _id: "o", name: "Old", purpose: "corporate", ipaddr: "192.0.2.1", ipaddr_subnet: "255.255.255.0" };
		expect(legacyNetworkFromRow(row)).toMatchObject({ gateway: "192.0.2.1", cidr: "192.0.2.1/24" });
	});

	test("ip_subnet wins when both are present", () => {
		const row = { name: "Both", ip_subnet: "198.51.100.1/24", ipaddr: "192.0.2.1", ipaddr_subnet: "255.255.255.0" };
		expect(legacyNetworkFromRow(row)).toMatchObject({ gateway: "198.51.100.1", cidr: "198.51.100.0/24" });
	});
});

describe("legacyNetworkFromRow: malformed ip_subnet", () => {
	const pair = { ipaddr: "192.0.2.1", ipaddr_subnet: "255.255.255.0" };
	const bad = [
		"192.0.2.1",
		"192.0.2.1/33",
		"192.0.2.1/-1",
		"192.0.2.1/",
		"192.0.2.256/24",
		"not-an-address/24",
		"2001:db8::1/64",
		"192.0.2.1/24/8",
		"",
		42,
		null
	];

	test.each(bad)("%j with the old pair present falls back to the pair", (value) => {
		expect(legacyNetworkFromRow({ name: "Bad", ip_subnet: value, ...pair })).toMatchObject({ gateway: "192.0.2.1", cidr: "192.0.2.1/24" });
	});

	test.each(bad)("%j with no old pair gives null and does not throw", (value) => {
		expect(legacyNetworkFromRow({ name: "Bad", ip_subnet: value })).toMatchObject({ gateway: null, cidr: null });
	});

	test("a /0 and a /32 are valid prefixes", () => {
		expect(legacyNetworkFromRow({ name: "a", ip_subnet: "192.0.2.5/32" })).toMatchObject({ gateway: "192.0.2.5", cidr: "192.0.2.5/32" });
		expect(legacyNetworkFromRow({ name: "b", ip_subnet: "192.0.2.5/0" })).toMatchObject({ gateway: "192.0.2.5", cidr: "0.0.0.0/0" });
	});
});
