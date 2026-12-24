/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/probe-clients-fallback.test.vitest.mjs
 *	@Date: 2026-12-12T08:28:28-08:00 (1797092908)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-19T18:02:45-08:00 (1797732165)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The probe's clients verdict tries the ready legacy `clients.list` rows in the walk's order, as the static-DNS check does (lib-unifi#49):
 * `stat/sta` first, the v2 active-clients row only after `stat/sta` was refused. A controller without `stat/sta` is therefore `clients: "legacy"` when
 * the v2 row answers, and stays `"none"` after a 401, 403, 5xx, a network error or a body that is not a list. A TLS pin mismatch still rejects. The
 * readers kept to `stat/sta` meet that verdict with `stat/sta` refused and never use the v2 row. Hand-written fixtures, documentation values only.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { TlsPinError } from "../src/lib/errors.mjs";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const envelope = (data) => ({ meta: { rc: "ok" }, data });
const ok = envelope([]);
const V2_ROWS = () => fixture("legacy/v2-clients-active").rows;
const gone = { status: 404, body: { meta: { rc: "error", msg: "api.err.NotFound" }, data: [] } };
const STA_READ = "GET api/s/default/stat/sta";
const V2_READ = "GET v2/api/site/default/clients/active";
const NETWORK = { type: "static", netmask: "255.255.255.0", gateway: "192.0.2.1", dns1: "192.0.2.2", bonding_enabled: false };
const deviceRow = (n, name) => ({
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
const RULES = {
	sections: [
		{ id: "room", pattern: "\\bR(?<n>\\d{2})\\b", flags: "i", second: "n", ip: { third: 100, fourth: "second", fourthOffset: 40 } }
	],
	ip: { prefix: "198.51" }
};

const wire = (fetch, mark = 0) =>
	fetch.calls.slice(mark).map((call) => `${call.method} ${new URL(call.url).pathname.replace(/^\/proxy\/network\//, "")}`);
const clientReads = (fetch, mark = 0) => wire(fetch, mark).filter((line) => line === STA_READ || line === V2_READ);

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

/** `sta` and `v2` are `{ status, body, fail, pin }`; the mock reads them at each request. */
async function open({ sta = { body: envelope([]) }, v2 = { body: V2_ROWS() }, devices = [] } = {}) {
	const state = { sta, v2 };
	// A route whose answer is read at each request, so a test can flip `state.sta` after the probe.
	const route = (path, key) => ({
		path,
		get status() {
			return state[key].status ?? 200;
		},
		get body() {
			return state[key].body ?? ok;
		}
	});
	const base = mockFetch([
		route(/\/stat\/sta$/, "sta"),
		route(/\/v2\/api\/site\/[^/]+\/clients\/active$/, "v2"),
		{ path: /\/stat\/device$/, body: envelope(devices) },
		{ path: /\/rest\/user$/, body: envelope([]) },
		{ method: "PUT", path: /\/rest\/(user|device)\/[^/]+$/, body: ok },
		...legacyRoutes({ devices: false, userRecords: false, sta: false })
	]);
	const fetch = async (url, init) => {
		const { pathname } = new URL(String(url));
		const key = /\/stat\/sta$/.test(pathname) ? "sta" : /\/clients\/active$/.test(pathname) ? "v2" : null;
		if (key && (state[key].fail || state[key].pin)) {
			base.calls.push({ url: String(url), method: (init?.method ?? "GET").toUpperCase(), headers: {}, body: null, pathname });
			if (state[key].pin)
				throw new TypeError("fetch failed", { cause: new TlsPinError("TLS_PIN_MISMATCH", "the presented key is not pinned") });
			throw new TypeError("fetch failed");
		}
		return base(url, init);
	};
	fetch.calls = base.calls;
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	return { unifi, fetch, state };
}

describe("the clients verdict at probe time", () => {
	test("stat/sta answers: the verdict is legacy and no v2 read is sent", async () => {
		const { unifi, fetch } = await open();
		expect((await unifi.capabilities()).clients).toBe("legacy");
		expect(clientReads(fetch)).toEqual([STA_READ]);
		await unifi.slothlet.shutdown();
	});

	test("stat/sta refused and the v2 row answers: the verdict is legacy, each read sent once", async () => {
		const { unifi, fetch } = await open({ sta: gone });
		expect((await unifi.capabilities()).clients).toBe("legacy");
		expect(clientReads(fetch)).toEqual([STA_READ, V2_READ]);
		// and the leaf lists the clients from the v2 row
		const list = await unifi.clients.list({ enrich: false });
		expect(list.map((c) => c.mac)).toEqual([mac(0x41), mac(0x42)]);
		await unifi.slothlet.shutdown();
	});

	test("an empty v2 array answers: the controller has the route, so the verdict is legacy", async () => {
		const { unifi } = await open({ sta: gone, v2: { body: [] } });
		expect((await unifi.capabilities()).clients).toBe("legacy");
		await unifi.slothlet.shutdown();
	});

	test("the clients read still comes after the static-DNS check and before nothing else is added", async () => {
		const { unifi, fetch } = await open();
		await unifi.capabilities();
		const lines = wire(fetch);
		const dns = lines.findIndex((line) => /static-dns$/.test(line));
		expect(dns).toBeGreaterThan(-1);
		expect(lines.indexOf(STA_READ)).toBeGreaterThan(dns);
		await unifi.slothlet.shutdown();
	});

	test.each([
		["a 404", gone],
		["a 401", { status: 401, body: { meta: { rc: "error", msg: "api.err.LoginRequired" } } }],
		["a 403", { status: 403, body: { meta: { rc: "error", msg: "api.err.NoPermission" } } }],
		["a 500", { status: 500, body: { meta: { rc: "error", msg: "api.err.Server" } } }],
		["a network error", { fail: true }]
	])("%s from v2 after a refused stat/sta leaves the verdict none", async (_name, v2) => {
		const { unifi, fetch } = await open({ sta: gone, v2 });
		expect((await unifi.capabilities()).clients).toBe("none");
		expect(clientReads(fetch).filter((line) => line === V2_READ)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test.each([
		["an object", { data: V2_ROWS() }],
		["an empty object", {}],
		["null", null],
		["a string", JSON.stringify("not a list")]
	])("%s from v2 is no list: the verdict stays none", async (_name, body) => {
		const { unifi } = await open({ sta: gone, v2: { body } });
		expect((await unifi.capabilities()).clients).toBe("none");
		await unifi.slothlet.shutdown();
	});

	test.each([
		["a 401", { status: 401, body: { meta: { rc: "error", msg: "api.err.LoginRequired" } } }],
		["a 403", { status: 403, body: { meta: { rc: "error", msg: "api.err.NoPermission" } } }],
		["a 500", { status: 500, body: { meta: { rc: "error", msg: "api.err.Server" } } }],
		["a network error", { fail: true }]
	])("%s from stat/sta is terminal: the verdict is none and v2 is never asked", async (_name, sta) => {
		const { unifi, fetch } = await open({ sta });
		expect((await unifi.capabilities()).clients).toBe("none");
		expect(clientReads(fetch)).toEqual([STA_READ]);
		await unifi.slothlet.shutdown();
	});

	test("a pin mismatch on the v2 read rejects the probe", async () => {
		const { unifi } = await open({ sta: gone, v2: { pin: true } });
		await expect(unifi.capabilities()).rejects.toMatchObject({ code: "TLS_PIN_MISMATCH" });
		await unifi.slothlet.shutdown();
	});

	test("a pin mismatch on the stat/sta read rejects the probe", async () => {
		const { unifi } = await open({ sta: { pin: true } });
		await expect(unifi.capabilities()).rejects.toMatchObject({ code: "TLS_PIN_MISMATCH" });
		await unifi.slothlet.shutdown();
	});
});

describe("the readers kept to stat/sta meet a legacy verdict with stat/sta refused", () => {
	const v2Reads = (fetch, mark) => clientReads(fetch, mark).filter((line) => line === V2_READ);
	const wrote = (fetch, mark) => wire(fetch, mark).some((line) => line.startsWith("PUT "));

	test("clients.fixed.ip.set stops with the 404 of stat/sta: nothing written, no v2 read", async () => {
		const { unifi, fetch } = await open({ sta: gone });
		await unifi.capabilities();
		const mark = fetch.calls.length;
		await expect(unifi.clients.fixed.ip.set(mac(0x41), "192.0.2.77")).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE",
			capability: "clients",
			cause: { status: 404 }
		});
		expect(v2Reads(fetch, mark)).toEqual([]);
		expect(wrote(fetch, mark)).toBe(false);
		await unifi.slothlet.shutdown();
	});

	test("devices.ip.apply stops the same way, also after the v2 row was cached by a list", async () => {
		const { unifi, fetch, state } = await open({ devices: [deviceRow(1, "R01 switch")] });
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan.summary.set).toBeGreaterThan(0);
		state.sta = gone;
		await unifi.capabilities({ refresh: true });
		await unifi.clients.list({ enrich: false });
		const mark = fetch.calls.length;
		await expect(unifi.devices.ip.apply(plan)).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE",
			capability: "clients",
			cause: { status: 404 }
		});
		expect(v2Reads(fetch, mark)).toEqual([]);
		expect(wrote(fetch, mark)).toBe(false);
		await unifi.slothlet.shutdown();
	});

	test("devices.ip.plan plans from the devices alone with clientsKnown false", async () => {
		const { unifi, fetch } = await open({ sta: gone, devices: [deviceRow(1, "R01 switch")] });
		await unifi.capabilities();
		const mark = fetch.calls.length;
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan.clientsKnown).toBe(false);
		expect(plan.entries).toHaveLength(1);
		expect(v2Reads(fetch, mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("topology.build builds without clients and reads no v2 row", async () => {
		const { unifi, fetch } = await open({ sta: gone, devices: [deviceRow(1, "R01 switch")] });
		await unifi.capabilities();
		const mark = fetch.calls.length;
		const tree = await unifi.topology.build({ lane: "legacy" });
		expect(tree.sources.clients).toBe("unavailable");
		expect(v2Reads(fetch, mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});

describe("every refusal of stat/sta, not only a 404, while the v2 row answers", () => {
	const REFUSALS = [
		["a 404", gone],
		["a 400", { status: 400, body: { meta: { rc: "error", msg: "api.err.Invalid" }, data: [] } }],
		["a 405", { status: 405, body: { meta: { rc: "error", msg: "api.err.Invalid" }, data: [] } }],
		["a 200 error envelope", { status: 200, body: { meta: { rc: "error", msg: "api.err.Invalid" }, data: [] } }]
	];
	const v2Reads = (fetch, mark) => clientReads(fetch, mark).filter((line) => line === V2_READ);
	const wrote = (fetch, mark) => wire(fetch, mark).some((line) => line.startsWith("PUT "));

	describe.each(REFUSALS)("%s", (_name, refusal) => {
		test("devices.ip.plan plans from the devices alone, when the probe saw the refusal", async () => {
			const { unifi, fetch } = await open({ sta: refusal, devices: [deviceRow(1, "R01 switch")] });
			expect((await unifi.capabilities()).clients).toBe("legacy");
			const mark = fetch.calls.length;
			const plan = await unifi.devices.ip.plan(RULES);
			expect(plan.clientsKnown).toBe(false);
			expect(plan.entries).toHaveLength(1);
			expect(v2Reads(fetch, mark)).toEqual([]);
			await unifi.slothlet.shutdown();
		});

		test("devices.ip.plan plans from the devices alone, when stat/sta started refusing after a good probe", async () => {
			const { unifi, fetch, state } = await open({ devices: [deviceRow(1, "R01 switch")] });
			await unifi.capabilities();
			state.sta = refusal;
			const mark = fetch.calls.length;
			const plan = await unifi.devices.ip.plan(RULES);
			expect(plan.clientsKnown).toBe(false);
			expect(v2Reads(fetch, mark)).toEqual([]);
			await unifi.slothlet.shutdown();
		});

		test("clients.fixed.ip.set fails with CAPABILITY_UNAVAILABLE saying the full client list was refused, the refusal as its cause, nothing written", async () => {
			const { unifi, fetch } = await open({ sta: refusal });
			await unifi.capabilities();
			const mark = fetch.calls.length;
			const error = await unifi.clients.fixed.ip.set(mac(0x41), "192.0.2.77").catch((caught) => caught);
			expect(error).toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "clients" });
			expect(error.message).toMatch(/full client list/);
			expect(error.cause).toBeDefined();
			expect(wrote(fetch, mark)).toBe(false);
			expect(v2Reads(fetch, mark)).toEqual([]);
			await unifi.slothlet.shutdown();
		});

		test("devices.ip.apply fails the same way", async () => {
			const { unifi, fetch, state } = await open({ devices: [deviceRow(1, "R01 switch")] });
			const plan = await unifi.devices.ip.plan(RULES);
			state.sta = refusal;
			await unifi.capabilities({ refresh: true });
			const mark = fetch.calls.length;
			const error = await unifi.devices.ip.apply(plan).catch((caught) => caught);
			expect(error).toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "clients" });
			expect(error.message).toMatch(/full client list/);
			expect(wrote(fetch, mark)).toBe(false);
			await unifi.slothlet.shutdown();
		});
	});

	test.each([
		["a 500", { status: 500, body: { meta: { rc: "error", msg: "api.err.Server" } } }],
		["a 403", { status: 403, body: { meta: { rc: "error", msg: "api.err.NoPermission" } } }]
	])("%s from stat/sta after a good probe still throws from the plan and from the write, unmapped", async (_name, refusal) => {
		const { unifi, state } = await open({ devices: [deviceRow(1, "R01 switch")] });
		await unifi.capabilities();
		state.sta = refusal;
		await expect(unifi.devices.ip.plan(RULES)).rejects.toMatchObject({ name: "ApiError", status: refusal.status });
		await expect(unifi.clients.fixed.ip.set(mac(0x41), "192.0.2.77")).rejects.toMatchObject({ name: "ApiError", status: refusal.status });
		await unifi.slothlet.shutdown();
	});
});
