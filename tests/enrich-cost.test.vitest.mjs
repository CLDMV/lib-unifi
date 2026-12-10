/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/enrich-cost.test.vitest.mjs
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
 * @fileoverview The request cost of enrichment (CLDMV/lib-unifi#31, #42): a detail read that fails or answers without a MAC is remembered,
 * a run of failures stops the call's remaining reads, concurrent calls share their reads, and a network write that lands during a read is
 * not overwritten by it.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { legacyRoutes, mockFetch, officialRoutes } from "./helpers/routes.mjs";
import {
	DEFAULT_NET_ID,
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

const detailRoute = (id, status, body) => ({ method: "GET", path: `${SITE_PATH}/clients/${id}`, status, body });
const detailRoutes404 = () => [
	detailRoute(PRINTER_ID, 404, { statusCode: 404, message: "gone" }),
	detailRoute(THERMOSTAT_ID, 404, { statusCode: 404, message: "gone" })
];
const idsRead = (calls) => new Set(clientDetailReads(calls).map((call) => call.pathname.split("/").pop()));

/** A page of n official clients whose details answer with `answer(index)` (a `{ status, body }`). */
function manyClients(n, answer) {
	const rows = Array.from({ length: n }, (_, index) => {
		const tag = String(index + 1).padStart(2, "0");
		return { id: `d0000000-0000-4000-8000-0000000000${tag}`, name: `host-${tag}`, type: "WIRED", ipAddress: `192.0.2.${100 + index}` };
	});
	const details = rows.map((row, index) => {
		const { status = 200, body = { ...row, macAddress: `00:00:5e:00:54:${String(index + 1).padStart(2, "0")}` } } = answer(index, row);
		return detailRoute(row.id, status, body);
	});
	const page = { offset: 0, limit: 200, count: n, totalCount: n, data: rows };
	return { rows, routes: [{ method: "GET", path: `${SITE_PATH}/clients`, body: page }, ...details, ...officialRoutes()] };
}

/** Wraps a mock fetch so every client detail read takes `ms` and the number in flight is counted. */
function slowed(inner, ms) {
	const wrapped = async (url, init) => {
		if (!/\/clients\/d0000000-/.test(String(url))) return inner(url, init);
		await new Promise((resolve) => setTimeout(resolve, ms));
		return inner(url, init);
	};
	wrapped.calls = inner.calls;
	return wrapped;
}

describe("a detail read that gives no MAC is remembered", () => {
	test("an answer with no macAddress is not asked again", async () => {
		const bare = [detailRoute(PRINTER_ID, 200, { id: PRINTER_ID }), detailRoute(THERMOSTAT_ID, 200, { id: THERMOSTAT_ID })];
		const { unifi, fetch } = await start([...bare, ...officialRoutes()], OFFICIAL);
		expect((await unifi.clients.list()).map((client) => client.mac)).toEqual([null, null]);
		const mark = fetch.calls.length;
		await unifi.clients.list();
		expect(clientDetailReads(since(fetch, mark))).toHaveLength(0);
	});

	test("an answer for another client's id is not asked again", async () => {
		const wrong = [
			detailRoute(PRINTER_ID, 200, { id: THERMOSTAT_ID, macAddress: "00:00:5e:00:53:99" }),
			detailRoute(THERMOSTAT_ID, 200, { id: PRINTER_ID, macAddress: "00:00:5e:00:53:98" })
		];
		const { unifi, fetch } = await start([...wrong, ...officialRoutes()], OFFICIAL);
		expect((await unifi.clients.list()).map((client) => client.mac)).toEqual([null, null]);
		const mark = fetch.calls.length;
		await unifi.clients.list();
		expect(clientDetailReads(since(fetch, mark))).toHaveLength(0);
	});

	test("a 404 is not asked again", async () => {
		const gone = [
			detailRoute(PRINTER_ID, 404, { statusCode: 404, message: "gone" }),
			detailRoute(THERMOSTAT_ID, 404, { statusCode: 404, message: "gone" })
		];
		const { unifi, fetch } = await start([...gone, ...officialRoutes()], OFFICIAL);
		await unifi.clients.list();
		const mark = fetch.calls.length;
		await unifi.clients.list();
		expect(clientDetailReads(since(fetch, mark))).toHaveLength(0);
	});

	test("a 404 is asked again after five minutes, not before, and the MAC then shows", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
		let present = false;
		const gone = detailRoutes404().map((route) => ({ ...route, match: () => !present }));
		const { unifi, fetch } = await start([...gone, ...officialWithDetails()], OFFICIAL);
		expect((await unifi.clients.list())[0].mac).toBeNull();
		vi.setSystemTime(new Date("2026-12-10T12:04:59Z"));
		present = true;
		let mark = fetch.calls.length;
		expect((await unifi.clients.list())[0].mac).toBeNull();
		expect(clientDetailReads(since(fetch, mark))).toHaveLength(0);
		vi.setSystemTime(new Date("2026-12-10T12:05:01Z"));
		mark = fetch.calls.length;
		expect((await unifi.clients.list())[0].mac).toBe("00:00:5e:00:53:01");
		expect(idsRead(since(fetch, mark)).size).toBe(2);
	});

	test("a refresh against the same controller keeps it", async () => {
		const bare = [detailRoute(PRINTER_ID, 200, { id: PRINTER_ID }), detailRoute(THERMOSTAT_ID, 200, { id: THERMOSTAT_ID })];
		const { unifi, fetch } = await start([...bare, ...officialRoutes()], OFFICIAL);
		await unifi.clients.list();
		await unifi.capabilities({ refresh: true });
		const mark = fetch.calls.length;
		await unifi.clients.list();
		expect(clientDetailReads(since(fetch, mark))).toHaveLength(0);
	});
});

describe("a failed detail read is retried after a short wait", () => {
	const failing = () => [
		detailRoute(PRINTER_ID, 500, { statusCode: 500, message: "boom" }),
		detailRoute(THERMOSTAT_ID, 500, { statusCode: 500, message: "boom" })
	];

	test("a 5xx is not asked again within 60 seconds, and is after", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
		const { unifi, fetch } = await start([...failing(), ...officialRoutes()], OFFICIAL);
		await unifi.clients.list();
		vi.setSystemTime(new Date("2026-12-10T12:00:59Z"));
		let mark = fetch.calls.length;
		await unifi.clients.list();
		expect(clientDetailReads(since(fetch, mark))).toHaveLength(0);
		vi.setSystemTime(new Date("2026-12-10T12:01:01Z"));
		mark = fetch.calls.length;
		await unifi.clients.list();
		expect(idsRead(since(fetch, mark)).size).toBe(2);
	});

	test("once the controller recovers the MAC is read and remembered", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
		let up = false;
		const down = failing().map((route) => ({ ...route, match: () => !up }));
		const { unifi } = await start([...down, ...officialWithDetails()], OFFICIAL);
		expect((await unifi.clients.list())[0].mac).toBeNull();
		up = true;
		vi.setSystemTime(new Date("2026-12-10T12:02:00Z"));
		expect((await unifi.clients.list())[0].mac).toBe("00:00:5e:00:53:01");
	});
});

