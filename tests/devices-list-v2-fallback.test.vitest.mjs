/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/devices-list-v2-fallback.test.vitest.mjs
 *	@Date: 2026-12-12T09:00:00-08:00 (1797094800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-12T09:00:00-08:00 (1797094800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview `devices.list@legacy:v2-device` is a fallback behind `stat/device` (lib-unifi#38). It answers an object of per-product arrays and
 * `devices.list` returns the `network_devices` rows as they came. `stat/device` is always asked first, whatever the version, and only a 404
 * moves the walk to the v2 row; the readers that plan writes from the rows (`devices.ip.*`) and `topology.build` never use a v2 row. Hand-written
 * fixtures, documentation MACs (RFC 7042) and addresses (RFC 5737) only.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { ROWS_BY_ID, rowsForOp } from "../src/lib/rows/table.mjs";
import { orderRows } from "../src/lib/select.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const STAT_ROW = "devices.list@legacy:stat-device";
const V2_ROW = "devices.list@legacy:v2-device";
const PLURAL_ROW = "devices.list@legacy:v2-devices";
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const envelope = (data) => ({ meta: { rc: "ok" }, data });
const ok = envelope([]);
const NETWORK = { type: "static", netmask: "255.255.255.0", gateway: "192.0.2.1", dns1: "192.0.2.2", bonding_enabled: false };
const statDevice = (n, name) => ({
	_id: `b1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	mac: mac(n),
	ip: `192.0.2.${n}`,
	name,
	type: "usw",
	model: "US8",
	adopted: true,
	state: 1,
	config_network: { ...NETWORK, ip: `192.0.2.${n}` }
});
const V2 = () => fixture("legacy/v2-device");
const RULES = {
	sections: [
		{ id: "room", pattern: "\\bR(?<n>\\d{2})\\b", flags: "i", second: "n", ip: { third: 100, fourth: "second", fourthOffset: 40 } }
	],
	ip: { prefix: "198.51" }
};

/** The path of every request after `mark` without the console's proxy prefix, as `METHOD path`: what went on the wire. */
const wire = (fetch, mark = 0) =>
	fetch.calls.slice(mark).map((call) => `${call.method} ${new URL(call.url).pathname.replace(/^\/proxy\/network\//, "")}`);
const reads = (fetch, mark = 0) => wire(fetch, mark).filter((line) => /\/(stat\/device|device|devices)$/.test(line));
const STAT_READ = "GET api/s/default/stat/device";
const V2_READ = "GET v2/api/site/default/device";

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

/**
 * A legacy console. `stat` is how `stat/device` answers: `{ status, body }`, or `{ fail: true }` to fail at the network. `v2` is how the v2
 * device route answers. `known: false` leaves every version source out, so the controller's version is unknown.
 */
async function open({ stat = { body: envelope([statDevice(1, "R01 switch")]) }, v2 = { body: V2() }, known = true, clients = [] } = {}) {
	const state = { stat, v2 };
	const base = mockFetch([
		{
			path: /\/stat\/device$/,
			get status() {
				return state.stat.status ?? 200;
			},
			get body() {
				return state.stat.body ?? ok;
			}
		},
		{
			path: /\/v2\/api\/site\/[^/]+\/device$/,
			get status() {
				return state.v2.status ?? 200;
			},
			get body() {
				return state.v2.body ?? {};
			}
		},
		{ path: /\/stat\/device\/[^/]+$/, body: envelope([statDevice(1, "R01 switch")]) },
		{ path: /\/rest\/user$/, body: envelope([]) },
		{ path: /\/stat\/sta$/, body: envelope(clients) },
		{ method: "PUT", path: /\/rest\/(user|device)\/[^/]+$/, body: ok },
		...legacyRoutes({ devices: false, userRecords: false, sta: false, ...(known ? {} : { sysinfo: false, sites: false }) })
	]);
	// A network failure: the request never gets an answer.
	const fetch = async (url, init) => {
		if (state.stat.fail && /\/stat\/device$/.test(new URL(String(url)).pathname)) {
			base.calls.push({
				url: String(url),
				method: (init?.method ?? "GET").toUpperCase(),
				headers: {},
				body: null,
				pathname: new URL(String(url)).pathname
			});
			throw new TypeError("fetch failed");
		}
		return base(url, init);
	};
	fetch.calls = base.calls;
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	await unifi.capabilities();
	return { unifi, fetch, state, mark: fetch.calls.length };
}

const gone = { status: 404, body: { meta: { rc: "error", msg: "api.err.NotFound" }, data: [] } };

describe("the row table", () => {
	test("the singular v2 row is ready, verified by a recorded answer, and names the recording", () => {
		const row = ROWS_BY_ID[V2_ROW];
		expect(row).toMatchObject({ ready: true, blockedBy: null, lane: "legacy", family: "devices:v2", network: null, fallback: true });
		expect(row.sources.join(" ")).toMatch(/recording/);
		// verified follows the evidence, as for every row
		expect(row.verified).toBe(row.evidence.some((e) => e.outcome === "answered" || e.outcome === "empty"));
	});

	test("the plural row stays not ready and records its 404 as evidence", () => {
		const row = ROWS_BY_ID[PLURAL_ROW];
		expect(row.ready).toBe(false);
		expect(row.evidence).toEqual([expect.objectContaining({ outcome: "refused", status: 404 })]);
		expect(row.blockedBy).toMatch(/404/);
		expect(row.verified).toBe(false);
	});
});

describe("the order: stat/device first, whatever the version", () => {
	const rows = rowsForOp("devices.list").filter((r) => r.lane === "legacy");
	const legacyOnly = { lanes: { official: false, legacy: true } };

	test("the official row first (its lane usable): stat/device still comes before the v2 row", () => {
		const all = rowsForOp("devices.list");
		for (const controller of [
			{ surface: "unifi-os", network: { version: "10.1.89" } },
			{ surface: "unifi-os", network: { version: null } },
			null
		]) {
			const { walk, first } = orderRows(all, controller, { officialCovers: true });
			expect(first.lane).toBe("official");
			const ids = walk.map((r) => r.id);
			expect(ids.indexOf(STAT_ROW)).toBeGreaterThan(-1);
			expect(ids.indexOf(STAT_ROW)).toBeLessThan(ids.indexOf(V2_ROW));
		}
	});

	test("the table lists stat/device before the v2 row", () => {
		const ids = rowsForOp("devices.list").map((r) => r.id);
		expect(ids.indexOf(STAT_ROW)).toBeLessThan(ids.indexOf(V2_ROW));
	});

	test.each([
		["a known 10.x", { surface: "unifi-os", network: { version: "10.1.89" }, os: { version: "4.0.6" } }],
		["a known 7.3", { surface: "unifi-os", network: { version: "7.3.83" } }],
		["an unknown version on a console", { surface: "unifi-os", network: { version: null } }],
		["an unknown surface and version", { surface: null, network: { version: null } }],
		["no controller block", null]
	])("%s: stat/device is tried before the v2 row", (_name, controller) => {
		const { walk, first } = orderRows(rows, controller, legacyOnly);
		expect(first.id).toBe(STAT_ROW);
		expect(walk.map((r) => r.id).indexOf(STAT_ROW)).toBeLessThan(walk.map((r) => r.id).indexOf(V2_ROW));
		expect(walk.map((r) => r.id)).not.toContain(PLURAL_ROW);
	});
});

describe("devices.list through the fallback", () => {
	test("stat/device answers: it is the only device read sent, with a known and an unknown version", async () => {
		for (const known of [true, false]) {
			rowCache.clear();
			const { unifi, fetch, mark } = await open({ known });
			const list = await unifi.devices.list();
			expect(list.map((d) => d.mac)).toEqual([mac(1)]);
			expect(reads(fetch, mark)).toEqual([STAT_READ]);
			await unifi.slothlet.shutdown();
		}
	});

	test("a 404 from stat/device moves to the v2 row, which answers the network_devices rows as they came", async () => {
		const { unifi, fetch, mark } = await open({ stat: gone });
		const list = await unifi.devices.list({ enrich: false });
		expect(list).toEqual(V2().network_devices);
		expect(reads(fetch, mark)).toEqual([STAT_READ, V2_READ]);
		expect((await unifi.capabilities()).operations["devices.list"]).toMatchObject({ status: "answered", row: V2_ROW, after: [STAT_ROW] });
		await unifi.slothlet.shutdown();
	});

	test("the fallback works with an unknown version too, and the other product groups are never returned", async () => {
		const { unifi, fetch, mark } = await open({ stat: gone, known: false });
		const list = await unifi.devices.list({ enrich: false });
		expect(list.map((d) => d.mac)).toEqual([mac(1), mac(2)]);
		expect(list.some((d) => d.mac === mac(0x30))).toBe(false);
		expect(reads(fetch, mark)).toEqual([STAT_READ, V2_READ]);
		await unifi.slothlet.shutdown();
	});

	test("an empty network_devices array is an empty list", async () => {
		const { unifi } = await open({ stat: gone, v2: { body: { network_devices: [], protect_devices: [] } } });
		expect(await unifi.devices.list({ enrich: false })).toEqual([]);
		expect((await unifi.capabilities()).operations["devices.list"]).toMatchObject({ status: "answered", row: V2_ROW });
		await unifi.slothlet.shutdown();
	});

	test.each([
		["no network_devices key", { protect_devices: [{ mac: mac(0x30) }] }],
		["network_devices that is not an array", { network_devices: { mac: mac(1) } }],
		["an empty object", {}],
		["a bare array", [{ mac: mac(1) }]],
		["an envelope with no list", { meta: { rc: "ok" } }]
	])("%s is not an empty list: the call is unavailable and says which rows failed", async (_name, body) => {
		const { unifi } = await open({ stat: gone, v2: { body } });
		await expect(unifi.devices.list()).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		expect((await unifi.capabilities()).operations["devices.list"]).toMatchObject({ status: "unavailable" });
		await unifi.slothlet.shutdown();
	});

	test.each([
		["a 401", { status: 401, body: { meta: { rc: "error", msg: "api.err.LoginRequired" } } }],
		["a 403", { status: 403, body: { meta: { rc: "error", msg: "api.err.NoPermission" } } }],
		["a 500", { status: 500, body: { meta: { rc: "error", msg: "api.err.Server" } } }],
		["a network error", { fail: true }]
	])("%s from stat/device is terminal: the v2 row is never tried", async (_name, stat) => {
		const { unifi, fetch, mark } = await open({ stat });
		await expect(unifi.devices.list()).rejects.toBeDefined();
		expect(reads(fetch, mark).filter((line) => line === V2_READ)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a refusal of the v2 row too is unavailable, carrying both attempts", async () => {
		const { unifi } = await open({ stat: gone, v2: gone });
		await expect(unifi.devices.list()).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE",
			attempts: [expect.objectContaining({ row: STAT_ROW, status: 404 }), expect.objectContaining({ row: V2_ROW, status: 404 })]
		});
		await unifi.slothlet.shutdown();
	});

	test("enrichment: online comes from the v2 row's state and last_seen", async () => {
		const { unifi } = await open({ stat: gone });
		const list = await unifi.devices.list();
		expect(list.find((d) => d.mac === mac(1)).online).toBe(true);
		expect(list.find((d) => d.mac === mac(2)).online).toBe(false);
		await unifi.slothlet.shutdown();
	});

	test("devices.get's legacy lookup may be served by the fallback", async () => {
		const { unifi, fetch, mark } = await open({ stat: { status: 404, body: gone.body } });
		const id = V2().network_devices[0]._id;
		await unifi.devices.get(id);
		expect(wire(fetch, mark).filter((line) => /\/device(\/|$)/.test(line))).toEqual([
			STAT_READ,
			V2_READ,
			`GET api/s/default/stat/device/${mac(1)}`
		]);
		await unifi.slothlet.shutdown();
	});
});

describe("the readers that plan writes never use a v2 row", () => {
	const v2Reads = (fetch, mark) => reads(fetch, mark).filter((line) => line === V2_READ);
	const wrote = (fetch, mark) => wire(fetch, mark).some((line) => line.startsWith("PUT "));

	test("devices.ip.set refuses as it does today (the 404 of stat/device), and sends no v2 read", async () => {
		const { unifi, fetch, state, mark } = await open();
		state.stat = gone;
		await expect(unifi.devices.ip.set(mac(1), "192.0.2.77")).rejects.toMatchObject({ status: 404 });
		expect(reads(fetch, mark)).toEqual([STAT_READ]);
		expect(wrote(fetch, mark)).toBe(false);
		await unifi.slothlet.shutdown();
	});

	test("devices.ip.set refuses after the fallback answered a list, and works again when stat/device answers", async () => {
		const { unifi, fetch, state } = await open({ stat: gone });
		await unifi.devices.list({ enrich: false });
		const mark = fetch.calls.length;
		await expect(unifi.devices.ip.set(mac(1), "192.0.2.77")).rejects.toMatchObject({ status: 404 });
		expect(reads(fetch, mark)).toEqual([STAT_READ]);
		expect(wrote(fetch, mark)).toBe(false);
		state.stat = { body: envelope([statDevice(1, "R01 switch")]) };
		await expect(unifi.devices.ip.set(mac(1), "192.0.2.77", { dryRun: true })).resolves.toMatchObject({ dryRun: true });
		await unifi.slothlet.shutdown();
	});

	test("devices.ip.plan refuses when only the v2 row could answer, also after the fallback answered a list", async () => {
		const { unifi, fetch } = await open({ stat: gone });
		await unifi.devices.list({ enrich: false });
		const mark = fetch.calls.length;
		await expect(unifi.devices.ip.plan(RULES)).rejects.toMatchObject({ status: 404 });
		expect(v2Reads(fetch, mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("devices.ip.plan from rows you pass is unchanged and reads no device list", async () => {
		const { unifi, fetch, mark } = await open({ stat: gone });
		const plan = await unifi.devices.ip.plan(RULES, { rows: [statDevice(1, "R01 switch")] });
		expect(plan.entries).toHaveLength(1);
		expect(reads(fetch, mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("devices.ip.apply with the device-config write refuses, also after the fallback answered a list", async () => {
		const { unifi, fetch, state } = await open();
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan.summary.set).toBeGreaterThan(0);
		state.stat = gone;
		await unifi.devices.list({ enrich: false });
		const mark = fetch.calls.length;
		await expect(unifi.devices.ip.apply(plan, { write: "device-config" })).rejects.toMatchObject({ status: 404 });
		expect(v2Reads(fetch, mark)).toEqual([]);
		expect(wrote(fetch, mark)).toBe(false);
		await unifi.slothlet.shutdown();
	});

	test("topology.build stays on stat/device: with it refused the build fails and no v2 read is sent", async () => {
		const { unifi, fetch, state, mark } = await open();
		state.stat = gone;
		await expect(unifi.topology.build({ lane: "legacy" })).rejects.toMatchObject({ status: 404 });
		expect(v2Reads(fetch, mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});

describe("the row cache", () => {
	test("the fallback is never remembered: the next call asks stat/device first again, and the report still says the fallback answered", async () => {
		const { unifi, fetch, mark } = await open({ stat: gone });
		await unifi.devices.list({ enrich: false });
		expect((await unifi.capabilities()).operations["devices.list"]).toMatchObject({ status: "answered", row: V2_ROW });
		const next = fetch.calls.length;
		await unifi.devices.list({ enrich: false });
		expect(reads(fetch, next)).toEqual([STAT_READ, V2_READ]);
		expect(reads(fetch, mark)).toEqual([STAT_READ, V2_READ, STAT_READ, V2_READ]);
		await unifi.slothlet.shutdown();
	});

	test("stat/device refuses once and then answers: the next call returns the full rows and sends no v2 read", async () => {
		const { unifi, fetch, state } = await open({ stat: gone });
		const thin = await unifi.devices.list({ enrich: false });
		expect(thin.every((row) => row.config_network === undefined)).toBe(true);
		state.stat = { body: envelope([statDevice(1, "R01 switch")]) };
		const mark = fetch.calls.length;
		const full = await unifi.devices.list({ enrich: false });
		expect(full).toEqual([statDevice(1, "R01 switch")]);
		expect(reads(fetch, mark)).toEqual([STAT_READ]);
		await unifi.slothlet.shutdown();
	});

	test("a cached stat/device row that is refused is evicted as before, and the fallback that answers is not cached in its place", async () => {
		const { unifi, fetch, state } = await open();
		await unifi.devices.list({ enrich: false });
		state.stat = gone;
		let mark = fetch.calls.length;
		await unifi.devices.list({ enrich: false });
		expect(reads(fetch, mark)).toEqual([STAT_READ, V2_READ]);
		mark = fetch.calls.length;
		await unifi.devices.list({ enrich: false });
		expect(reads(fetch, mark)).toEqual([STAT_READ, V2_READ]);
		state.stat = { body: envelope([statDevice(1, "R01 switch")]) };
		mark = fetch.calls.length;
		await unifi.devices.list({ enrich: false });
		expect(reads(fetch, mark)).toEqual([STAT_READ]);
		await unifi.slothlet.shutdown();
	});

	test("a confined read keeps asking stat/device, so a cached fallback never reaches it", async () => {
		const { unifi, fetch } = await open({ stat: gone });
		await unifi.devices.list({ enrich: false });
		const mark = fetch.calls.length;
		for (let i = 0; i < 2; i += 1) await expect(unifi.devices.ip.set(mac(1), "192.0.2.77")).rejects.toMatchObject({ status: 404 });
		expect(reads(fetch, mark)).toEqual([STAT_READ, STAT_READ]);
		await unifi.slothlet.shutdown();
	});
});
