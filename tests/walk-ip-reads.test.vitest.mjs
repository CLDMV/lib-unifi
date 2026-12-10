/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/walk-ip-reads.test.vitest.mjs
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
 * @fileoverview The reads under `clients.fixed.ip.set`, `devices.ip.plan`, `devices.ip.apply` and `devices.ip.set` run on the walk, confined to
 * the legacy lane (lib-unifi#33 stage 13, gap G2). Each read sends the request it always sent (the same GET, the same path), shows in the
 * operations report, remembers the ids it read, and a `"none"` clients verdict refuses it. Hand-written rows, documentation MACs (RFC 7042)
 * and documentation addresses (RFC 5737) only.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const T = (n) => `198.51.100.${n}`;
const STA_ROW = "clients.list@legacy:stat-sta";
const RECORDS_ROW = "clients.records@legacy:rest-user";
const DEVICE_ROW = "devices.list@legacy:stat-device";
const RULES = {
	sections: [
		{ id: "room", pattern: "\\bR(?<n>\\d{2})\\b", flags: "i", second: "n", ip: { third: 100, fourth: "second", fourthOffset: 40 } }
	],
	ip: { prefix: "198.51" }
};
const NETWORK = { type: "static", netmask: "255.255.255.0", gateway: T(1), dns1: T(2), dnssuffix: "example.test", bonding_enabled: false };

const deviceId = (n) => `b1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`;
const userId = (n) => `u1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`;
const device = (n, name, extra = {}) => ({
	_id: deviceId(n),
	mac: mac(n),
	ip: `192.0.2.${n}`,
	name,
	type: "usw",
	model: "US8",
	adopted: true,
	config_network: { ...NETWORK, ip: `192.0.2.${n}` },
	...extra
});
/** A stat/sta row whose `user_id` differs from its `_id`: the write must be addressed to the `user_id` the controller sent. */
const staRow = (n, extra = {}) => ({
	_id: `c1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	user_id: userId(n),
	mac: mac(n),
	ip: `192.0.2.${n}`,
	hostname: `doc-client-${n}`,
	...extra
});
const record = (n, extra = {}) => ({ _id: userId(n), mac: mac(n), name: `doc-client-${n}`, ...extra });
const ok = { meta: { rc: "ok" }, data: [] };
const envelope = (data) => ({ meta: { rc: "ok" }, data });

/** The method, path and query of every request after `mark`, in order: what went on the wire. */
const wire = (fetch, mark) =>
	fetch.calls.slice(mark).map((call) => {
		const url = new URL(call.url);
		return `${call.method} ${url.pathname.replace(/^.*\/api\/s\/[^/]+\//, "")}${url.search}${call.body ? ` ${call.body}` : ""}`;
	});
const gets = (fetch, mark) => wire(fetch, mark).filter((line) => line.startsWith("GET "));

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

/**
 * A legacy controller serving these rows. `staOn.value = false` answers `stat/sta` with a 404 (so the probe finds the clients collection
 * unusable: a `"none"` verdict); flip it to true after the probe to serve rows again.
 */
async function open({ devices = [], clients = [], records = [], first = [], staOn = { value: true } } = {}) {
	const fetch = mockFetch([
		...first,
		{ path: /\/stat\/device$/, body: envelope(devices) },
		{ path: /\/rest\/user$/, body: envelope(records) },
		{ path: /\/stat\/sta$/, body: envelope(clients), match: () => staOn.value },
		{ method: "PUT", path: /\/rest\/user\/[^/]+$/, body: ok },
		{ method: "PUT", path: /\/rest\/device\/[^/]+$/, body: ok },
		...legacyRoutes({ devices: false, userRecords: false, sta: false })
	]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	await unifi.capabilities();
	return { unifi, fetch, mark: fetch.calls.length };
}

/** An official-shaped id on a legacy row. */
const UUID_ID = "11111111-2222-4333-8444-555555555555";

/**
 * A controller with both APIs, where the probe names the official lane for clients and devices, serving legacy rows whose `_id` has the
 * official id format. Only a lane remembered from the list read keeps a lookup of such an id off the official lane (the probe and the
 * id's shape both say official).
 */
async function openBoth(parts) {
	const fetch = mockFetch([
		{ path: /\/stat\/device$/, body: envelope(parts.devices ?? []) },
		{ path: /\/rest\/user$/, body: envelope(parts.records ?? []) },
		{ path: /\/stat\/sta$/, body: envelope(parts.clients ?? []) },
		{ method: "PUT", path: /\/rest\/(user|device)\/[^/]+$/, body: ok },
		...officialRoutes(),
		...legacyRoutes({ devices: false, userRecords: false, sta: false })
	]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key", ...LEGACY_CREDS } });
	const report = await unifi.capabilities();
	expect([report.clients, report.devices]).toEqual(["official", "official"]);
	return { unifi, fetch };
}

/** After the read, a lookup of the legacy row's official-format id is refused as that format sent to a legacy route, and nothing is sent. */
async function expectLegacyIdRemembered(unifi, fetch, area) {
	const mark = fetch.calls.length;
	await expect(unifi[area].get(UUID_ID)).rejects.toMatchObject({ code: "VALIDATION_ID_LANE" });
	expect(fetch.calls.slice(mark)).toEqual([]);
}

const operation = async (unifi, name) => (await unifi.capabilities()).operations[name];

/** A controller whose probe found the clients collection unusable (`stat/sta` refused), and then serves it. */
async function openClientsNone(parts = {}) {
	const staOn = { value: false };
	const opened = await open({ ...parts, staOn });
	expect((await opened.unifi.capabilities()).clients).toBe("none");
	staOn.value = true;
	return { ...opened, mark: opened.fetch.calls.length };
}

describe("clients.fixed.ip.set: its two reads", () => {
	test("sends rest/user then stat/sta, as before, and writes to the record id", async () => {
		const { unifi, fetch, mark } = await open({ records: [record(1)], clients: [staRow(1)] });
		const result = await unifi.clients.fixed.ip.set(mac(1), "192.0.2.71");
		expect(result).toMatchObject({ ok: true, id: userId(1) });
		expect(wire(fetch, mark)).toEqual([
			"GET rest/user",
			"GET stat/sta",
			`PUT rest/user/${userId(1)} ${JSON.stringify({ fixed_ip: "192.0.2.71", use_fixedip: true })}`
		]);
		await unifi.slothlet.shutdown();
	});

	test("the stat/sta row is read as the controller sent it: with no record, the write goes to its user_id", async () => {
		const { unifi, fetch, mark } = await open({ records: [], clients: [staRow(2)] });
		await unifi.clients.fixed.ip.set(mac(2), "192.0.2.72");
		expect(wire(fetch, mark).at(-1)).toMatch(new RegExp(`^PUT rest/user/${userId(2)} `));
		await unifi.slothlet.shutdown();
	});

	test("both reads show in the operations report", async () => {
		const { unifi } = await open({ records: [record(1)], clients: [staRow(1)] });
		expect(await operation(unifi, "clients.records")).toMatchObject({ status: "untried" });
		expect(await operation(unifi, "clients.list")).toMatchObject({ status: "untried" });
		await unifi.clients.fixed.ip.set(mac(1), "192.0.2.71");
		expect(await operation(unifi, "clients.records")).toMatchObject({ status: "answered", row: RECORDS_ROW });
		expect(await operation(unifi, "clients.list")).toMatchObject({ status: "answered", row: STA_ROW });
		await unifi.slothlet.shutdown();
	});

	test("the client ids it read are remembered for the legacy lane", async () => {
		const { unifi, fetch } = await openBoth({ records: [record(1)], clients: [staRow(1, { _id: UUID_ID })] });
		await unifi.clients.fixed.ip.set(mac(1), "192.0.2.71");
		await expectLegacyIdRemembered(unifi, fetch, "clients");
		await unifi.slothlet.shutdown();
	});

	test("a missing rest/user collection (404) still resolves through stat/sta", async () => {
		const missing = { path: /\/rest\/user$/, status: 404, body: { meta: { rc: "error", msg: "api.err.NotFound" }, data: [] } };
		const { unifi, fetch, mark } = await open({ clients: [staRow(3)], first: [missing] });
		await unifi.clients.fixed.ip.set(mac(3), "192.0.2.73");
		expect(gets(fetch, mark)).toEqual(["GET rest/user", "GET stat/sta"]);
		expect(wire(fetch, mark).at(-1)).toMatch(new RegExp(`^PUT rest/user/${userId(3)} `));
		await unifi.slothlet.shutdown();
	});

	test('a "none" clients verdict refuses the stat/sta read and sends no write', async () => {
		const { unifi, fetch, mark } = await openClientsNone({ records: [record(1)], clients: [staRow(1)] });
		await expect(unifi.clients.fixed.ip.set(mac(1), "192.0.2.71")).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		expect(gets(fetch, mark)).not.toContain("GET stat/sta");
		expect(wire(fetch, mark).some((line) => line.startsWith("PUT "))).toBe(false);
		await unifi.slothlet.shutdown();
	});
});

describe("devices.ip.plan: its two reads", () => {
	test("reads stat/device, stat/sta and rest/user once each, as before", async () => {
		const { unifi, fetch, mark } = await open({ devices: [device(11, "R01 switch")], records: [record(11)] });
		await unifi.devices.ip.plan(RULES);
		expect(gets(fetch, mark).sort()).toEqual(["GET rest/user", "GET stat/device", "GET stat/sta"]);
		await unifi.slothlet.shutdown();
	});

	test("the clients and the records show in the operations report", async () => {
		const { unifi } = await open({ devices: [device(11, "R01 switch")], records: [record(11)] });
		await unifi.devices.ip.plan(RULES);
		expect(await operation(unifi, "clients.list")).toMatchObject({ status: "answered", row: STA_ROW });
		expect(await operation(unifi, "clients.records")).toMatchObject({ status: "answered", row: RECORDS_ROW });
		await unifi.slothlet.shutdown();
	});

	test("a missing rest/user collection (404) leaves the reservations unknown, as before", async () => {
		const missing = { path: /\/rest\/user$/, status: 404, body: { meta: { rc: "error", msg: "api.err.NotFound" }, data: [] } };
		const { unifi } = await open({ devices: [device(11, "R01 switch")], first: [missing] });
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan).toMatchObject({ fixedKnown: false });
		await unifi.slothlet.shutdown();
	});

	test('a "none" clients verdict refuses the stat/sta read', async () => {
		const { unifi, fetch, mark } = await openClientsNone({ devices: [device(11, "R01 switch")], records: [record(11)] });
		await expect(unifi.devices.ip.plan(RULES)).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		expect(gets(fetch, mark)).not.toContain("GET stat/sta");
		await unifi.slothlet.shutdown();
	});
});

describe("devices.ip.apply: its reads", () => {
	const chain = () => ({
		devices: [device(101, "R05 first"), device(102, "R06 second", { ip: T(45) }), device(103, "R07 third")],
		records: [record(101), record(102), record(103)]
	});

	test("the default write reads stat/sta once and rest/user once per step, as before, and writes the reservations", async () => {
		const { unifi, fetch } = await open(chain());
		const plan = await unifi.devices.ip.plan(RULES);
		const mark = fetch.calls.length;
		const result = await unifi.devices.ip.apply(plan, { batchSize: 10 });
		expect(result).toMatchObject({ ok: true, applied: 3, batches: 2 });
		expect(gets(fetch, mark)).toEqual(["GET stat/sta", "GET rest/user", "GET rest/user"]);
		await unifi.slothlet.shutdown();
	});

	test("a dry run reads rest/user once", async () => {
		const { unifi, fetch } = await open(chain());
		const plan = await unifi.devices.ip.plan(RULES);
		const mark = fetch.calls.length;
		await unifi.devices.ip.apply(plan, { dryRun: true });
		expect(gets(fetch, mark)).toEqual(["GET stat/sta", "GET rest/user"]);
		await unifi.slothlet.shutdown();
	});

	test("the device-config write also reads stat/device, between stat/sta and rest/user", async () => {
		const { unifi, fetch } = await open(chain());
		const plan = await unifi.devices.ip.plan(RULES);
		const mark = fetch.calls.length;
		await unifi.devices.ip.apply(plan, { write: "device-config", batchSize: 10 });
		expect(gets(fetch, mark)).toEqual(["GET stat/sta", "GET stat/device", "GET rest/user", "GET rest/user"]);
		await unifi.slothlet.shutdown();
	});

	test("every read shows in the operations report; the per-step re-read is pinned to the row that answered the first", async () => {
		const { unifi } = await open(chain());
		const plan = await unifi.devices.ip.plan(RULES);
		walkLog.clear();
		await unifi.devices.ip.apply(plan, { write: "device-config", batchSize: 10 });
		expect(await operation(unifi, "clients.list")).toMatchObject({ status: "answered", row: STA_ROW });
		expect(await operation(unifi, "devices.list")).toMatchObject({ status: "answered", row: DEVICE_ROW });
		expect(await operation(unifi, "clients.records")).toMatchObject({ status: "answered", row: RECORDS_ROW, reason: "pinned" });
		await unifi.slothlet.shutdown();
	});

	test('a "none" clients verdict refuses the stat/sta read, for either write, and sends nothing after it', async () => {
		for (const write of ["client-reservation", "device-config"]) {
			const staOn = { value: true };
			const { unifi, fetch } = await open({ ...chain(), staOn });
			const plan = await unifi.devices.ip.plan(RULES);
			staOn.value = false;
			await unifi.capabilities({ refresh: true });
			staOn.value = true;
			expect((await unifi.capabilities()).clients).toBe("none");
			const mark = fetch.calls.length;
			await expect(unifi.devices.ip.apply(plan, { write })).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
			expect(gets(fetch, mark)).not.toContain("GET stat/sta");
			expect(wire(fetch, mark).some((line) => line.startsWith("PUT "))).toBe(false);
			await unifi.slothlet.shutdown();
		}
	});
});

describe("devices.ip.set: its one read", () => {
	test("reads stat/device once and writes the device's own config, as before", async () => {
		const { unifi, fetch, mark } = await open({ devices: [device(21, "R01 switch")] });
		await unifi.devices.ip.set(mac(21), T(60), { netmask: NETWORK.netmask, gateway: T(1), dns1: T(2) });
		const lines = wire(fetch, mark);
		expect(lines[0]).toBe("GET stat/device");
		expect(lines).toHaveLength(2);
		expect(lines[1]).toMatch(new RegExp(`^PUT rest/device/${deviceId(21)} `));
		await unifi.slothlet.shutdown();
	});

	test("the read shows in the operations report", async () => {
		const { unifi } = await open({ devices: [device(21, "R01 switch")] });
		expect(await operation(unifi, "devices.list")).toMatchObject({ status: "untried" });
		await unifi.devices.ip.set(mac(21), T(60), { netmask: NETWORK.netmask, gateway: T(1), dns1: T(2) });
		expect(await operation(unifi, "devices.list")).toMatchObject({ status: "answered", row: DEVICE_ROW });
		await unifi.slothlet.shutdown();
	});

	test("the device ids it read are remembered for the legacy lane", async () => {
		const { unifi, fetch } = await openBoth({ devices: [device(21, "R01 switch", { _id: UUID_ID })] });
		await unifi.devices.ip.set(mac(21), T(60), { netmask: NETWORK.netmask, gateway: T(1), dns1: T(2) });
		await expectLegacyIdRemembered(unifi, fetch, "devices");
		await unifi.slothlet.shutdown();
	});

	test("an unlisted device is a 404-shaped ApiError, as before", async () => {
		const { unifi } = await open({ devices: [device(21, "R01 switch")] });
		await expect(unifi.devices.ip.set(mac(22), T(60), { netmask: NETWORK.netmask, gateway: T(1), dns1: T(2) })).rejects.toMatchObject({
			status: 404
		});
		await unifi.slothlet.shutdown();
	});

	test("a devices verdict of none does not refuse the read: devices only need a legacy login (lanes.mjs)", async () => {
		const { unifi, fetch, mark } = await open({ devices: [device(21, "R01 switch")] });
		expect((await unifi.capabilities()).devices).toBe("none");
		await unifi.devices.ip.set(mac(21), T(60), { netmask: NETWORK.netmask, gateway: T(1), dns1: T(2) });
		expect(gets(fetch, mark)).toEqual(["GET stat/device"]);
		await unifi.slothlet.shutdown();
	});
});