describe("a run of failures stops the call's remaining reads", () => {
	test("after 4 failures that are not 404s the rest are skipped and counted", async () => {
		const { routes } = manyClients(24, () => ({ status: 500, body: { statusCode: 500, message: "boom" } }));
		const fetch = slowed(mockFetch(routes), 10);
		const { unifi } = await start(null, OFFICIAL, { fetch });
		const clients = await unifi.clients.list();
		expect(clients).toHaveLength(24);
		expect(clients.every((client) => client.mac === null)).toBe(true);
		const read = idsRead(fetch.calls).size;
		expect(read).toBeGreaterThanOrEqual(4);
		expect(read).toBeLessThanOrEqual(8);
		const { lastRead } = (await unifi.capabilities()).enrich.sources["clientMacs@official"];
		expect(lastRead).toMatchObject({ requested: 24, failed: read, skipped: 24 - read });
	});

	test("404s do not trip it: every client is read", async () => {
		const { routes } = manyClients(12, () => ({ status: 404, body: { statusCode: 404, message: "gone" } }));
		const fetch = mockFetch(routes);
		const { unifi } = await start(null, OFFICIAL, { fetch });
		await unifi.clients.list();
		expect(idsRead(fetch.calls).size).toBe(12);
		expect((await unifi.capabilities()).enrich.sources["clientMacs@official"].lastRead).toMatchObject({ skipped: 0 });
	});

	test("the clients a call skipped are the ones the next call reads, not the ones that just failed", async () => {
		const { routes } = manyClients(24, () => ({ status: 500, body: { statusCode: 500, message: "boom" } }));
		const fetch = slowed(mockFetch(routes), 10);
		const { unifi } = await start(null, OFFICIAL, { fetch });
		await unifi.clients.list();
		const first = idsRead(fetch.calls);
		const mark = fetch.calls.length;
		await unifi.clients.list();
		const second = idsRead(since(fetch, mark));
		expect(second.size).toBeGreaterThanOrEqual(4);
		expect([...second].every((id) => !first.has(id))).toBe(true);
	});
});

