/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/network-cidr-form.test.vitest.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:00:00-08:00 (1796889600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { legacyNetworkFromRow, officialNetworkFromDetail } from "../src/lib/normalize/network.mjs";

const official = (hostIpAddress, prefixLength) =>
	officialNetworkFromDetail({ id: "n", name: "Net", ipv4Configuration: { hostIpAddress, prefixLength } });
const pair = (ipaddr, ipaddr_subnet) => legacyNetworkFromRow({ _id: "n", name: "Net", purpose: "corporate", ipaddr, ipaddr_subnet });

describe("cidr is the network form on every path, gateway stays the host", () => {
	describe("official lane", () => {
		test.each([
			["192.0.2.1", 24, "192.0.2.0/24"],
			["198.51.100.129", 25, "198.51.100.128/25"],
			["203.0.113.5", 28, "203.0.113.0/28"],
			["192.0.2.3", 31, "192.0.2.2/31"],
			["192.0.2.5", 32, "192.0.2.5/32"],
			["192.0.2.5", 0, "0.0.0.0/0"]
		])("host %s/%i gives cidr %s and keeps the host as gateway", (host, prefix, cidr) => {
			expect(official(host, prefix)).toMatchObject({ cidr, gateway: host });
		});

		test("a host address that is not IPv4 gives a null cidr and does not throw", () => {
			expect(official("not-an-address", 24)).toMatchObject({ cidr: null, gateway: "not-an-address" });
			expect(official("192.0.2.256", 24)).toMatchObject({ cidr: null });
		});

		test("a prefix outside 0-32 or not an integer gives a null cidr", () => {
			expect(official("192.0.2.1", 33).cidr).toBeNull();
			expect(official("192.0.2.1", -1).cidr).toBeNull();
			expect(official("192.0.2.1", 24.5).cidr).toBeNull();
		});
	});

	describe("legacy ipaddr + ipaddr_subnet pair", () => {
		test.each([
			["192.0.2.1", "255.255.255.0", "192.0.2.0/24"],
			["198.51.100.129", "255.255.255.128", "198.51.100.128/25"],
			["192.0.2.3", "255.255.255.254", "192.0.2.2/31"],
			["192.0.2.5", "255.255.255.255", "192.0.2.5/32"],
			["192.0.2.5", "0.0.0.0", "0.0.0.0/0"]
		])("host %s with mask %s gives cidr %s and keeps the host as gateway", (host, mask, cidr) => {
			expect(pair(host, mask)).toMatchObject({ cidr, gateway: host });
		});

		test("a non-contiguous mask or an ipaddr that is not IPv4 gives a null cidr", () => {
			expect(pair("192.0.2.1", "255.0.255.0").cidr).toBeNull();
			expect(pair("not-an-address", "255.255.255.0")).toMatchObject({ cidr: null, gateway: "not-an-address" });
		});
	});

	describe("legacy ip_subnet", () => {
		test("stays the network form with the host as gateway", () => {
			expect(legacyNetworkFromRow({ name: "a", ip_subnet: "192.0.2.3/31" })).toMatchObject({ cidr: "192.0.2.2/31", gateway: "192.0.2.3" });
		});

		test("leading-zero octets are read as decimal", () => {
			expect(legacyNetworkFromRow({ name: "a", ip_subnet: "192.000.002.010/24" })).toMatchObject({
				cidr: "192.0.2.0/24",
				gateway: "192.0.2.10"
			});
		});
	});
});
