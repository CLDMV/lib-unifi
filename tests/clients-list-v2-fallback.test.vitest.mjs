/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/clients-list-v2-fallback.test.vitest.mjs
 *	@Date: 2026-12-12T08:28:28-08:00 (1797092908)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-19T18:02:22-08:00 (1797732142)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview `clients.list@legacy:v2-clients-active` is a fallback behind `stat/sta` (lib-unifi#49). Its answer is a bare array of rows with `id` and
 * `user_id` and no `_id`; the normaliser gives the shape `stat/sta` rows give, with `id` taken from `user_id` when that is a record id. The readers
 * that decide about writes from the client rows (`clients.fixed.ip.set`, `devices.ip.apply`, `devices.ip.plan`) and `topology.build` never use a
 * v2 row. Hand-written fixtures, documentation MACs (RFC 7042) and addresses (RFC 5737) only.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { ROWS_BY_ID, rowsForOp } from "../src/lib/rows/table.mjs";
import { orderRows } from "../src/lib/select.mjs";
import * as clientLib from "../src/lib/normalize/client.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const STA_ROW = "clients.list@legacy:stat-sta";
const V2_ROW = "clients.list@legacy:v2-clients-active";
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const envelope = (data) => ({ meta: { rc: "ok" }, data });
const ok = envelope([]);
const V2_ROWS = () => fixture("legacy/v2-clients-active").rows;
const staRow = (n, extra = {}) => ({
	_id: `c1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	user_id: `a1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	mac: mac(n),
	ip: `192.0.2.${n}`,
	hostname: `doc-client-${n}`,
	...extra
});
const deviceRow = (n, name) => ({
	_id: `b1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	mac: mac(n),
	ip: `192.0.2.${n}`,
	name,
	type: "usw",
	model: "US8",
	adopted: true,
	state: 1
});
const RULES = {
	sections: [
		{ id: "room", pattern: "\\bR(?<n>\\d{2})\\b", flags: "i", second: "n", ip: { third: 100, fourth: "second", fourthOffset: 40 } }
	],
	ip: { prefix: "198.51" }
};
const gone = { status: 404, body: { meta: { rc: "error", msg: "api.err.NotFound" }, data: [] } };

/** The path of every request after `mark` without the console's proxy prefix, as `METHOD path`: what went on the wire. */
const wire = (fetch, mark = 0) =>
	fetch.calls.slice(mark).map((call) => `${call.method} ${new URL(call.url).pathname.replace(/^\/proxy\/network\//, "")}`);
const STA_READ = "GET api/s/default/stat/sta";
const V2_READ = "GET v2/api/site/default/clients/active";
const reads = (fetch, mark = 0) => wire(fetch, mark).filter((line) => line === STA_READ || line === V2_READ);

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

/**
 * A legacy console that answers `stat/sta` while the probe runs (so the clients collection is usable); flip `state.sta` afterwards to refuse
 * it. `known: false` leaves every version source out. `fail` makes the request fail at the network.
 */
async function open({ sta = { body: envelope([staRow(1)]) }, v2 = { body: V2_ROWS() }, known = true, devices = [], first = [] } = {}) {
	const state = { sta, v2 };
	const base = mockFetch([
		...first,
		{
			path: /\/stat\/sta$/,
			get status() {
				return state.sta.status ?? 200;
			},
			get body() {
				return state.sta.body ?? ok;
			}
		},
		{
			path: /\/v2\/api\/site\/[^/]+\/clients\/active$/,
			get status() {
				return state.v2.status ?? 200;
			},
			get body() {
				return state.v2.body ?? {};
			}
		},
		{ path: /\/stat\/device$/, body: envelope(devices) },
		{ path: /\/rest\/user$/, body: envelope([]) },
		{ method: "PUT", path: /\/rest\/(user|device)\/[^/]+$/, body: ok },
		...legacyRoutes({ devices: false, userRecords: false, sta: false, ...(known ? {} : { sysinfo: false, sites: false }) })
	]);
	const fetch = async (url, init) => {
		if (state.sta.fail && /\/stat\/sta$/.test(new URL(String(url)).pathname)) {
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
	expect((await unifi.capabilities()).clients).toBe("legacy");
	return { unifi, fetch, state, mark: fetch.calls.length };
}

describe("the row table", () => {
	test("the active-clients row is ready, bare-array, unknown range, after stat/sta and names the recording", () => {
		const row = ROWS_BY_ID[V2_ROW];
		expect(row).toMatchObject({
			ready: true,
			blockedBy: null,
			lane: "legacy",
			family: "clients:v2",
			network: null,
			listAt: "$",
			fallback: true
		});
		expect(row.sources.join(" ")).toMatch(/recording/);
		expect(row.verified).toBe(row.evidence.some((e) => e.outcome === "answered" || e.outcome === "empty"));
		const ids = rowsForOp("clients.list").map((r) => r.id);
		expect(ids.indexOf(STA_ROW)).toBeLessThan(ids.indexOf(V2_ROW));
	});

	test("the other rows named in #49 stay not ready", () => {
		for (const id of [
			"clients.records@legacy:v2-clients-history",
			"clients.records@legacy:stat-alluser",
			"clients.fixed.ip.set@legacy:v2-client-patch"
		]) {
			expect(ROWS_BY_ID[id].ready, id).toBe(false);
		}
	});
});

describe("the order: stat/sta first, whatever the version or the lane that went first", () => {
	const all = rowsForOp("clients.list");
	const controllers = [
		["a known 10.x", { surface: "unifi-os", network: { version: "10.1.89" } }],
		["an unknown version on a console", { surface: "unifi-os", network: { version: null } }],
		["an unknown surface and version", { surface: null, network: { version: null } }],
		["no controller block", null]
	];

	test.each(controllers)("%s, legacy only: stat/sta first", (_name, controller) => {
		const { walk, first } = orderRows(all, controller, { lanes: { official: false, legacy: true } });
		expect(first.id).toBe(STA_ROW);
		expect(walk.map((r) => r.id)).toEqual([STA_ROW, V2_ROW]);
	});

	test.each(controllers)("%s, official lane usable: official first, then stat/sta, then the v2 row", (_name, controller) => {
		const { walk } = orderRows(all, controller, { officialCovers: true });
		expect(walk.map((r) => r.id)).toEqual(["clients.list@official:clients", STA_ROW, V2_ROW]);
	});
});

describe("the normaliser", () => {
	const normalise = (row) => clientLib.legacyClientFromActiveRow(row);

	test("gives the shape a stat/sta row gives, key for key", () => {
		const fromSta = clientLib.legacyClientFromStaRow(staRow(1, { network: "Default", network_id: "d1a2b3c4d5e6f7a8b9c0d101" }));
		expect(Object.keys(normalise(V2_ROWS()[0]))).toEqual(Object.keys(fromSta));
	});

	test("reads the v2 fields: names, network, fixed address, and the record id from user_id", () => {
		const [first, second] = V2_ROWS();
		expect(normalise(first)).toEqual({
			mac: mac(0x41),
			ip: "192.0.2.41",
			hostname: "doc-laptop",
			network: "Default",
			networkId: "d1a2b3c4d5e6f7a8b9c0d101",
			fixed: false,
			active: true,
			id: "a1a2b3c4d5e6f7a8b9c0d101"
		});
		expect(normalise(second)).toMatchObject({ mac: mac(0x42), fixed: "192.0.2.42", network: "Guest", id: "a1a2b3c4d5e6f7a8b9c0d102" });
	});

	test("never uses the row's own id for id: a missing or malformed user_id leaves it null", () => {
		const [first] = V2_ROWS();
		const { user_id: ___drop, ...noUser } = first;
		expect(normalise(noUser).id).toBeNull();
		for (const user_id of ["", "not-a-record-id", "a1a2b3c4d5e6f7a8b9c0d1", "A1A2B3C4D5E6F7A8B9C0D101Z0", 12, null, {}]) {
			expect(normalise({ ...first, user_id }).id, String(user_id)).toBeNull();
		}
		// an uppercase record id is still a record id
		expect(normalise({ ...first, user_id: "A1A2B3C4D5E6F7A8B9C0D101" }).id).toBe("A1A2B3C4D5E6F7A8B9C0D101");
	});

	test("a row with no usable MAC is dropped, and an address with a leading zero is repaired as stat/sta repairs it", () => {
		const [first] = V2_ROWS();
		expect(normalise({ ...first, mac: "not-a-mac" })).toBeNull();
		expect(normalise(null)).toBeNull();
		expect(normalise({ ...first, ip: "192.000.002.041" }).ip).toBe("192.0.2.41");
	});
});

describe("clients.list through the fallback", () => {
	test("stat/sta answers: it is the only client read sent, with a known and an unknown version", async () => {
		for (const known of [true, false]) {
			rowCache.clear();
			const { unifi, fetch, mark } = await open({ known });
			const list = await unifi.clients.list({ enrich: false });
			expect(list.map((c) => c.mac)).toEqual([mac(1)]);
			expect(reads(fetch, mark)).toEqual([STA_READ]);
			await unifi.slothlet.shutdown();
		}
	});

	test("a 404 from stat/sta moves to the v2 row, and its rows come back in the stat/sta shape", async () => {
		const { unifi, fetch, state, mark } = await open();
		state.sta = gone;
		const list = await unifi.clients.list({ enrich: false });
		expect(list.map((c) => [c.mac, c.id, c.active])).toEqual([
			[mac(0x41), "a1a2b3c4d5e6f7a8b9c0d101", true],
			[mac(0x42), "a1a2b3c4d5e6f7a8b9c0d102", true]
		]);
		expect(reads(fetch, mark)).toEqual([STA_READ, V2_READ]);
		expect((await unifi.capabilities()).operations["clients.list"]).toMatchObject({ status: "answered", row: V2_ROW, after: [STA_ROW] });
		await unifi.slothlet.shutdown();
	});

	test("the fallback works with an unknown version, and enrichment runs on its rows", async () => {
		const { unifi, state } = await open({ known: false });
		state.sta = gone;
		const list = await unifi.clients.list();
		expect(list).toHaveLength(2);
		expect(list[0]).toMatchObject({ mac: mac(0x41), hostname: "doc-laptop" });
		await unifi.slothlet.shutdown();
	});

	test("an empty array is an empty list", async () => {
		const { unifi, state } = await open({ v2: { body: [] } });
		state.sta = gone;
		expect(await unifi.clients.list({ enrich: false })).toEqual([]);
		expect((await unifi.capabilities()).operations["clients.list"]).toMatchObject({ status: "answered", row: V2_ROW });
		await unifi.slothlet.shutdown();
	});

	test.each([
		["an object", { data: V2_ROWS() }],
		["an empty object", {}],
		["a string", JSON.stringify("not a list")],
		["null", null]
	])("%s is not a list: the call is unavailable, never a list", async (_name, body) => {
		const { unifi, state } = await open({ v2: { body } });
		state.sta = gone;
		await expect(unifi.clients.list({ enrich: false })).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		await unifi.slothlet.shutdown();
	});

	test.each([
		["a 401", { status: 401, body: { meta: { rc: "error", msg: "api.err.LoginRequired" } } }],
		["a 403", { status: 403, body: { meta: { rc: "error", msg: "api.err.NoPermission" } } }],
		["a 500", { status: 500, body: { meta: { rc: "error", msg: "api.err.Server" } } }],
		["a network error", { fail: true }]
	])("%s from stat/sta is terminal: the v2 row is never tried", async (_name, sta) => {
		const { unifi, fetch, state, mark } = await open();
		state.sta = sta;
		await expect(unifi.clients.list({ enrich: false })).rejects.toBeDefined();
		expect(reads(fetch, mark).filter((line) => line === V2_READ)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a row with no user_id lists with id null and the call still answers", async () => {
		const [first, second] = V2_ROWS();
		const { user_id: ___drop, ...noUser } = first;
		const { unifi, state } = await open({ v2: { body: [noUser, second] } });
		state.sta = gone;
		const list = await unifi.clients.list({ enrich: false });
		expect(list.map((c) => c.id)).toEqual([null, "a1a2b3c4d5e6f7a8b9c0d102"]);
		await unifi.slothlet.shutdown();
	});
});

describe("the readers that decide about writes never use a v2 row", () => {
	const v2Reads = (fetch, mark) => reads(fetch, mark).filter((line) => line === V2_READ);
	const wrote = (fetch, mark) => wire(fetch, mark).some((line) => line.startsWith("PUT "));

	/** The fallback answered once for an unconfined read, and stat/sta stays refused. */
	const afterFallback = async (parts) => {
		const opened = await open(parts);
		opened.state.sta = gone;
		await opened.unifi.clients.list({ enrich: false });
		return { ...opened, mark: opened.fetch.calls.length };
	};

	test("clients.fixed.ip.set refuses, with the 404 of stat/sta as the cause, also after the fallback answered a list", async () => {
		const { unifi, fetch, mark } = await afterFallback();
		await expect(unifi.clients.fixed.ip.set(mac(0x41), "192.0.2.77")).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE",
			capability: "clients",
			cause: { status: 404 },
			attempts: [{ outcome: "refused", status: 404 }]
		});
		expect(v2Reads(fetch, mark)).toEqual([]);
		expect(wrote(fetch, mark)).toBe(false);
		await unifi.slothlet.shutdown();
	});

	test("devices.ip.apply (the reservation write) refuses, also after the fallback answered a list", async () => {
		const { unifi, fetch, state } = await open({ devices: [deviceRow(1, "R01 switch")] });
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan.summary.set).toBeGreaterThan(0);
		state.sta = gone;
		await unifi.clients.list({ enrich: false });
		const mark = fetch.calls.length;
		await expect(unifi.devices.ip.apply(plan)).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE",
			capability: "clients",
			cause: { status: 404 },
			attempts: [{ outcome: "refused", status: 404 }]
		});
		expect(v2Reads(fetch, mark)).toEqual([]);
		expect(wrote(fetch, mark)).toBe(false);
		await unifi.slothlet.shutdown();
	});

	test("devices.ip.plan plans from the devices alone and says the clients are unknown, sending no v2 read", async () => {
		const { unifi, fetch, mark } = await afterFallback({ devices: [deviceRow(1, "R01 switch")] });
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan.clientsKnown).toBe(false);
		expect(plan.entries).toHaveLength(1);
		expect(v2Reads(fetch, mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("topology.build stays on stat/sta: its clients read is refused, the build goes on without clients, and no v2 read is sent", async () => {
		const { unifi, fetch, mark } = await afterFallback({ devices: [deviceRow(1, "R01 switch")] });
		const tree = await unifi.topology.build({ lane: "legacy" });
		expect(tree.sources.clients).toBe("unavailable");
		expect(v2Reads(fetch, mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});

describe("the row cache", () => {
	test("the fallback is never remembered: the next call asks stat/sta first again, and the report still says the fallback answered", async () => {
		const { unifi, fetch, state, mark } = await open();
		state.sta = gone;
		await unifi.clients.list({ enrich: false });
		expect((await unifi.capabilities()).operations["clients.list"]).toMatchObject({ status: "answered", row: V2_ROW });
		const next = fetch.calls.length;
		await unifi.clients.list({ enrich: false });
		expect(reads(fetch, next)).toEqual([STA_READ, V2_READ]);
		expect(reads(fetch, mark)).toEqual([STA_READ, V2_READ, STA_READ, V2_READ]);
		await unifi.slothlet.shutdown();
	});

	test("stat/sta refuses once and then answers: the next call returns the stat/sta rows and sends no v2 read", async () => {
		const { unifi, fetch, state } = await open();
		state.sta = gone;
		await unifi.clients.list({ enrich: false });
		state.sta = { body: envelope([staRow(1)]) };
		const mark = fetch.calls.length;
		const list = await unifi.clients.list({ enrich: false });
		expect(list.map((c) => [c.mac, c.id])).toEqual([[mac(1), staRow(1)._id]]);
		expect(reads(fetch, mark)).toEqual([STA_READ]);
		await unifi.slothlet.shutdown();
	});
});
