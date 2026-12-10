/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/enrich-topology.test.vitest.mjs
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
 * @fileoverview `topology.build` enrichment (CLDMV/lib-unifi#42): the MAC the official clients overview lacks is filled from each client's
 * detail, for rows the build read itself and never for rows passed in.
 */

import { afterEach, describe, expect, test } from "vitest";
import { officialRoutes } from "./helpers/routes.mjs";
import { OFFICIAL, PRINTER_ID, THERMOSTAT_ID, SITE_PATH, clientDetailReads, officialWithDetails, open, since } from "./helpers/enrich.mjs";

const opened = [];
const start = async (...args) => {
	const result = await open(...args);
	opened.push(result.unifi);
	return result;
};
afterEach(async () => {
	for (const unifi of opened.splice(0)) await unifi.slothlet.shutdown();
});

const PRINTER_MAC = "00:00:5e:00:53:01";
const THERMOSTAT_MAC = "00:00:5e:00:53:02";

describe("the MAC fill on the official lane", () => {
	test("clients the overview gives no MAC are placed once their detail has supplied it", async () => {
		const { unifi } = await start(officialWithDetails(), OFFICIAL);
		const tree = await unifi.topology.build({ lane: "official" });
		const text = JSON.stringify(tree);
		expect(text).toContain(PRINTER_MAC);
		expect(text).toContain(THERMOSTAT_MAC);
		expect(tree.summary).toMatchObject({ clients: 2, skippedRows: 0 });
	});

	test("a failed detail leaves that client out, and the build still answers", async () => {
		const missing = {
			method: "GET",
			path: `${SITE_PATH}/clients/${THERMOSTAT_ID}`,
			status: 404,
			body: { statusCode: 404, message: "not found" }
		};
		const { unifi } = await start([missing, ...officialWithDetails()], OFFICIAL);
		const tree = await unifi.topology.build({ lane: "official" });
		const text = JSON.stringify(tree);
		expect(text).toContain(PRINTER_MAC);
		expect(text).not.toContain(THERMOSTAT_MAC);
		expect(tree.summary.clients).toBe(1);
		expect((await unifi.capabilities()).enrich.sources["clientMacs@official"].lastRead).toMatchObject({ requested: 2, failed: 1 });
	});

	test("enrich: false reads no detail and the MAC-less clients are skipped", async () => {
		const { unifi, fetch } = await start(officialWithDetails(), OFFICIAL);
		await unifi.capabilities();
		const mark = fetch.calls.length;
		const tree = await unifi.topology.build({ lane: "official", enrich: false });
		expect(clientDetailReads(since(fetch, mark))).toHaveLength(0);
		expect(tree.summary.clients).toBe(0);
		expect(tree.summary.skippedRows).toBe(2);
	});

	test("the instance setting turns it off too, and a call can turn it back on", async () => {
		const { unifi, fetch } = await start(officialWithDetails(), OFFICIAL, { enrich: false });
		await unifi.capabilities();
		let mark = fetch.calls.length;
		await unifi.topology.build({ lane: "official" });
		expect(clientDetailReads(since(fetch, mark))).toHaveLength(0);
		mark = fetch.calls.length;
		const tree = await unifi.topology.build({ lane: "official", enrich: true });
		expect(clientDetailReads(since(fetch, mark))).toHaveLength(2);
		expect(tree.summary.clients).toBe(2);
	});

	test("the detail reads are shared with clients.list through the per-instance cache", async () => {
		const { unifi, fetch } = await start(officialWithDetails(), OFFICIAL);
		await unifi.clients.list();
		const mark = fetch.calls.length;
		await unifi.topology.build({ lane: "official" });
		expect(clientDetailReads(since(fetch, mark))).toHaveLength(0);
	});
});

describe("rows passed in", () => {
	const injected = {
		devices: [
			{
				id: "b1a2b3c4-d5e6-4f7a-8b9c-1a2b3c4d5e6f",
				macAddress: "00:00:5e:00:53:0a",
				name: "AP Office",
				state: "ONLINE",
				features: ["accessPoint"]
			}
		],
		networks: [{ id: "n-1", name: "Default", vlan: 1, cidr: "192.0.2.0/24" }]
	};

	test("are never read for", async () => {
		const { unifi, fetch } = await start(officialWithDetails(), OFFICIAL);
		await unifi.capabilities();
		const mark = fetch.calls.length;
		const tree = await unifi.topology.build({
			rows: { ...injected, clients: [{ id: PRINTER_ID, name: "printer", type: "WIRED", ipAddress: "192.0.2.10" }] }
		});
		expect(clientDetailReads(since(fetch, mark))).toHaveLength(0);
		expect(tree.summary.skippedRows).toBe(1);
	});

	test("a client row's isWired is read as lib-unifi's enriched field", async () => {
		const { unifi } = await start(officialRoutes(), OFFICIAL);
		const tree = await unifi.topology.build({
			rows: { ...injected, clients: [{ id: "c9", macAddress: "00:00:5e:00:53:09", ipAddress: "192.0.2.9", isWired: true }] }
		});
		expect(tree.unattachedClients[0]).toMatchObject({ type: "wired" });
	});

	test("a client row's networkId places it on that network", async () => {
		const { unifi } = await start(officialRoutes(), OFFICIAL);
		const tree = await unifi.topology.build({
			rows: {
				...injected,
				clients: [{ id: "c9", macAddress: "00:00:5e:00:53:09", ipAddress: "203.0.113.9", networkId: "n-1" }]
			}
		});
		expect(tree.unattachedClients[0].network).toMatchObject({ id: "n-1", name: "Default" });
	});
});

describe("the enrich option", () => {
	test("a non-boolean is refused before any request", async () => {
		const { unifi, fetch } = await start(officialWithDetails(), OFFICIAL);
		const mark = fetch.calls.length;
		await expect(unifi.topology.build({ enrich: "yes" })).rejects.toMatchObject({ code: "VALIDATION_ENRICH_INVALID" });
		expect(since(fetch, mark)).toHaveLength(0);
	});

	test("an unknown option is still refused", async () => {
		const { unifi } = await start(officialWithDetails(), OFFICIAL);
		await expect(unifi.topology.build({ enrichh: true })).rejects.toMatchObject({ code: "VALIDATION_TOPOLOGY_OPTIONS" });
	});
});
