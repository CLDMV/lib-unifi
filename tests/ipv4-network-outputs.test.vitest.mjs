/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/ipv4-network-outputs.test.vitest.mjs
 *	@Date: 2026-12-11T19:30:00-08:00 (1797046200)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-11T19:30:00-08:00 (1797046200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A network's DHCP DNS servers and DHCP range come back in canonical IPv4 form, and as sent when they are not IPv4
 * (CLDMV/lib-unifi#53). Hand-written rows and documentation addresses only (RFC 5737).
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyNetworkFromRow, officialNetworkFromDetail } from "../src/lib/normalize/network.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_ROW = {
	_id: "n1",
	name: "doc-net",
	purpose: "corporate",
	ip_subnet: "192.0.2.1/24",
	dhcpd_enabled: true,
	dhcpd_start: " 192.0.2.010 ",
	dhcpd_stop: "192.000.002.199",
	dhcpd_dns_enabled: true,
	dhcpd_dns_1: " 192.0.2.002",
	dhcpd_dns_2: "198.051.100.002 ",
	dhcpd_dns_3: "doc-dns",
	dhcpd_dns_4: ""
};

describe("the legacy network's dns servers and dhcp range", () => {
	test("are canonical when IPv4 and as sent otherwise (an empty server is still dropped)", () => {
		const network = legacyNetworkFromRow(LEGACY_ROW);
		expect(network.dns.servers).toEqual(["192.0.2.2", "198.51.100.2", "doc-dns"]);
		expect(network.dhcp.range).toEqual(["192.0.2.10", "192.0.2.199"]);
	});

	test("a range end that is not IPv4 stays as sent", () => {
		expect(legacyNetworkFromRow({ ...LEGACY_ROW, dhcpd_stop: "doc-host" }).dhcp.range).toEqual(["192.0.2.10", "doc-host"]);
	});

	test("networks.list returns them canonical", async () => {
		const fetch = mockFetch([
			{ path: /\/rest\/networkconf$/, body: { meta: { rc: "ok" }, data: [LEGACY_ROW] } },
			...legacyRoutes({ networkconf: false })
		]);
		const unifi = await createUnifi({
			baseUrl: CONTROLLER,
			fetch,
			credentials: { legacy: { username: "digby", password: "doc-password" } }
		});
		const [network] = await unifi.networks.list();
		expect(network.dns.servers).toEqual(["192.0.2.2", "198.51.100.2", "doc-dns"]);
		expect(network.dhcp.range).toEqual(["192.0.2.10", "192.0.2.199"]);
		await unifi.slothlet.shutdown();
	});
});

describe("the official network's dns servers", () => {
	test("are canonical when IPv4 and as sent otherwise", () => {
		const network = officialNetworkFromDetail({
			id: "11111111-2222-4333-8444-555555555555",
			name: "doc-net",
			ipv4Configuration: {
				hostIpAddress: "192.0.2.1",
				prefixLength: 24,
				dhcpConfiguration: { dnsServerIpAddressesOverride: [" 192.0.2.002 ", "2001:db8::53", "doc-dns", ""] }
			}
		});
		expect(network.dns.servers).toEqual(["192.0.2.2", "2001:db8::53", "doc-dns"]);
	});
});
