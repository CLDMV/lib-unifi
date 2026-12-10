/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/topology-walk.test.vitest.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-10T00:00:00-08:00 (1796889600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The eight reads under `topology.build` run on the walk, confined to the lane topology picks (lib-unifi#33 stage 14, gap G3).
 * Each read sends the requests it always sent (same paths, same paging, same order), shows in the operations report, and remembers the ids
 * it read for its lane. Hand-written rows, documentation MACs (RFC 7042) and documentation addresses (RFC 5737) only.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER, SITE_ID, OFFICIAL_ROOT } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const API_KEY = { apiKey: "doc-api-key" };
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const envelope = (data) => ({ meta: { rc: "ok" }, data });
const site = `${OFFICIAL_ROOT}/sites/${SITE_ID}`;

const LEG_DEV = "b1a2b3c4d5e6f7a8b9c0d101";
const LEG_CLIENT = "c1a2b3c4d5e6f7a8b9c0d101";
const LEG_NET = "d1a2b3c4d5e6f7a8b9c0d101";
const legacyDevice = {
	_id: LEG_DEV,
	mac: mac(1),
	ip: "192.0.2.1",
	name: "Gateway L",
	type: "udm",
	model: "UDMPRO",
	adopted: true,
	state: 1
};
const legacyClient = {
	_id: LEG_CLIENT,
	mac: mac(2),
	ip: "192.0.2.102",
	hostname: "doc-client",
	name: "doc-client",
	is_wired: true,
	sw_mac: mac(1),
	sw_port: 2
};
const legacyNetwork = { _id: LEG_NET, name: "Doc", purpose: "corporate", vlan_enabled: false, ip_subnet: "192.0.2.1/24" };

const OFF_DEV = ["d3c4d5e6-f7a8-4b9c-0d1e-3c4d5e6f7a8b", "c2b3c4d5-e6f7-4a8b-9c0d-2b3c4d5e6f7a", "b1a2b3c4-d5e6-4f7a-8b9c-1a2b3c4d5e6f"];
const OFF_CLIENT = "e1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b01";
const OFF_NETS = ["11111111-2222-4333-8444-555555555555", "66666666-7777-4888-8999-000000000000"];
const offDevice = (i) => ({
	id: OFF_DEV[i],
	macAddress: mac(0x40 + i),
	ipAddress: `192.0.2.${40 + i}`,
	model: "U7-Pro",
	name: `AP O${i}`,
	state: "ONLINE",
	features: { accessPoint: null }
});
const page = (data, offset, totalCount) => ({ offset, limit: 200, count: data.length, totalCount, data });

/** The method, path and query of every request after `mark`, with the site prefix cut: what went on the wire. */
const wire = (fetch, mark) =>
	fetch.calls.slice(mark).map((call) => {
		const url = new URL(call.url);
		return `${call.method} ${url.pathname.replace(/^.*\/(api\/s\/[^/]+|sites\/[^/]+)\//, "")}${url.search}`;
	});

const operation = async (unifi, name) => (await unifi.capabilities()).operations[name];

/** A legacy controller serving one device, one client and one network. */
async function openLegacy({ extra = [], credentials = LEGACY_CREDS, afterProbe = true } = {}) {
	const failing = { value: !afterProbe };
	const fetch = mockFetch([
		...extra.map((route) => ({ ...route, match: () => failing.value })),
		{ path: /\/stat\/device$/, body: envelope([legacyDevice]) },
		{ path: /\/stat\/sta$/, body: envelope([legacyClient]) },
		{ path: /\/rest\/networkconf$/, body: envelope([legacyNetwork]) },
		...legacyRoutes({ devices: false, sta: false, networkconf: false })
	]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials });
	await unifi.capabilities();
	failing.value = true;
	return { unifi, fetch, mark: fetch.calls.length };
}

