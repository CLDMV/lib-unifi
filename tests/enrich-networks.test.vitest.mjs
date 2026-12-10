/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/enrich-networks.test.vitest.mjs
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
 * @fileoverview `networks.list` enrichment (CLDMV/lib-unifi#31): `dhcp.enabled` per lane, and the placement cache `networks.list` fills and a
 * network write drops.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { legacyRoutes, officialRoutes } from "./helpers/routes.mjs";
import {
	DEFAULT_NET_ID,
	IOT_NET_ID,
	LEGACY,
	OFFICIAL,
	SITE_PATH,
	networkDetailReads,
	networkconfRoutes,
	officialWithDetails,
	open,
	since
} from "./helpers/enrich.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const opened = [];
const start = async (...args) => {
	const result = await open(...args);
	opened.push(result.unifi);
	return result;
};
afterEach(async () => {
	vi.useRealTimers();
	for (const unifi of opened.splice(0)) await unifi.slothlet.shutdown();
});

const detailWithMode = (id, mode) => {
	const base = fixture(id === DEFAULT_NET_ID ? "official/network-default" : "official/network-iot");
	const dhcp = mode === undefined ? undefined : { ...base.ipv4Configuration.dhcpConfiguration, mode };
	const v4 = { ...base.ipv4Configuration };
	if (dhcp === undefined) delete v4.dhcpConfiguration;
	else v4.dhcpConfiguration = dhcp;
	return { method: "GET", path: `${SITE_PATH}/networks/${id}`, body: { ...base, ipv4Configuration: v4 } };
};

describe("dhcp.enabled", () => {
	test("official: SERVER is enabled, and the normalised mode stays", async () => {
		const { unifi } = await start(officialRoutes(), OFFICIAL);
		const networks = await unifi.networks.list();
		expect(networks.map((network) => network.dhcp)).toEqual([
			{ range: null, mode: "SERVER", enabled: true, leaseSec: 86400 },
			{ range: null, mode: "SERVER", enabled: true, leaseSec: 3600 }
		]);
	});

	test("official: RELAY is not enabled; any other mode, or none, leaves the key out", async () => {
		const routes = [detailWithMode(DEFAULT_NET_ID, "RELAY"), detailWithMode(IOT_NET_ID, "SOMETHING_NEW"), ...officialRoutes()];
		const { unifi } = await start(routes, OFFICIAL);
		const [relay, other] = await unifi.networks.list();
		expect(relay.dhcp).toMatchObject({ mode: "RELAY", enabled: false });
		expect(other.dhcp).toMatchObject({ mode: "SOMETHING_NEW" });
		expect(other.dhcp).not.toHaveProperty("enabled");
		const bare = await (await start([detailWithMode(DEFAULT_NET_ID, undefined), ...officialRoutes()], OFFICIAL)).unifi.networks.list();
		expect(bare[0].dhcp).toEqual({ range: null, mode: null, leaseSec: null });
	});

	test("legacy: dhcpd_enabled when it is a boolean", async () => {
		const rows = fixture("legacy/networkconf").data;
		const changed = rows.map((row, index) => (index === 1 ? { ...row, dhcpd_enabled: false } : row));
		const { unifi } = await start([...networkconfRoutes(changed), ...legacyRoutes()], LEGACY);
		const networks = await unifi.networks.list();
		expect(networks.map((network) => network.dhcp.enabled)).toEqual([true, false]);
	});

	test("legacy: a missing or non-boolean flag leaves the key out", async () => {
		const rows = fixture("legacy/networkconf").data;
		const changed = [
			{ ...rows[0], dhcpd_enabled: undefined },
			{ ...rows[1], dhcpd_enabled: "true" }
		];
		const { unifi } = await start([...networkconfRoutes(changed), ...legacyRoutes()], LEGACY);
		for (const network of await unifi.networks.list()) expect(network.dhcp).not.toHaveProperty("enabled");
	});

	test("enrich: false returns the normalised rows only", async () => {
		const { unifi } = await start(officialRoutes(), OFFICIAL);
		const networks = await unifi.networks.list({ enrich: false });
		expect(networks[0].dhcp).toEqual({ range: null, mode: "SERVER", leaseSec: 86400 });
		const { unifi: legacy } = await start(legacyRoutes(), LEGACY);
		expect((await legacy.networks.list({ enrich: false }))[0].dhcp).not.toHaveProperty("enabled");
	});

	test("a non-boolean enrich is refused before any request", async () => {
		const { unifi, fetch } = await start(officialRoutes(), OFFICIAL);
		const mark = fetch.calls.length;
		await expect(unifi.networks.list({ enrich: 0 })).rejects.toMatchObject({ code: "VALIDATION_ENRICH_INVALID" });
		expect(since(fetch, mark)).toHaveLength(0);
	});
});

describe("the placement cache", () => {
	test("networks.list fills it: a clients.list right after reads no network", async () => {
		const { unifi, fetch } = await start(officialWithDetails(), OFFICIAL);
		await unifi.networks.list();
		const mark = fetch.calls.length;
		const clients = await unifi.clients.list();
		expect(clients[0].networkId).toBe(DEFAULT_NET_ID);
		expect(networkDetailReads(since(fetch, mark))).toHaveLength(0);
	});

	test("enrich: false on networks.list still fills it", async () => {
		const { unifi, fetch } = await start(officialWithDetails(), OFFICIAL);
		await unifi.networks.list({ enrich: false });
		const mark = fetch.calls.length;
		await unifi.clients.list();
		expect(networkDetailReads(since(fetch, mark))).toHaveLength(0);
	});

	test("a network update drops it; a dry run does not", async () => {
		const { unifi, fetch } = await start(officialWithDetails(), OFFICIAL);
		await unifi.networks.list();
		await unifi.networks.update(DEFAULT_NET_ID, { dns: ["192.0.2.166"] }, { dryRun: true });
		let mark = fetch.calls.length;
		await unifi.clients.list();
		expect(networkDetailReads(since(fetch, mark))).toHaveLength(0);
		await unifi.networks.update(DEFAULT_NET_ID, { dns: ["192.0.2.166"] });
		mark = fetch.calls.length;
		await unifi.clients.list();
		// The two network details, read again for the placement (the update's own read is before the mark).
		expect(networkDetailReads(since(fetch, mark))).toHaveLength(2);
	});

	test("a network delete drops it, and so does a create", async () => {
		const { unifi, fetch } = await start(officialWithDetails(), OFFICIAL);
		await unifi.networks.list();
		await unifi.networks.delete(IOT_NET_ID);
		let mark = fetch.calls.length;
		await unifi.clients.list();
		expect(networkDetailReads(since(fetch, mark))).toHaveLength(2);
		await unifi.networks.create({ name: "New", vlanId: 30, management: "GATEWAY", enabled: true });
		mark = fetch.calls.length;
		await unifi.clients.list();
		expect(networkDetailReads(since(fetch, mark))).toHaveLength(2);
	});

	test("a dry run of a delete or a create does not drop it", async () => {
		const { unifi, fetch } = await start(officialWithDetails(), OFFICIAL);
		await unifi.networks.list();
		await unifi.networks.delete(IOT_NET_ID, { dryRun: true });
		await unifi.networks.create({ name: "New", vlanId: 30, management: "GATEWAY", enabled: true }, { dryRun: true });
		const mark = fetch.calls.length;
		await unifi.clients.list();
		expect(networkDetailReads(since(fetch, mark))).toHaveLength(0);
	});

	test("a legacy networks.list fills the legacy lane's cache", async () => {
		const bare = { _id: "e1a2b3c4d5e64f7a8b9c0d1e2f3a4b03", mac: "00:00:5e:00:53:33", ip: "198.51.100.40", hostname: "bare" };
		const body = { meta: { rc: "ok" }, data: [bare] };
		const sta = [
			{ path: "/proxy/network/api/s/default/stat/sta", body },
			{ path: "/api/s/default/stat/sta", body }
		];
		const { unifi, fetch } = await start([...sta, ...legacyRoutes()], LEGACY);
		await unifi.networks.list();
		const mark = fetch.calls.length;
		expect((await unifi.clients.list())[0].network).toBe("IoT");
		expect(since(fetch, mark).filter((call) => call.pathname.endsWith("/rest/networkconf"))).toHaveLength(0);
	});
});
