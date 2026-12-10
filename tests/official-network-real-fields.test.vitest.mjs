/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/official-network-real-fields.test.vitest.mjs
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
 * @fileoverview The official network detail reads `ipv4Configuration.dhcpConfiguration.mode` (CLDMV/lib-unifi#31).
 */

import { describe, expect, test } from "vitest";
import { officialNetworkFromDetail } from "../src/lib/normalize/network.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const detail = fixture("official/network-default");

describe("officialNetworkFromDetail: the real DHCP fields", () => {
	test("mode, lease and domain come from dhcpConfiguration", () => {
		expect(officialNetworkFromDetail(detail)).toMatchObject({
			cidr: "192.0.2.0/24",
			gateway: "192.0.2.1",
			dhcp: { mode: "SERVER", leaseSec: 86400 },
			dns: { servers: [], domain: "lan.example.com" }
		});
	});

	test("a row with no dhcpConfiguration has a null mode", () => {
		expect(officialNetworkFromDetail({ id: "o", name: "Bare" }).dhcp.mode).toBeNull();
	});

	test("the made-up dhcpEnabled flag is not read as the mode", () => {
		const row = { id: "o", ipv4Configuration: { dhcpConfiguration: { dhcpEnabled: true } } };
		expect(officialNetworkFromDetail(row).dhcp.mode).toBeNull();
	});

	test("the normaliser does not derive an enabled flag: that is enrichment", () => {
		expect(officialNetworkFromDetail(detail).dhcp).not.toHaveProperty("enabled");
	});
});
