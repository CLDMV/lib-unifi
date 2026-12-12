/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/ipv4-helper.test.vitest.mjs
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
 * @fileoverview The one IPv4 reader (`src/lib/ipv4.mjs`, CLDMV/lib-unifi#53): every address is repaired, then validated, by the same rule.
 * Documentation addresses only (RFC 5737).
 */

import { describe, expect, test } from "vitest";
import { canonicalIpv4, cidrOf, ipv4ToNumber, isIpv4, netmaskToPrefix, parseIpv4, prefixOctets, repairedIpv4 } from "../src/lib/ipv4.mjs";
import { canonicalIpv4 as clientCanonical, isIpv4 as clientIsIpv4 } from "../src/lib/normalize/client.mjs";

describe("parseIpv4", () => {
	test.each([
		["a canonical address", "192.0.2.50", "192.0.2.50", 3221226034],
		["surrounding whitespace", " \t192.0.2.50\n", "192.0.2.50", 3221226034],
		["leading zeros read as decimal, never octal", "192.000.002.010", "192.0.2.10", 3221225994],
		["the lowest address", "0.0.0.0", "0.0.0.0", 0],
		["the highest address", "255.255.255.255", "255.255.255.255", 4294967295]
	])("%s", (_label, given, text, number) => {
		expect(parseIpv4(given)).toEqual({ text, number });
	});

	test.each([
		["an octet over 255", "192.0.2.256"],
		["an octet of 3 digits over 255", "999.0.0.1"],
		["four digits in an octet", "192.0.2.0050"],
		["three parts", "192.0.2"],
		["five parts", "192.0.2.50.1"],
		["an empty part", "192.0..50"],
		["a hostname", "doc-host.example.com"],
		["an empty string", ""],
		["only whitespace", "   "],
		["a signed octet", "192.0.2.-5"],
		["a hex octet", "192.0.2.0x10"],
		["inner whitespace", "192. 0.2.50"],
		["an IPv6 literal", "2001:db8::1"],
		["an IPv4-mapped IPv6 literal", "::ffff:192.0.2.1"],
		["a CIDR", "192.0.2.0/24"],
		["a number", 3221226034],
		["null", null],
		["undefined", undefined],
		["an object", { ip: "192.0.2.50" }]
	])("gives null for %s", (_label, given) => {
		expect(parseIpv4(given)).toBeNull();
	});
});

describe("the helpers built on it", () => {
	test("isIpv4 and canonicalIpv4 repair, then validate", () => {
		expect(isIpv4(" 192.0.2.050 ")).toBe(true);
		expect(isIpv4("192.0.2.256")).toBe(false);
		expect(canonicalIpv4(" 192.0.2.050 ")).toBe("192.0.2.50");
		expect(canonicalIpv4("doc-host")).toBeNull();
		expect(canonicalIpv4(7)).toBeNull();
	});

	test("repairedIpv4 canonicalises an address and returns anything else exactly as it came, never null", () => {
		expect(repairedIpv4(" 192.0.2.007")).toBe("192.0.2.7");
		expect(repairedIpv4("doc-host")).toBe("doc-host");
		expect(repairedIpv4("")).toBe("");
		expect(repairedIpv4("2001:db8::1")).toBe("2001:db8::1");
		expect(repairedIpv4(null)).toBeNull();
		expect(repairedIpv4(undefined)).toBeUndefined();
		expect(repairedIpv4(42)).toBe(42);
	});

	test("ipv4ToNumber reads a padded address and refuses a non-address", () => {
		expect(ipv4ToNumber(" 192.000.002.001 ")).toBe(3221225985);
		expect(ipv4ToNumber("192.0.2.256")).toBeNull();
	});

	test("netmaskToPrefix trims, and refuses a mask that is not contiguous", () => {
		expect(netmaskToPrefix(" 255.255.255.0 ")).toBe(24);
		expect(netmaskToPrefix("255.255.255.000")).toBe(24);
		expect(netmaskToPrefix("255.255.255.248")).toBe(29);
		expect(netmaskToPrefix("0.0.0.0")).toBe(0);
		expect(netmaskToPrefix("255.255.255.255")).toBe(32);
		expect(netmaskToPrefix("255.0.255.0")).toBeNull();
		expect(netmaskToPrefix("0.255.255.255")).toBeNull();
		expect(netmaskToPrefix("255.255.255.256")).toBeNull();
		expect(netmaskToPrefix("nonsense")).toBeNull();
		expect(netmaskToPrefix(24)).toBeNull();
	});

	test("cidrOf repairs the host and masks the host bits", () => {
		expect(cidrOf(" 192.0.2.050 ", 24)).toEqual({ host: "192.0.2.50", cidr: "192.0.2.0/24" });
		expect(cidrOf("198.51.100.7", 0)).toEqual({ host: "198.51.100.7", cidr: "0.0.0.0/0" });
		expect(cidrOf("198.51.100.7", 32)).toEqual({ host: "198.51.100.7", cidr: "198.51.100.7/32" });
		expect(cidrOf("192.0.2.1", 33)).toBeNull();
		expect(cidrOf("192.0.2.1", -1)).toBeNull();
		expect(cidrOf("192.0.2.1", 24.5)).toBeNull();
		expect(cidrOf("192.0.2.1", "24")).toBeNull();
		expect(cidrOf("192.0.2.256", 24)).toBeNull();
		expect(cidrOf("doc-host", 24)).toBeNull();
	});

	test("prefixOctets reads exactly the count asked for", () => {
		expect(prefixOctets("198.51", 2)).toEqual([198, 51]);
		expect(prefixOctets(" 198.051 ", 2)).toEqual([198, 51]);
		expect(prefixOctets("198.51.100", 2)).toBeNull();
		expect(prefixOctets("198", 2)).toBeNull();
		expect(prefixOctets("198.256", 2)).toBeNull();
		expect(prefixOctets("198.", 2)).toBeNull();
		expect(prefixOctets(198.51, 2)).toBeNull();
	});

	test("normalize/client.mjs re-exports isIpv4 and canonicalIpv4 so existing imports keep working", () => {
		expect(clientIsIpv4).toBe(isIpv4);
		expect(clientCanonical).toBe(canonicalIpv4);
	});
});
