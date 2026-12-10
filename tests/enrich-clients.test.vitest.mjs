/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/enrich-clients.test.vitest.mjs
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
 * @fileoverview `clients.list` enrichment (CLDMV/lib-unifi#31, #42, #43): the MAC from the client detail, the hostname from `name`, the
 * type and `isWired`, and the network by address; the cost controls (cache, concurrency, off switches) and the failure handling.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { legacyRoutes, mockFetch, officialRoutes } from "./helpers/routes.mjs";
import {
	BOTH,
	DEFAULT_NET_ID,
	IOT_NET_ID,
	LEGACY,
	OFFICIAL,
	PRINTER_ID,
	SITE_PATH,
	THERMOSTAT_ID,
	clientDetailReads,
	legacyNetworkReads,
	networkDetailReads,
	officialWithDetails,
	open,
	since,
	staRoutes
} from "./helpers/enrich.mjs";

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

describe("official lane", () => {
	test("each client gains its MAC (from the detail), hostname (from name), type, isWired and network (from its address)", async () => {
		const { unifi } = await start(officialWithDetails(), OFFICIAL);
		const clients = await unifi.clients.list();
		expect(clients).toEqual([
			{
				mac: "00:00:5e:00:53:01",
				ip: "192.0.2.10",
				hostname: "printer",
				network: "Default",
				networkId: DEFAULT_NET_ID,
				fixed: false,
				active: true,
				id: PRINTER_ID,
				type: "wired",
				isWired: true,
				access: { type: "DEFAULT" },
				uplinkDeviceId: "c2b3c4d5-e6f7-4a8b-9c0d-2b3c4d5e6f7a",
				connectedAt: "2026-11-27T00:00:00Z"
			},
			{
				mac: "00:00:5e:00:53:02",
				ip: "198.51.100.21",
				hostname: "thermostat",
				network: "IoT",
				networkId: IOT_NET_ID,
				fixed: false,
				active: true,
				id: THERMOSTAT_ID,
				type: "wireless",
				isWired: false,
				access: { type: "DEFAULT" },
				uplinkDeviceId: "b1a2b3c4-d5e6-4f7a-8b9c-1a2b3c4d5e6f",
				connectedAt: "2026-11-27T01:00:00Z"
			}
		]);
	});

	test("a second call sends no detail and no network read", async () => {
		const { unifi, fetch } = await start(officialWithDetails(), OFFICIAL);
		await unifi.clients.list();
		const mark = fetch.calls.length;
		const again = await unifi.clients.list();
		expect(again.map((client) => client.mac)).toEqual(["00:00:5e:00:53:01", "00:00:5e:00:53:02"]);
		const calls = since(fetch, mark);
		expect(clientDetailReads(calls)).toHaveLength(0);
		expect(networkDetailReads(calls)).toHaveLength(0);
	});

	test("the first call reads each client's detail once and each network's detail once", async () => {
		const { unifi, fetch } = await start(officialWithDetails(), OFFICIAL);
		await unifi.capabilities();
		const mark = fetch.calls.length;
		await unifi.clients.list();
		const calls = since(fetch, mark);
		expect(
			clientDetailReads(calls)
				.map((call) => call.pathname.split("/").pop())
				.sort()
		).toEqual([PRINTER_ID, THERMOSTAT_ID].sort());
		expect(networkDetailReads(calls)).toHaveLength(2);
	});

	test("capabilities({ refresh: true }) against the same controller keeps both caches", async () => {
		const { unifi, fetch } = await start(officialWithDetails(), OFFICIAL);
		await unifi.clients.list();
		await unifi.capabilities({ refresh: true });
		const mark = fetch.calls.length;
		await unifi.clients.list();
		const calls = since(fetch, mark);
		expect(clientDetailReads(calls)).toHaveLength(0);
		expect(networkDetailReads(calls)).toHaveLength(0);
	});

	test("the networks are read again after five minutes, not before", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
		const { unifi, fetch } = await start(officialWithDetails(), OFFICIAL);
		await unifi.clients.list();
		vi.setSystemTime(new Date("2026-12-10T12:04:59Z"));
		let mark = fetch.calls.length;
		await unifi.clients.list();
		expect(networkDetailReads(since(fetch, mark))).toHaveLength(0);
		vi.setSystemTime(new Date("2026-12-10T12:05:01Z"));
		mark = fetch.calls.length;
		await unifi.clients.list();
		expect(networkDetailReads(since(fetch, mark))).toHaveLength(2);
		// The MACs are keyed to the epoch, not the clock.
		expect(clientDetailReads(since(fetch, mark))).toHaveLength(0);
	});

	test("at most 4 detail reads are in flight at once", async () => {
		const many = Array.from({ length: 9 }, (_, index) => {
			const n = String(index + 1).padStart(2, "0");
			return { id: `d0000000-0000-4000-8000-0000000000${n}`, name: `host-${n}`, type: "WIRED", ipAddress: `192.0.2.${100 + index}` };
		});
		const details = many.map((row, index) => ({
			method: "GET",
			path: `${SITE_PATH}/clients/${row.id}`,
			body: { ...row, macAddress: `00:00:5e:00:54:${String(index + 1).padStart(2, "0")}` }
		}));
		const page = { offset: 0, limit: 200, count: many.length, totalCount: many.length, data: many };
		const inner = mockFetch([{ method: "GET", path: `${SITE_PATH}/clients`, body: page }, ...details, ...officialRoutes()]);
		let active = 0;
		let peak = 0;
		const gated = async (url, init) => {
			const isDetail = /\/clients\/d0000000-/.test(String(url));
			if (!isDetail) return inner(url, init);
			active += 1;
			peak = Math.max(peak, active);
			try {
				await new Promise((resolve) => setTimeout(resolve, 15));
				return await inner(url, init);
			} finally {
				active -= 1;
			}
		};
		gated.calls = inner.calls;
		const { unifi } = await start(null, OFFICIAL, { fetch: gated });
		const clients = await unifi.clients.list();
		expect(clients).toHaveLength(9);
		expect(clients.every((client) => /^00:00:5e:00:54:\d\d$/.test(client.mac))).toBe(true);
		expect(peak).toBeGreaterThan(1);
		expect(peak).toBeLessThanOrEqual(4);
	});

	test("a detail that fails leaves that client's MAC null, records it, and the list still answers", async () => {
		const missing = {
			method: "GET",
			path: `${SITE_PATH}/clients/${THERMOSTAT_ID}`,
			status: 404,
			body: { statusCode: 404, message: "not found" }
		};
		const { unifi } = await start([missing, ...officialWithDetails()], OFFICIAL);
		const clients = await unifi.clients.list();
		expect(clients.map((client) => client.mac)).toEqual(["00:00:5e:00:53:01", null]);
		expect(clients[1]).toMatchObject({ hostname: "thermostat", network: "IoT" });
		const report = (await unifi.capabilities()).enrich.sources["clientMacs@official"];
		expect(report.cached).toBe(1);
		expect(report.lastRead).toMatchObject({ requested: 2, failed: 1 });
		expect(report.lastError).not.toBeNull();
		expect(JSON.stringify(report)).not.toContain(THERMOSTAT_ID);
	});

	test("a detail with a malformed MAC or another id leaves the MAC null", async () => {
		const odd = [
			{ method: "GET", path: `${SITE_PATH}/clients/${PRINTER_ID}`, body: { id: PRINTER_ID, macAddress: "not-a-mac" } },
			{
				method: "GET",
				path: `${SITE_PATH}/clients/${THERMOSTAT_ID}`,
				body: { id: "e0000000-0000-4000-8000-000000000001", macAddress: "00:00:5e:00:53:99" }
			}
		];
		const { unifi } = await start([...odd, ...officialRoutes()], OFFICIAL);
		expect((await unifi.clients.list()).map((client) => client.mac)).toEqual([null, null]);
	});

	test("a refused networks read leaves networkId and network null, and is recorded", async () => {
		const failing = {
			method: "GET",
			path: `${SITE_PATH}/networks`,
			status: 500,
			body: { statusCode: 500, message: "boom" },
			match: ({ url }) => url.searchParams.get("limit") !== "1"
		};
		const { unifi } = await start([failing, ...officialWithDetails()], OFFICIAL);
		const clients = await unifi.clients.list();
		expect(clients.map((client) => [client.mac, client.networkId, client.network])).toEqual([
			["00:00:5e:00:53:01", null, null],
			["00:00:5e:00:53:02", null, null]
		]);
		const source = (await unifi.capabilities()).enrich.sources["networks@official"];
		expect(source.status).toBe("failed");
		expect(source.error).not.toBeNull();
	});

	test("a failed networks read is tried again on the next call", async () => {
		let failing = true;
		const flaky = {
			method: "GET",
			path: `${SITE_PATH}/networks`,
			status: 500,
			body: { statusCode: 500, message: "boom" },
			match: ({ url }) => failing && url.searchParams.get("limit") !== "1"
		};
		const { unifi } = await start([flaky, ...officialWithDetails()], OFFICIAL);
		expect((await unifi.clients.list())[0].networkId).toBeNull();
		failing = false;
		expect((await unifi.clients.list())[0].networkId).toBe(DEFAULT_NET_ID);
	});

	test("concurrent calls share one networks read", async () => {
		const { unifi, fetch } = await start(officialWithDetails(), OFFICIAL);
		await unifi.capabilities();
		const mark = fetch.calls.length;
		await Promise.all([unifi.clients.list(), unifi.clients.list(), unifi.clients.list()]);
		expect(networkDetailReads(since(fetch, mark))).toHaveLength(2);
	});
});

