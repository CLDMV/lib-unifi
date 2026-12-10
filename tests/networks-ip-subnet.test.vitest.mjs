/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/networks-ip-subnet.test.vitest.mjs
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
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const networkconf = { path: /\/rest\/networkconf$/, body: fixture("legacy/networkconf-ip-subnet") };

describe("networks.list on a legacy controller that sends ip_subnet", () => {
	test("cidr and gateway come from ip_subnet, WAN is dropped", async () => {
		const fetch = mockFetch([networkconf, ...legacyRoutes({ networkconf: false })]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const networks = await unifi.networks.list();
		expect(networks.map((network) => [network.name, network.cidr, network.gateway])).toEqual([
			["Corporate", "192.0.2.0/24", "192.0.2.1"],
			["Guest", "198.51.100.128/25", "198.51.100.129"],
			["Remote Users", "203.0.113.0/28", "203.0.113.1"]
		]);
		await unifi.slothlet.shutdown();
	});
});

describe("topology.build on a legacy controller that sends ip_subnet", () => {
	test("a client with no network_id is placed on the network its address falls in", async () => {
		const gateway = { _id: "d1", mac: mac(1), ip: "192.0.2.1", name: "Gateway", type: "udm", model: "UDMPRO", adopted: true, state: 1 };
		const client = { _id: "c1", mac: mac(0x41), ip: "198.51.100.150", hostname: "doc-guest", is_wired: true, sw_mac: mac(1), sw_port: 1 };
		const fetch = mockFetch([
			networkconf,
			{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: [gateway] } },
			{ path: /\/stat\/sta$/, body: { meta: { rc: "ok" }, data: [client] } },
			...legacyRoutes({ networkconf: false, devices: false, sta: false }),
			...officialRoutes({ networks: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const tree = await unifi.topology.build();
		expect(tree.sources.networks).toBe("legacy");
		const placed = tree.roots[0].clients.find((node) => node.mac === mac(0x41));
		expect(placed.network).toEqual({ id: "aaaa00000000400080000000000000a2", name: "Guest", vlan: 30 });
		expect(tree.roots[0].network).toMatchObject({ name: "Corporate" });
		await unifi.slothlet.shutdown();
	});
});
