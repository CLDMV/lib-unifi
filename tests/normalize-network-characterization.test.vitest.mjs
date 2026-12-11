/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/normalize-network-characterization.test.vitest.mjs
 *	@Date: 2026-12-10T17:30:00-08:00 (1796952600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T17:30:00-08:00 (1796952600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { legacyNetworkFromRow } from "../src/lib/normalize/network.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

// The golden file holds what legacyNetworkFromRow answered on origin/dev (69c9843) for each input below, in this order. The conversion to
// `firstOf` must not change one byte of it.
const inputs = [
	...read("./fixtures/legacy/networkconf.json").data,
	...read("./fixtures/legacy/networkconf-ip-subnet.json").data,
	...read("./fixtures/normalize/legacy-network-rows.json").rows
];
const golden = read("./fixtures/normalize/legacy-network-golden.json").outputs;

describe("legacyNetworkFromRow is unchanged by the field-level fallback helper", () => {
	test("the golden file covers every input", () => {
		expect(golden).toHaveLength(inputs.length);
	});

	test("the byte-identical output for every fixture row and every characterization row", () => {
		const actual = inputs.map((row) => legacyNetworkFromRow(row));
		expect(JSON.stringify(actual)).toBe(JSON.stringify(golden));
	});

	test.each(inputs.map((row, index) => [index, row]))("row %i matches its golden output", (index, row) => {
		expect(JSON.parse(JSON.stringify(legacyNetworkFromRow(row)))).toEqual(golden[index]);
	});

	test("both shapes on one row read ip_subnet first", () => {
		const out = legacyNetworkFromRow({
			_id: "x",
			purpose: "corporate",
			ip_subnet: "192.0.2.1/24",
			ipaddr: "203.0.113.9",
			ipaddr_subnet: "255.255.255.248"
		});
		expect(out).toMatchObject({ cidr: "192.0.2.0/24", gateway: "192.0.2.1" });
	});

	test("a malformed ip_subnet falls back to the older pair", () => {
		const out = legacyNetworkFromRow({
			_id: "x",
			purpose: "corporate",
			ip_subnet: "192.0.2.1/33",
			ipaddr: "198.51.100.1",
			ipaddr_subnet: "255.255.255.0"
		});
		expect(out).toMatchObject({ cidr: "198.51.100.0/24", gateway: "198.51.100.1" });
	});

	test("a row with neither shape has a null cidr and gateway", () => {
		expect(legacyNetworkFromRow({ _id: "x", purpose: "corporate" })).toMatchObject({ cidr: null, gateway: null });
	});

	test("the output names no source: nothing new is surfaced", () => {
		expect(Object.keys(legacyNetworkFromRow({ _id: "x", purpose: "corporate", ip_subnet: "192.0.2.1/24" })).sort()).toEqual(
			["cidr", "dhcp", "dns", "gateway", "id", "kind", "name", "vlan"].sort()
		);
	});
});