describe("legacy lane", () => {
	const wired = {
		_id: "e1a2b3c4d5e64f7a8b9c0d1e2f3a4b01",
		mac: "00:00:5e:00:53:31",
		ip: "192.0.2.31",
		hostname: "wired-box",
		network: "Default",
		is_wired: true
	};
	const wireless = {
		_id: "e1a2b3c4d5e64f7a8b9c0d1e2f3a4b02",
		mac: "00:00:5e:00:53:32",
		ip: "198.51.100.32",
		name: "phone",
		network: "IoT",
		is_wired: false
	};

	test("type and isWired come from is_wired; rows without it gain neither key", async () => {
		const { unifi } = await start([...staRoutes([wired, wireless]), ...legacyRoutes()], LEGACY);
		const [a, b] = await unifi.clients.list();
		expect(a).toMatchObject({ type: "wired", isWired: true, hostname: "wired-box" });
		expect(b).toMatchObject({ type: "wireless", isWired: false, hostname: "phone" });
		const [plain] = await (await start(legacyRoutes(), LEGACY)).unifi.clients.list();
		expect(plain).not.toHaveProperty("type");
		expect(plain).not.toHaveProperty("isWired");
	});

	test("a non-boolean is_wired adds nothing", async () => {
		const { unifi } = await start([...staRoutes([{ ...wired, is_wired: "yes" }]), ...legacyRoutes()], LEGACY);
		const [row] = await unifi.clients.list();
		expect(row).not.toHaveProperty("type");
		expect(row).not.toHaveProperty("isWired");
	});

	test("rows that name their network send no request beyond the list", async () => {
		const { unifi, fetch } = await start(legacyRoutes(), LEGACY);
		await unifi.capabilities();
		const mark = fetch.calls.length;
		await unifi.clients.list();
		const calls = since(fetch, mark);
		expect(legacyNetworkReads(calls)).toHaveLength(0);
		expect(calls.filter((call) => call.pathname.startsWith("/proxy/network/integration"))).toHaveLength(0);
	});

	test("a row that names no network is placed by its address on the legacy networks", async () => {
		const bare = { _id: "e1a2b3c4d5e64f7a8b9c0d1e2f3a4b03", mac: "00:00:5e:00:53:33", ip: "198.51.100.40", hostname: "bare" };
		const { unifi } = await start([...staRoutes([bare]), ...legacyRoutes()], LEGACY);
		const [row] = await unifi.clients.list();
		expect(row).toMatchObject({ network: "IoT", networkId: "66666666777748888899000000000000" });
	});

	test("a row's own network name is never replaced, and costs no read", async () => {
		const named = { ...wired, ip: "198.51.100.5", network: "Default" };
		const { unifi, fetch } = await start([...staRoutes([named]), ...legacyRoutes()], LEGACY);
		await unifi.capabilities();
		const mark = fetch.calls.length;
		const [row] = await unifi.clients.list();
		expect(row).toMatchObject({ network: "Default", networkId: null });
		expect(legacyNetworkReads(since(fetch, mark))).toHaveLength(0);
	});

	test("a legacy row with no address and no network stays null", async () => {
		const nothing = { _id: "e1a2b3c4d5e64f7a8b9c0d1e2f3a4b04", mac: "00:00:5e:00:53:34" };
		const { unifi } = await start([...staRoutes([nothing]), ...legacyRoutes()], LEGACY);
		const [row] = await unifi.clients.list();
		expect(row).toMatchObject({ network: null, networkId: null, hostname: null });
	});

	test("the offline records of active:false get the legacy derivations", async () => {
		const records = {
			meta: { rc: "ok" },
			data: [
				{ _id: "f1a2b3c4d5e64f7a8b9c0d1e2f3a4b01", mac: "00:00:5e:00:53:41", name: "offline-box", is_wired: true, last_ip: "198.51.100.77" }
			]
		};
		const routes = [
			{ path: "/proxy/network/api/s/default/rest/user", body: records },
			{ path: "/api/s/default/rest/user", body: records },
			...legacyRoutes()
		];
		const { unifi } = await start(routes, LEGACY);
		const row = (await unifi.clients.list({ active: false })).find((client) => client.mac === "00:00:5e:00:53:41");
		expect(row).toMatchObject({ active: false, hostname: "offline-box", type: "wired", isWired: true, network: "IoT" });
	});
});

