/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/network-repair-47.test.vitest.mjs
 *	@Date: 2026-12-11T17:41:24-08:00 (1797039684)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-11T17:41:24-08:00 (1797039684)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A padded host address on the legacy `ipaddr` + `ipaddr_subnet` pair or on the official `hostIpAddress` is trimmed
 * and canonicalised, then placed, the way `ip_subnet` already is (CLDMV/lib-unifi#47). Hand-written rows, documentation addresses.
 */

import { describe, expect, test } from "vitest";
import { legacyNetworkFromRow, officialNetworkFromDetail } from "../src/lib/normalize/network.mjs";

const official = (hostIpAddress, prefixLength = 24) =>
	officialNetworkFromDetail({ id: "n", name: "Net", ipv4Configuration: { hostIpAddress, prefixLength } });
const pair = (ipaddr, ipaddr_subnet = "255.255.255.0") =>
	legacyNetworkFromRow({ _id: "n", name: "Net", purpose: "corporate", ipaddr, ipaddr_subnet });

describe("the legacy ipaddr + ipaddr_subnet pair", () => {
	test.each([
		["leading whitespace", " 192.0.2.3", "192.0.2.3", "192.0.2.0/24"],
		["trailing whitespace", "192.0.2.3 ", "192.0.2.3", "192.0.2.0/24"],
		["leading zeros (cidr pinned: it already worked; the gateway is new)", "192.000.002.003", "192.0.2.3", "192.0.2.0/24"],
		["both", " 198.051.100.129 ", "198.51.100.129", "198.51.100.0/24"]
	])("%s is repaired before it is placed, cidr and gateway", (_label, ipaddr, gateway, cidr) => {
		expect(pair(ipaddr)).toMatchObject({ cidr, gateway });
	});

	test("a padded host on a /25 is masked after the repair", () => {
		expect(pair(" 198.51.100.129", "255.255.255.128")).toMatchObject({ cidr: "198.51.100.128/25", gateway: "198.51.100.129" });
	});

	test.each([
		["an octet over 255", " 192.0.2.256"],
		["a hostname", " doc-host "],
		["an empty string", ""],
		["whitespace only", "   "]
	])("still gives a null cidr for %s, and the gateway is passed on as sent", (_label, ipaddr) => {
		expect(pair(ipaddr)).toMatchObject({ cidr: null, gateway: ipaddr });
	});
});

describe("the official hostIpAddress", () => {
	test.each([
		["leading whitespace", " 192.0.2.3", "192.0.2.3", "192.0.2.0/24"],
		["trailing whitespace", "192.0.2.3 ", "192.0.2.3", "192.0.2.0/24"],
		["leading zeros (cidr pinned: it already worked; the gateway is new)", "192.000.002.003", "192.0.2.3", "192.0.2.0/24"],
		["both", " 198.051.100.129 ", "198.51.100.129", "198.51.100.0/24"]
	])("%s is repaired before it is placed, cidr and gateway", (_label, host, gateway, cidr) => {
		expect(official(host)).toMatchObject({ cidr, gateway });
	});

	test("a padded host with a /28 prefix is masked after the repair", () => {
		expect(official("203.0.113.5 ", 28)).toMatchObject({ cidr: "203.0.113.0/28", gateway: "203.0.113.5" });
	});

	test.each([
		["an octet over 255", " 192.0.2.256"],
		["a hostname", " doc-host "],
		["an empty string", ""]
	])("still gives a null cidr for %s, and the gateway is passed on as sent", (_label, host) => {
		expect(official(host)).toMatchObject({ cidr: null, gateway: host });
	});

	test("a prefix outside 0-32 gives a null cidr and a repaired gateway", () => {
		expect(official(" 192.0.2.3", 33)).toMatchObject({ cidr: null, gateway: "192.0.2.3" });
	});
});
