/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/enrich-writes.test.vitest.mjs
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
 * @fileoverview Writes and dry runs never see an enriched object and never send an enrichment read (CLDMV/lib-unifi#31).
 */

import { afterEach, describe, expect, test } from "vitest";
import { legacyRoutes } from "./helpers/routes.mjs";
import {
	BOTH,
	DEFAULT_NET_ID,
	LEGACY,
	OFFICIAL,
	clientDetailReads,
	legacyNetworkReads,
	networkDetailReads,
	officialWithDetails,
	open,
	since
} from "./helpers/enrich.mjs";

const opened = [];
const start = async (...args) => {
	const result = await open(...args);
	opened.push(result.unifi);
	return result;
};
afterEach(async () => {
	for (const unifi of opened.splice(0)) await unifi.slothlet.shutdown();
});

describe("networks.update", () => {
	test("the dry-run body, after a networks.list, carries no derived key", async () => {
		const { unifi } = await start(officialWithDetails(), OFFICIAL);
		await unifi.networks.list();
		const plan = await unifi.networks.update(DEFAULT_NET_ID, { dns: ["192.0.2.166"] }, { dryRun: true });
		const dhcp = plan.request.body.ipv4Configuration.dhcpConfiguration;
		expect(dhcp).toEqual({
			mode: "SERVER",
			domainName: "lan.example.com",
			leaseTimeSeconds: 86400,
			dnsServerIpAddressesOverride: ["192.0.2.166"]
		});
		expect(JSON.stringify(plan.request.body)).not.toContain('enabled":true');
		expect(plan.request.body).not.toHaveProperty("dhcp");
	});

	test("the real PUT body is the same", async () => {
		const { unifi, fetch } = await start(officialWithDetails(), OFFICIAL);
		await unifi.networks.list();
		await unifi.networks.update(DEFAULT_NET_ID, { dns: ["192.0.2.166"] });
		const put = fetch.calls.find((call) => call.method === "PUT");
		expect(JSON.parse(put.body).ipv4Configuration.dhcpConfiguration).not.toHaveProperty("enabled");
	});

	test("a dry run sends no enrichment read", async () => {
		const { unifi, fetch } = await start(officialWithDetails(), OFFICIAL);
		await unifi.capabilities();
		const mark = fetch.calls.length;
		await unifi.networks.update(DEFAULT_NET_ID, { dns: ["192.0.2.166"] }, { dryRun: true });
		const calls = since(fetch, mark);
		expect(clientDetailReads(calls)).toHaveLength(0);
		// The update reads the one network it rewrites, and nothing else.
		expect(networkDetailReads(calls)).toHaveLength(1);
		expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0);
	});
});

describe("clients.fixed.ip.set", () => {
	test("a dry run reads no client detail and no network", async () => {
		const { unifi, fetch } = await start([...officialWithDetails(), ...legacyRoutes()], BOTH);
		await unifi.capabilities();
		const mark = fetch.calls.length;
		await unifi.clients.fixed.ip.set("00:00:5e:00:53:01", "192.0.2.10", { dryRun: true });
		const calls = since(fetch, mark);
		expect(clientDetailReads(calls)).toHaveLength(0);
		expect(networkDetailReads(calls)).toHaveLength(0);
		expect(legacyNetworkReads(calls)).toHaveLength(0);
	});

	test("a legacy-only dry run sends only the reads it always did", async () => {
		const { unifi, fetch } = await start(legacyRoutes(), LEGACY);
		await unifi.capabilities();
		const mark = fetch.calls.length;
		await unifi.clients.fixed.ip.set("00:00:5e:00:53:01", "192.0.2.10", { dryRun: true });
		expect(legacyNetworkReads(since(fetch, mark))).toHaveLength(0);
	});
});
