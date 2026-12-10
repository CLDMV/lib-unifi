/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/enrich-rules.test.vitest.mjs
 *	@Date: 2026-12-10T06:27:35-08:00 (1796912855)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T06:27:35-08:00 (1796912855)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The pure derivations of the enrichment layer (CLDMV/lib-unifi#31): one `describe` per rule, with every edge the design lists.
 */

import { describe, expect, test } from "vitest";
import {
	dhcpEnabledOf,
	hostnameOf,
	isWiredOf,
	legacyTypeOf,
	onlineOf,
	placeOnNetwork,
	prepareNetworks,
	readOnline
} from "../src/lib/enrich/rules.mjs";

describe("hostnameOf", () => {
	test("takes the raw name when the normalised hostname is null", () => {
		expect(hostnameOf(null, { name: "printer" })).toBe("printer");
	});

	test("never replaces a hostname the row has", () => {
		expect(hostnameOf("kept", { name: "printer" })).toBe("kept");
	});

	test("an empty, blank or non-string name stays null", () => {
		expect(hostnameOf(null, { name: "" })).toBeNull();
		expect(hostnameOf(null, { name: "   " })).toBeNull();
		expect(hostnameOf(null, { name: 7 })).toBeNull();
		expect(hostnameOf(null, {})).toBeNull();
		expect(hostnameOf(null, undefined)).toBeNull();
	});
});

describe("legacyTypeOf", () => {
	test("is_wired true is wired, false is wireless", () => {
		expect(legacyTypeOf({ is_wired: true })).toBe("wired");
		expect(legacyTypeOf({ is_wired: false })).toBe("wireless");
	});

	test("a missing or non-boolean is_wired gives undefined, not null", () => {
		expect(legacyTypeOf({})).toBeUndefined();
		expect(legacyTypeOf({ is_wired: "true" })).toBeUndefined();
		expect(legacyTypeOf({ is_wired: 1 })).toBeUndefined();
		expect(legacyTypeOf(undefined)).toBeUndefined();
	});
});

describe("isWiredOf", () => {
	test("official: the normalised type decides", () => {
		expect(isWiredOf("official", { type: "wired" }, {})).toBe(true);
		expect(isWiredOf("official", { type: "wireless" }, {})).toBe(false);
	});

	test("official: an unknown type is undefined, and is_wired is not consulted", () => {
		expect(isWiredOf("official", { type: null }, { is_wired: true })).toBeUndefined();
		expect(isWiredOf("official", {}, {})).toBeUndefined();
	});

	test("legacy: is_wired decides, and a type on the row is not consulted", () => {
		expect(isWiredOf("legacy", { type: "wireless" }, { is_wired: true })).toBe(true);
		expect(isWiredOf("legacy", {}, { is_wired: false })).toBe(false);
	});

	test("legacy: a missing or non-boolean is_wired is undefined", () => {
		expect(isWiredOf("legacy", {}, {})).toBeUndefined();
		expect(isWiredOf("legacy", {}, { is_wired: "yes" })).toBeUndefined();
		expect(isWiredOf("legacy", {}, undefined)).toBeUndefined();
	});
});

describe("placeOnNetwork", () => {
	const nets = prepareNetworks([
		{ id: "n-wide", name: "Wide", vlan: null, cidr: "192.0.2.0/24" },
		{ id: "n-lan", name: "Lan", vlan: 1, cidr: "192.0.2.128/25" },
		{ id: "n-iot", name: "IoT", vlan: 20, cidr: "198.51.100.0/24" }
	]);

	test("places an address on the subnet that holds it", () => {
		expect(placeOnNetwork(nets, "198.51.100.21")).toEqual({ id: "n-iot", name: "IoT" });
	});

	test("the most specific subnet wins: a /25 beats the /24 around it", () => {
		expect(placeOnNetwork(nets, "192.0.2.200")).toEqual({ id: "n-lan", name: "Lan" });
		expect(placeOnNetwork(nets, "192.0.2.10")).toEqual({ id: "n-wide", name: "Wide" });
	});

	test("equal prefixes tie by name, then by id", () => {
		const tie = prepareNetworks([
			{ id: "n-2", name: "B", cidr: "203.0.113.0/24" },
			{ id: "n-3", name: "A", cidr: "203.0.113.0/24" },
			{ id: "n-1", name: "A", cidr: "203.0.113.0/24" }
		]);
		expect(placeOnNetwork(tie, "203.0.113.5")).toEqual({ id: "n-1", name: "A" });
	});

	test("no match, no address, a non-IPv4 address and a malformed cidr give null", () => {
		expect(placeOnNetwork(nets, "203.0.113.9")).toBeNull();
		expect(placeOnNetwork(nets, null)).toBeNull();
		expect(placeOnNetwork(nets, undefined)).toBeNull();
		expect(placeOnNetwork(nets, "2001:db8::1")).toBeNull();
		expect(placeOnNetwork(nets, "not an address")).toBeNull();
		expect(placeOnNetwork(prepareNetworks([{ id: "x", name: "X", cidr: "192.0.2.0/99" }]), "192.0.2.1")).toBeNull();
		expect(placeOnNetwork(prepareNetworks([{ id: "x", name: "X", cidr: null }]), "192.0.2.1")).toBeNull();
	});

	test("an empty network list places nothing", () => {
		expect(placeOnNetwork([], "192.0.2.1")).toBeNull();
	});
});

describe("dhcpEnabledOf", () => {
	test("legacy: dhcpd_enabled when it is a boolean", () => {
		expect(dhcpEnabledOf("legacy", {}, { dhcpd_enabled: true })).toBe(true);
		expect(dhcpEnabledOf("legacy", {}, { dhcpd_enabled: false })).toBe(false);
	});

	test("legacy: a missing or non-boolean flag is undefined", () => {
		expect(dhcpEnabledOf("legacy", {}, {})).toBeUndefined();
		expect(dhcpEnabledOf("legacy", {}, { dhcpd_enabled: "true" })).toBeUndefined();
		expect(dhcpEnabledOf("legacy", {}, undefined)).toBeUndefined();
	});

	test("official: SERVER is enabled and RELAY is not", () => {
		expect(dhcpEnabledOf("official", { dhcp: { mode: "SERVER" } }, undefined)).toBe(true);
		expect(dhcpEnabledOf("official", { dhcp: { mode: "RELAY" } }, undefined)).toBe(false);
	});

	test("official: any other mode, a null mode or a missing dhcp object is undefined", () => {
		expect(dhcpEnabledOf("official", { dhcp: { mode: "NONE" } }, undefined)).toBeUndefined();
		expect(dhcpEnabledOf("official", { dhcp: { mode: null } }, undefined)).toBeUndefined();
		expect(dhcpEnabledOf("official", {}, undefined)).toBeUndefined();
	});
});

describe("readOnline", () => {
	test("legacy state 1 is up, any other number is down", () => {
		expect(readOnline({ state: 1 })).toBe(true);
		expect(readOnline({ state: 2 })).toBe(false);
		expect(readOnline({ state: 0 })).toBe(false);
	});

	test("official ONLINE is up in any case, any other string is down", () => {
		expect(readOnline({ state: "ONLINE" })).toBe(true);
		expect(readOnline({ state: "online" })).toBe(true);
		expect(readOnline({ state: "OFFLINE" })).toBe(false);
		expect(readOnline({ state: "offline" })).toBe(false);
	});

	test("no state is null", () => {
		expect(readOnline({})).toBeNull();
		expect(readOnline({ state: null })).toBeNull();
	});
});

describe("onlineOf", () => {
	const NOW = 1_800_000_000_000;
	const nowSeconds = NOW / 1000;

	test("state decides when the row has one", () => {
		expect(onlineOf({ state: 1 }, NOW)).toBe(true);
		expect(onlineOf({ state: 2 }, NOW)).toBe(false);
		expect(onlineOf({ state: "ONLINE" }, NOW)).toBe(true);
		expect(onlineOf({ state: "offline" }, NOW)).toBe(false);
	});

	test("state wins over last_seen", () => {
		expect(onlineOf({ state: 0, last_seen: nowSeconds }, NOW)).toBe(false);
		expect(onlineOf({ state: 1, last_seen: nowSeconds - 5000 }, NOW)).toBe(true);
	});

	test("without a state, a last_seen under 600 seconds ago is online", () => {
		expect(onlineOf({ last_seen: nowSeconds - 599 }, NOW)).toBe(true);
		expect(onlineOf({ last_seen: nowSeconds }, NOW)).toBe(true);
	});

	test("without a state, a last_seen 600 seconds ago or more is offline", () => {
		expect(onlineOf({ last_seen: nowSeconds - 600 }, NOW)).toBe(false);
		expect(onlineOf({ last_seen: nowSeconds - 86_400 }, NOW)).toBe(false);
	});

	test("the clock is the one passed in", () => {
		const row = { last_seen: 1_000 };
		expect(onlineOf(row, 1_000 * 1000 + 599_000)).toBe(true);
		expect(onlineOf(row, 1_000 * 1000 + 600_000)).toBe(false);
	});

	test("a last_seen that is not a finite number is absent, not offline", () => {
		expect(onlineOf({ last_seen: NaN }, NOW)).toBeUndefined();
		expect(onlineOf({ last_seen: Infinity }, NOW)).toBeUndefined();
	});

	test("no state and no numeric last_seen is undefined", () => {
		expect(onlineOf({}, NOW)).toBeUndefined();
		expect(onlineOf({ last_seen: "2026-01-01" }, NOW)).toBeUndefined();
		expect(onlineOf({ state: null, last_seen: null }, NOW)).toBeUndefined();
	});
});