describe("concurrent calls share their reads", () => {
	test("two lists at once send one detail read per client", async () => {
		const { routes } = manyClients(9, () => ({}));
		const fetch = slowed(mockFetch(routes), 15);
		const { unifi } = await start(null, OFFICIAL, { fetch });
		await unifi.capabilities();
		const mark = fetch.calls.length;
		const [a, b] = await Promise.all([unifi.clients.list(), unifi.clients.list()]);
		expect(clientDetailReads(since(fetch, mark))).toHaveLength(9);
		expect(a.map((client) => client.mac)).toEqual(b.map((client) => client.mac));
		expect(a.every((client) => /^00:00:5e:00:54:\d\d$/.test(client.mac))).toBe(true);
	});
});

describe("a network write during a networks.list read", () => {
	test("is not overwritten by what that read stored", async () => {
		let release;
		const held = new Promise((resolve) => (release = resolve));
		let reached;
		const arrived = new Promise((resolve) => (reached = resolve));
		const inner = mockFetch(officialWithDetails());
		const gated = async (url, init) => {
			const pathname = new URL(String(url)).pathname;
			if (pathname === `${SITE_PATH}/networks/${DEFAULT_NET_ID}` && (init?.method ?? "GET") === "GET" && !gated.once) {
				gated.once = true;
				reached();
				await held;
			}
			return inner(url, init);
		};
		gated.calls = inner.calls;
		const { unifi } = await start(null, OFFICIAL, { fetch: gated });
		await unifi.capabilities();
		const listing = unifi.networks.list();
		await arrived;
		await unifi.networks.delete("66666666-7777-4888-8999-000000000000");
		release();
		await listing;
		const mark = gated.calls.length;
		await unifi.clients.list();
		expect(networkDetailReads(since(gated, mark))).toHaveLength(2);
	});
});

describe("rows that cannot be placed cost nothing", () => {
	test("a legacy client with only an IPv6 address sends no networks read", async () => {
		const row = { _id: "e1a2b3c4d5e64f7a8b9c0d1e2f3a4b09", mac: "00:00:5e:00:53:39", ip: "2001:db8::39", hostname: "v6" };
		const { unifi, fetch } = await start([...staRoutes([row]), ...legacyRoutes()], LEGACY);
		await unifi.capabilities();
		const mark = fetch.calls.length;
		const [client] = await unifi.clients.list();
		expect(client).toMatchObject({ network: null, networkId: null });
		expect(legacyNetworkReads(since(fetch, mark))).toHaveLength(0);
	});
});