/** An official-only controller: three devices over two pages, one client, two networks with their details. */
async function openOfficial({ extra = [], afterProbe = true, probeOnly = false } = {}) {
	const failing = { value: !afterProbe || probeOnly };
	const fetch = mockFetch([
		...extra.map((route) => ({ ...route, match: () => failing.value })),
		{ path: `${site}/devices`, body: page([offDevice(0), offDevice(1)], 0, 3), match: ({ url }) => url.searchParams.get("offset") === "0" },
		{ path: `${site}/devices`, body: page([offDevice(2)], 2, 3), match: ({ url }) => url.searchParams.get("offset") === "2" },
		...OFF_DEV.map((id, i) => ({ path: `${site}/devices/${id}`, body: { ...offDevice(i), interfaces: { ports: [], radios: [] } } })),
		{
			path: `${site}/clients`,
			body: page([{ id: OFF_CLIENT, macAddress: mac(3), ipAddress: "192.0.2.103", name: "doc-wired", type: "WIRED" }], 0, 1)
		},
		...officialRoutes({ devices: false, clients: false })
	]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
	await unifi.capabilities();
	failing.value = !probeOnly;
	return { unifi, fetch, mark: fetch.calls.length };
}

describe("topology.build on the legacy lane", () => {
	test("sends stat/device, stat/sta and rest/networkconf once each, in that order, and nothing else", async () => {
		const { unifi, fetch, mark } = await openLegacy();
		const tree = await unifi.topology.build();
		expect(tree.sources).toEqual({ devices: "legacy", clients: "legacy", networks: "legacy" });
		expect(wire(fetch, mark)).toEqual(["GET stat/device", "GET stat/sta", "GET rest/networkconf"]);
		await unifi.slothlet.shutdown();
	});

	test("the three reads show in the operations report", async () => {
		const { unifi } = await openLegacy();
		for (const name of ["devices.list", "clients.list", "networks.list"])
			expect(await operation(unifi, name)).toMatchObject({ status: "untried" });
		await unifi.topology.build();
		expect(await operation(unifi, "devices.list")).toMatchObject({ status: "answered", row: "devices.list@legacy:stat-device" });
		expect(await operation(unifi, "clients.list")).toMatchObject({ status: "answered", row: "clients.list@legacy:stat-sta" });
		expect(await operation(unifi, "networks.list")).toMatchObject({ status: "answered", row: "networks.list@legacy:rest-networkconf" });
		await unifi.slothlet.shutdown();
	});

	test("a refused devices read is the build's own error, and the clients and networks are never asked for", async () => {
		const refused = { path: /\/stat\/device$/, status: 500, body: { meta: { rc: "error", msg: "doc failure" }, data: [] } };
		const { unifi, fetch, mark } = await openLegacy({ extra: [refused] });
		await expect(unifi.topology.build()).rejects.toMatchObject({ status: 500 });
		expect(wire(fetch, mark)).toEqual(["GET stat/device"]);
		await unifi.slothlet.shutdown();
	});

	test("a clients 404 leaves the clients unavailable and the networks still read", async () => {
		const missing = { path: /\/stat\/sta$/, status: 404, body: { meta: { rc: "error", msg: "api.err.NotFound" }, data: [] } };
		const { unifi, fetch, mark } = await openLegacy({ extra: [missing] });
		const tree = await unifi.topology.build();
		expect(tree.sources).toMatchObject({ clients: "unavailable", networks: "legacy" });
		expect(wire(fetch, mark)).toEqual(["GET stat/device", "GET stat/sta", "GET rest/networkconf"]);
		await unifi.slothlet.shutdown();
	});

	test("rows handed in are not read, and no read shows in the report", async () => {
		const { unifi, fetch, mark } = await openLegacy();
		await unifi.topology.build({ rows: { devices: [legacyDevice], clients: [], networks: [] } });
		expect(fetch.calls.length).toBe(mark);
		expect(await operation(unifi, "devices.list")).toMatchObject({ status: "untried" });
		await unifi.slothlet.shutdown();
	});
});

describe("topology.build on the official lane", () => {
	test("pages the devices, reads each detail, then the clients, the networks and each network's detail", async () => {
		const { unifi, fetch, mark } = await openOfficial();
		const tree = await unifi.topology.build({ enrich: false });
		expect(tree.sources).toEqual({ devices: "official", clients: "official", networks: "official" });
		const lines = wire(fetch, mark);
		expect(lines.slice(0, 2)).toEqual(["GET devices?offset=0&limit=200", "GET devices?offset=2&limit=200"]);
		expect(lines.slice(2, 5).sort()).toEqual(OFF_DEV.map((id) => `GET devices/${id}`).sort());
		expect(lines.slice(5)).toEqual([
			"GET clients?offset=0&limit=200",
			"GET networks?offset=0&limit=200",
			...OFF_NETS.map((id) => `GET networks/${id}`)
		]);
		await unifi.slothlet.shutdown();
	});

	test("every read shows in the operations report", async () => {
		const { unifi } = await openOfficial();
		await unifi.topology.build({ enrich: false });
		for (const name of ["devices.list", "devices.get", "clients.list", "networks.list", "networks.get"]) {
			expect(await operation(unifi, name)).toMatchObject({ status: "answered" });
		}
		expect(await operation(unifi, "clients.list")).toMatchObject({ row: "clients.list@official:clients" });
		await unifi.slothlet.shutdown();
	});

	test("the client rows keep the controller's own fields (no row normaliser runs)", async () => {
		const { unifi } = await openOfficial({
			extra: [
				{
					path: `${site}/clients`,
					body: page([{ id: OFF_CLIENT, macAddress: mac(3), name: "doc-wired", type: "WIRED", uplinkDeviceId: OFF_DEV[0] }], 0, 1)
				}
			]
		});
		const tree = await unifi.topology.build({ enrich: false });
		const attached = [...tree.roots, ...tree.orphans].find((node) => node.id === OFF_DEV[0]);
		expect(attached.clients).toEqual([expect.objectContaining({ mac: mac(3), name: "doc-wired", type: "wired" })]);
		expect(tree.unattachedClients).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a clients 404 leaves them unavailable and the networks are still read", async () => {
		const missing = { path: `${site}/clients`, status: 404, body: { statusCode: 404, message: "doc failure" } };
		const { unifi, fetch, mark } = await openOfficial({ extra: [missing] });
		const tree = await unifi.topology.build({ enrich: false });
		expect(tree.sources.clients).toBe("unavailable");
		expect(wire(fetch, mark).filter((line) => /^GET (clients|networks)/.test(line))).toEqual([
			"GET clients?offset=0&limit=200",
			"GET networks?offset=0&limit=200",
			...OFF_NETS.map((id) => `GET networks/${id}`)
		]);
		await unifi.slothlet.shutdown();
	});

	test("a refused devices list is the build's own error, with nothing after it", async () => {
		const refused = { path: `${site}/devices`, status: 500, body: { statusCode: 500, message: "doc failure" } };
		const { unifi, fetch, mark } = await openOfficial({ extra: [refused] });
		await expect(unifi.topology.build({ enrich: false })).rejects.toMatchObject({ status: 500 });
		expect(wire(fetch, mark)).toEqual(["GET devices?offset=0&limit=200"]);
		await unifi.slothlet.shutdown();
	});
});

describe("topology.build on a both-lanes instance", () => {
	test("keeps reading the legacy rows when a legacy session exists, and sends the same requests", async () => {
		const fetch = mockFetch([
			{ path: /\/stat\/device$/, body: envelope([legacyDevice]) },
			{ path: /\/stat\/sta$/, body: envelope([legacyClient]) },
			{ path: /\/rest\/networkconf$/, body: envelope([legacyNetwork]) },
			...officialRoutes(),
			...legacyRoutes({ devices: false, sta: false, networkconf: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { ...API_KEY, ...LEGACY_CREDS } });
		await unifi.capabilities();
		const mark = fetch.calls.length;
		const tree = await unifi.topology.build();
		expect(tree.sources).toEqual({ devices: "legacy", clients: "legacy", networks: "legacy" });
		expect(wire(fetch, mark)).toEqual(["GET stat/device", "GET stat/sta", "GET rest/networkconf"]);
		expect(await operation(unifi, "devices.list")).toMatchObject({ status: "answered", row: "devices.list@legacy:stat-device" });
		await unifi.slothlet.shutdown();
	});
});

describe("topology.build remembers the lane of the ids its lists returned", () => {
	const UUID_ID = "11111111-2222-4333-8444-555555555555";

	test("legacy ids on a both-lanes instance: a later get with that id is refused as an official-format id sent to a legacy route", async () => {
		const fetch = mockFetch([
			{ path: /\/stat\/device$/, body: envelope([{ ...legacyDevice, _id: UUID_ID }]) },
			{ path: /\/stat\/sta$/, body: envelope([{ ...legacyClient, _id: UUID_ID }]) },
			{ path: /\/rest\/networkconf$/, body: envelope([{ ...legacyNetwork, _id: UUID_ID }]) },
			...officialRoutes(),
			...legacyRoutes({ devices: false, sta: false, networkconf: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { ...API_KEY, ...LEGACY_CREDS } });
		await unifi.capabilities();
		await unifi.topology.build();
		for (const area of ["devices", "clients", "networks"]) {
			const mark = fetch.calls.length;
			await expect(unifi[area].get(UUID_ID)).rejects.toMatchObject({ code: "VALIDATION_ID_LANE" });
			expect(fetch.calls.length).toBe(mark);
		}
		await unifi.slothlet.shutdown();
	});
});

describe("topology.build when the probe already found a collection refused", () => {
	const gone = (path, status) => ({ path, status, body: { meta: { rc: "error", msg: "doc failure" }, data: [] } });
	const officialGone = (path, status) => ({ path, status, body: { statusCode: status, message: "doc failure" } });

	test("a legacy clients 404 the probe saw is still asked for: the clients are unavailable, the networks read", async () => {
		const { unifi, fetch, mark } = await openLegacy({ extra: [gone(/\/stat\/sta$/, 404)], afterProbe: false });
		expect((await unifi.capabilities()).clients).toBe("none");
		const tree = await unifi.topology.build();
		expect(tree.sources).toMatchObject({ clients: "unavailable", networks: "legacy" });
		expect(wire(fetch, mark)).toEqual(["GET stat/device", "GET stat/sta", "GET rest/networkconf"]);
		await unifi.slothlet.shutdown();
	});

	test("an official clients 404 the probe saw is still asked for, and the networks are read after it", async () => {
		const { unifi, fetch, mark } = await openOfficial({ extra: [officialGone(`${site}/clients`, 404)], afterProbe: false });
		const tree = await unifi.topology.build({ enrich: false });
		expect(tree.sources).toMatchObject({ clients: "unavailable", networks: "official" });
		expect(wire(fetch, mark).filter((line) => /^GET (clients|networks)/.test(line))).toEqual([
			"GET clients?offset=0&limit=200",
			"GET networks?offset=0&limit=200",
			...OFF_NETS.map((id) => `GET networks/${id}`)
		]);
		await unifi.slothlet.shutdown();
	});

	test("an official devices list the probe saw refused with a 500 is still asked for, and the 500 is the build's error", async () => {
		const { unifi, fetch, mark } = await openOfficial({ extra: [officialGone(`${site}/devices`, 500)], afterProbe: false });
		await expect(unifi.topology.build({ enrich: false })).rejects.toMatchObject({ status: 500 });
		expect(wire(fetch, mark)).toEqual(["GET devices?offset=0&limit=200"]);
		await unifi.slothlet.shutdown();
	});

	test("the official detail reads are not closed by a verdict the probe set either (a list the probe saw fail, served at call time)", async () => {
		const refusedOnce = [
			{ path: `${site}/devices`, status: 500, body: { statusCode: 500, message: "doc failure" } },
			{ path: `${site}/networks`, status: 500, body: { statusCode: 500, message: "doc failure" } }
		];
		const { unifi, fetch, mark } = await openOfficial({ extra: refusedOnce, probeOnly: true });
		const report = await unifi.capabilities();
		expect([report.devices, report.networks]).toEqual(["none", "none"]);
		const tree = await unifi.topology.build({ enrich: false });
		expect(tree.sources).toMatchObject({ devices: "official", networks: "official" });
		expect(tree.summary.detailFailures).toBe(0);
		const lines = wire(fetch, mark);
		for (const id of OFF_DEV) expect(lines).toContain(`GET devices/${id}`);
		for (const id of OFF_NETS) expect(lines).toContain(`GET networks/${id}`);
		await unifi.slothlet.shutdown();
	});

	test.each([401, 403])("a %i on the official networks read the probe saw fails the build, after the read was sent", async (status) => {
		const { unifi, fetch, mark } = await openOfficial({ extra: [officialGone(`${site}/networks`, status)], afterProbe: false });
		await expect(unifi.topology.build({ enrich: false })).rejects.toMatchObject({ status });
		expect(wire(fetch, mark)).toContain("GET networks?offset=0&limit=200");
		await unifi.slothlet.shutdown();
	});

	test.each([401, 403])("a %i on the legacy devices read the probe saw fails the build", async (status) => {
		const { unifi, fetch, mark } = await openLegacy({ extra: [gone(/\/stat\/device$/, status)], afterProbe: false });
		await expect(unifi.topology.build()).rejects.toMatchObject({ status });
		// The transport's own re-login retry sends the read twice; nothing after the devices is asked for.
		expect(wire(fetch, mark).filter((line) => /stat\/sta|networkconf/.test(line))).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a refused re-login on a legacy networks read the probe saw is an AuthError", async () => {
		const inner = mockFetch([gone(/\/rest\/networkconf$/, 401), ...legacyRoutes()]);
		let logins = 0;
		const fetch = async (url, init) => {
			if ((init?.method ?? "GET") === "POST" && /\/auth\/login$|\/api\/login$/.test(new URL(url).pathname) && ++logins > 1) {
				return new Response("{}", { status: 401 });
			}
			return inner(url, init);
		};
		fetch.calls = inner.calls;
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await expect(unifi.topology.build({ rows: { devices: [], clients: [] } })).rejects.toMatchObject({
			code: expect.stringMatching(/^AUTH_/)
		});
		await unifi.slothlet.shutdown();
	});
});

describe("the verdict gate stays closed for every other caller", () => {
	test('a "none" clients verdict still refuses the stat/sta read of clients.fixed.ip.set, which sends nothing after it', async () => {
		const missing = { path: /\/stat\/sta$/, status: 404, body: { meta: { rc: "error", msg: "api.err.NotFound" }, data: [] } };
		const { unifi, fetch, mark } = await openLegacy({ extra: [missing], afterProbe: false });
		expect((await unifi.capabilities()).clients).toBe("none");
		await expect(unifi.clients.fixed.ip.set(mac(2), "192.0.2.72")).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		expect(wire(fetch, mark).filter((line) => /stat\/sta|^PUT /.test(line))).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test('a "none" clients verdict still refuses clients.list itself', async () => {
		const missing = { path: /\/stat\/sta$/, status: 404, body: { meta: { rc: "error", msg: "api.err.NotFound" }, data: [] } };
		const { unifi, fetch, mark } = await openLegacy({ extra: [missing], afterProbe: false });
		await expect(unifi.clients.list()).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		expect(wire(fetch, mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});

describe("topology.build remembers the lane of official ids on a both-lanes instance whose probe verdict closed the official lane", () => {
	/** Both credentials; the routes in `refusedAtProbe` answer 404 during the probe only, so the verdicts name the legacy lane or none. */
	async function openClosed(refusedAtProbe) {
		const failing = { value: true };
		const fetch = mockFetch([
			...refusedAtProbe.map((route) => ({ ...route, match: () => failing.value })),
			{ path: `${site}/devices`, body: page([offDevice(0), offDevice(1), offDevice(2)], 0, 3) },
			...OFF_DEV.map((id, i) => ({ path: `${site}/devices/${id}`, body: { ...offDevice(i), interfaces: { ports: [], radios: [] } } })),
			...officialRoutes({ devices: false }),
			...legacyRoutes()
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { ...API_KEY, ...LEGACY_CREDS } });
		const report = await unifi.capabilities();
		failing.value = false;
		return { unifi, fetch, report };
	}
	const notFound = (path) => ({ path, status: 404, body: { statusCode: 404, message: "doc failure" } });

	test("networks: a get with an official id is refused as unavailable on the closed official lane, and sends nothing", async () => {
		const { unifi, fetch, report } = await openClosed([notFound(`${site}/networks`)]);
		expect(report.networks).toBe("legacy");
		const tree = await unifi.topology.build({ lane: "official", rows: { devices: [], clients: [] } });
		expect(tree.sources.networks).toBe("official");
		const mark = fetch.calls.length;
		await expect(unifi.networks.get(OFF_NETS[0])).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		expect(fetch.calls.length).toBe(mark);
		await unifi.slothlet.shutdown();
	});

	test("devices: a get with an official id is refused as unavailable on the closed official lane, and sends nothing", async () => {
		const { unifi, fetch, report } = await openClosed([notFound(`${site}/devices`), notFound(/\/stat\/device$/)]);
		expect(report.devices).toBe("none");
		const tree = await unifi.topology.build({ lane: "official", rows: { clients: [], networks: [] } });
		expect(tree.sources.devices).toBe("official");
		const mark = fetch.calls.length;
		await expect(unifi.devices.get(OFF_DEV[0])).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		expect(fetch.calls.length).toBe(mark);
		await unifi.slothlet.shutdown();
	});
});