describe("both lanes", () => {
	test("the legacy record's name wins over the placed one, and the fixed IP merges by the detail's MAC", async () => {
		const { unifi } = await start([...officialWithDetails(), ...legacyRoutes()], BOTH);
		const clients = await unifi.clients.list();
		const printer = clients.find((client) => client.mac === "00:00:5e:00:53:01");
		expect(printer).toMatchObject({ fixed: "192.0.2.10", network: "Default", networkId: DEFAULT_NET_ID, active: true });
		const thermostat = clients.find((client) => client.mac === "00:00:5e:00:53:02");
		expect(thermostat).toMatchObject({ network: "IoT", networkId: IOT_NET_ID, fixed: false });
	});

	test("active:false: a connected client is not repeated as an offline record", async () => {
		const { unifi } = await start([...officialWithDetails(), ...legacyRoutes()], BOTH);
		const macs = (await unifi.clients.list({ active: false })).map((client) => client.mac);
		expect(macs.filter((mac) => mac === "00:00:5e:00:53:01")).toHaveLength(1);
		expect(macs).toContain("00:00:5e:00:53:03");
	});
});

describe("enrich: false", () => {
	const quiet = (fetch, mark) => {
		const calls = since(fetch, mark);
		expect(clientDetailReads(calls)).toHaveLength(0);
		expect(networkDetailReads(calls)).toHaveLength(0);
		expect(legacyNetworkReads(calls)).toHaveLength(0);
	};

	test("per call: the raw-normalized official rows and no extra request", async () => {
		const { unifi, fetch } = await start(officialWithDetails(), OFFICIAL);
		await unifi.capabilities();
		const mark = fetch.calls.length;
		const clients = await unifi.clients.list({ enrich: false });
		expect(clients[0]).toEqual({
			mac: null,
			ip: "192.0.2.10",
			hostname: null,
			network: null,
			networkId: null,
			fixed: false,
			active: true,
			id: PRINTER_ID,
			type: "wired",
			access: { type: "DEFAULT" },
			uplinkDeviceId: "c2b3c4d5-e6f7-4a8b-9c0d-2b3c4d5e6f7a",
			connectedAt: "2026-11-27T00:00:00Z"
		});
		expect(clients[0]).not.toHaveProperty("isWired");
		quiet(fetch, mark);
	});

	test("per instance, and a call can turn it back on", async () => {
		const { unifi, fetch } = await start(officialWithDetails(), OFFICIAL, { enrich: false });
		await unifi.capabilities();
		const mark = fetch.calls.length;
		expect((await unifi.clients.list())[0].mac).toBeNull();
		quiet(fetch, mark);
		expect((await unifi.clients.list({ enrich: true }))[0].mac).toBe("00:00:5e:00:53:01");
	});

	test("legacy rows are unchanged from before enrichment", async () => {
		const row = {
			_id: "e1a2b3c4d5e64f7a8b9c0d1e2f3a4b05",
			mac: "00:00:5e:00:53:35",
			ip: "192.0.2.35",
			name: "kept",
			is_wired: true,
			network: "Default"
		};
		const { unifi } = await start([...staRoutes([row]), ...legacyRoutes()], LEGACY);
		const [plain] = await unifi.clients.list({ enrich: false });
		expect(plain).toEqual({
			mac: "00:00:5e:00:53:35",
			ip: "192.0.2.35",
			hostname: "kept",
			network: "Default",
			networkId: null,
			fixed: false,
			active: true,
			id: "e1a2b3c4d5e64f7a8b9c0d1e2f3a4b05"
		});
	});

	test("with both lanes the legacy records cannot be matched to MAC-less official rows", async () => {
		const { unifi } = await start([...officialWithDetails(), ...legacyRoutes()], BOTH);
		const printer = (await unifi.clients.list({ enrich: false }))[0];
		expect(printer).toMatchObject({ mac: null, fixed: false, network: null });
	});
});

describe("the enrich option", () => {
	test.each([["yes"], [1], [null], [{}]])("%j is refused before any request", async (value) => {
		const { unifi, fetch } = await start(officialWithDetails(), OFFICIAL);
		const mark = fetch.calls.length;
		await expect(unifi.clients.list({ enrich: value })).rejects.toMatchObject({ code: "VALIDATION_ENRICH_INVALID" });
		expect(since(fetch, mark)).toHaveLength(0);
	});
});
