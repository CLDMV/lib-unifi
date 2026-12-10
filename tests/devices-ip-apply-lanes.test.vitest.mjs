/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/devices-ip-apply-lanes.test.vitest.mjs
 *	@Date: 2026-12-09T17:44:09-08:00 (1796867049)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T17:57:20-08:00 (1796867840)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Tests for how `devices.ip.apply` picks the write: the default is the client reservation (`rest/user` fixed_ip) for every kind, a
 * device left on DHCP with its address reserved in the controller; `write: "device-config"` is the explicit opt-in that writes an adopted device's own
 * `config_network` instead, serving the entries it can and failing the others with a code and a reason (never falling back to the reservation).
 * `via` picks the API (no published Integration API operation sets an address, so the legacy lane runs). Hand-written rows, documentation MACs
 * (RFC 7042) and documentation addresses (RFC 5737) only.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const T = (n) => `198.51.100.${n}`;
const RULES = {
	sections: [
		{ id: "room", pattern: "\\bR(?<n>\\d{2})\\b", flags: "i", second: "n", ip: { third: 100, fourth: "second", fourthOffset: 40 } }
	],
	ip: { prefix: "198.51" }
};
const NETWORK = { type: "static", netmask: "255.255.255.0", gateway: T(1), dns1: T(2), dnssuffix: "example.test", bonding_enabled: false };

/** A legacy stat/device row; `config` is its config_network (null for a row that has none). */
const device = (n, name, { type = "uap", model = "U7PG2", config = { ...NETWORK, ip: T(200 + n) }, ...extra } = {}) => ({
	_id: `b1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	mac: mac(n),
	ip: T(200 + n),
	name,
	type,
	model,
	adopted: true,
	...(config ? { config_network: config } : {}),
	...extra
});
/** A legacy stat/sta client row (a camera, with its model in the ucore block). */
const camera = (n, name) => ({
	_id: `c1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	user_id: `u1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	mac: mac(n),
	ip: T(200 + n),
	hostname: name,
	name,
	unifi_device_info_from_ucore: { product_model: "UVC-G3-Flex" }
});
const record = (n) => ({ _id: `u1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`, mac: mac(n), name: `doc-client-${n}` });

const ok = { meta: { rc: "ok" }, data: [] };
const PUTS = [
	{ method: "PUT", path: /\/rest\/device\/[^/]+$/, body: ok },
	{ method: "PUT", path: /\/rest\/user\/[^/]+$/, body: ok }
];
const putCalls = (fetch) => fetch.calls.filter((call) => call.method === "PUT");
const writeCalls = (fetch) => fetch.calls.filter((call) => call.method !== "GET" && !/\/auth\/login$|\/api\/login$/.test(call.pathname));
const bodyOf = (call) => JSON.parse(call.body);

async function open({ devices = [], clients = [], records = [], put = PUTS } = {}) {
	const fetch = mockFetch([
		{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: devices } },
		{ path: /\/rest\/user$/, body: { meta: { rc: "ok" }, data: records } },
		{ path: /\/stat\/sta$/, body: { meta: { rc: "ok" }, data: clients } },
		...put,
		...legacyRoutes({ devices: false, userRecords: false, sta: false })
	]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	return { unifi, fetch };
}

/** switch, AP (both with config_network), an adopted AP row with none, a camera client and a gateway: one plan. Every MAC has a rest/user record. */
const mixed = () => ({
	devices: [
		device(1, "R01 switch", { type: "usw", model: "US8" }),
		device(2, "R02 ap"),
		device(3, "R03 gateway", { type: "udm", model: "UDM" }),
		device(4, "R04 old ap", { config: null })
	],
	clients: [camera(5, "R05 door")],
	records: [1, 2, 3, 4, 5].map(record)
});

const resultOf = (result, n) => result.results.find((entry) => entry.mac === mac(n));
const usersPut = (fetch) => putCalls(fetch).filter((call) => /\/rest\/user\//.test(call.pathname));
const devicePut = (fetch) => putCalls(fetch).filter((call) => /\/rest\/device\//.test(call.pathname));

describe("devices.ip.apply: the default write is the client reservation, for every kind", () => {
	test("a mixed plan (switch, AP, AP without config_network, camera, gateway): all five get the reservation, none touches rest/device", async () => {
		const { unifi, fetch } = await open(mixed());
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES));
		expect(result).toMatchObject({ ok: true, applied: 5, failed: 0, stale: 0, unknown: 0, notAttempted: 0 });
		for (const n of [1, 2, 3, 4, 5])
			expect(resultOf(result, n)).toMatchObject({ status: "applied", write: "client-reservation", lane: "legacy" });
		expect(
			usersPut(fetch)
				.map((call) => bodyOf(call).fixed_ip)
				.sort()
		).toEqual([T(41), T(42), T(43), T(44), T(45)]);
		expect(usersPut(fetch).every((call) => bodyOf(call).use_fixedip === true)).toBe(true);
		expect(devicePut(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("dryRun reports the reservation write and lane per entry and sends nothing with a side effect", async () => {
		const { unifi, fetch } = await open(mixed());
		const plan = await unifi.devices.ip.plan(RULES);
		const result = await unifi.devices.ip.apply(plan, { dryRun: true });
		expect(result.plan).toBe(plan);
		expect(result.requests).toHaveLength(5);
		for (const entry of result.requests) {
			expect(entry).toMatchObject({ dryRun: true, write: "client-reservation", lane: "legacy" });
			expect(entry.request.url).toMatch(/\/rest\/user\//);
		}
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("the default reads no stat/device rows and writes the same whether or not a device has a config_network", async () => {
		const parts = mixed();
		const { unifi, fetch } = await open(parts);
		const plan = await unifi.devices.ip.plan(RULES);
		const mark = fetch.calls.length;
		await unifi.devices.ip.apply(plan);
		expect(fetch.calls.slice(mark).filter((call) => /\/stat\/device$/.test(call.pathname))).toHaveLength(0);
		expect(usersPut(fetch)).toHaveLength(5);
		await unifi.slothlet.shutdown();
	});
});

describe('devices.ip.apply: write: "device-config" (explicit)', () => {
	test("serves the switch and the AP through their config_network; the camera, the config-less AP and the gateway fail with a code and a reason and get no other write", async () => {
		const { unifi, fetch } = await open(mixed());
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES), { write: "device-config" });
		expect(result).toMatchObject({ ok: false, applied: 2, failed: 3, stale: 0, unknown: 0, notAttempted: 0 });
		expect(resultOf(result, 1)).toMatchObject({ status: "applied", write: "device-config", lane: "legacy" });
		expect(resultOf(result, 2)).toMatchObject({ status: "applied", write: "device-config", lane: "legacy" });
		expect(resultOf(result, 5)).toMatchObject({
			status: "failed",
			write: "device-config",
			reason: "not-a-device",
			error: { code: "DEVICE_CONFIG_UNSERVABLE" }
		});
		expect(resultOf(result, 4)).toMatchObject({
			status: "failed",
			write: "device-config",
			reason: "no-config-network",
			error: { code: "VALIDATION_DEVICE_NO_NETWORK_CONFIG" }
		});
		expect(resultOf(result, 3)).toMatchObject({
			status: "failed",
			write: "device-config",
			reason: "gateway-unverified",
			error: { code: "DEVICE_GATEWAY_UNVERIFIED" }
		});
		const puts = devicePut(fetch);
		expect(puts.map((call) => bodyOf(call).config_network.ip).sort()).toEqual([T(41), T(42)]);
		expect(puts.every((call) => bodyOf(call).config_network.type === "static")).toBe(true);
		// never a silent fallback to the other write
		expect(usersPut(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("an entry it cannot serve fails but does not halt the run (it is refused before anything is sent for it)", async () => {
		const { unifi } = await open(mixed());
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES), { write: "device-config", batchSize: 1 });
		expect(result).toMatchObject({ applied: 2, failed: 3, notAttempted: 0 });
		await unifi.slothlet.shutdown();
	});

	test("dryRun reports each entry's request, and the refusals as data with their reason; nothing is sent", async () => {
		const { unifi, fetch } = await open(mixed());
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES), { write: "device-config", dryRun: true });
		const request = (n) => result.requests.find((entry) => entry.mac === mac(n));
		expect(request(1)).toMatchObject({ dryRun: true, write: "device-config", lane: "legacy", ip: T(41) });
		expect(request(1).request).toMatchObject({ method: "PUT", body: { config_network: { type: "static", ip: T(41) } } });
		expect(request(1).request.url).toMatch(/\/rest\/device\//);
		expect(request(2)).toMatchObject({ write: "device-config", ip: T(42) });
		expect(request(3)).toMatchObject({
			dryRun: true,
			write: "device-config",
			reason: "gateway-unverified",
			error: { code: "DEVICE_GATEWAY_UNVERIFIED" }
		});
		expect(request(4)).toMatchObject({ reason: "no-config-network" });
		expect(request(5)).toMatchObject({ reason: "not-a-device" });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("M-2: a device that is not on a complete static block is refused with a reason, and does not halt the run (no continueOnError)", async () => {
		const parts = mixed();
		parts.devices[0] = device(1, "R01 switch", { type: "usw", model: "US8", config: { type: "dhcp" } });
		const { unifi, fetch } = await open(parts);
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES), { write: "device-config", batchSize: 1 });
		expect(resultOf(result, 1)).toMatchObject({
			status: "failed",
			write: "device-config",
			reason: "not-static",
			error: { code: "DEVICE_CONFIG_UNSERVABLE" }
		});
		expect(resultOf(result, 2)).toMatchObject({ status: "applied", write: "device-config" });
		expect(result.notAttempted).toBe(0);
		expect(devicePut(fetch)).toHaveLength(1);
		expect(usersPut(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test.each([["netmask"], ["gateway"], ["dns1"]])(
		"M-2: a static block with no %s is config-incomplete: refused with a reason, nothing sent for it",
		async (missing) => {
			const parts = mixed();
			parts.devices[0] = device(1, "R01 switch", { type: "usw", model: "US8", config: { ...NETWORK, ip: T(201), [missing]: undefined } });
			const { unifi, fetch } = await open(parts);
			const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES), { write: "device-config", batchSize: 1 });
			expect(resultOf(result, 1)).toMatchObject({
				status: "failed",
				reason: "config-incomplete",
				error: { code: "DEVICE_CONFIG_UNSERVABLE" }
			});
			expect(resultOf(result, 2).status).toBe("applied");
			expect(devicePut(fetch).map((call) => call.pathname)).toHaveLength(1);
			await unifi.slothlet.shutdown();
		}
	);

	test("M-2: the dry run carries the same refusal reasons", async () => {
		const parts = mixed();
		parts.devices[0] = device(1, "R01 switch", { type: "usw", model: "US8", config: { type: "dhcp" } });
		const { unifi, fetch } = await open(parts);
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES), { write: "device-config", dryRun: true });
		expect(result.requests.find((entry) => entry.mac === mac(1))).toMatchObject({
			dryRun: true,
			reason: "not-static",
			error: { code: "DEVICE_CONFIG_UNSERVABLE" }
		});
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("N-4: a real failure (the controller rejects the write) still halts the run; only a refusal does not", async () => {
		const reject = {
			method: "PUT",
			path: /\/rest\/device\/[^/]+$/,
			status: 400,
			body: { meta: { rc: "error", msg: "api.err.InvalidPayload" }, data: [] }
		};
		const { unifi, fetch } = await open({ ...mixed(), put: [reject, ...PUTS] });
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES), { write: "device-config", batchSize: 1 });
		expect(resultOf(result, 1)).toMatchObject({ status: "failed", error: { code: "API_ERROR" } });
		expect(resultOf(result, 1).reason).toBeUndefined();
		expect(resultOf(result, 2)).toMatchObject({ status: "not-attempted", reason: "halted" });
		expect(devicePut(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("N-3: batches counts only batches that sent a write: a plan where every entry is refused has none", async () => {
		const parts = mixed();
		parts.devices = parts.devices.map((row, index) => (index < 2 ? { ...row, config_network: { type: "dhcp" } } : row));
		const { unifi } = await open(parts);
		const none = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES), { write: "device-config" });
		expect(none).toMatchObject({ applied: 0, failed: 5, batches: 0 });
		const served = await open(mixed());
		const some = await served.unifi.devices.ip.apply(await served.unifi.devices.ip.plan(RULES), { write: "device-config" });
		expect(some).toMatchObject({ applied: 2, failed: 3, batches: 1 });
		await unifi.slothlet.shutdown();
		await served.unifi.slothlet.shutdown();
	});

	test("one stat/device read and one stat/sta read per apply (the live addresses the staleness checks compare)", async () => {
		const { unifi, fetch } = await open(mixed());
		const plan = await unifi.devices.ip.plan(RULES);
		const mark = fetch.calls.length;
		await unifi.devices.ip.apply(plan, { write: "device-config" });
		const after = fetch.calls.slice(mark);
		expect(after.filter((call) => call.method === "GET" && /\/stat\/device$/.test(call.pathname))).toHaveLength(1);
		expect(after.filter((call) => call.method === "GET" && /\/stat\/sta$/.test(call.pathname))).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("an unknown write option is VALIDATION_PLAN_OPTIONS and sends nothing", async () => {
		const { unifi, fetch } = await open(mixed());
		const plan = await unifi.devices.ip.plan(RULES);
		for (const write of ["reservation", "", null, 1]) {
			await expect(unifi.devices.ip.apply(plan, { write })).rejects.toMatchObject({ code: "VALIDATION_PLAN_OPTIONS" });
		}
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});

describe('devices.ip.apply: write: "device-config" staleness', () => {
	/** Two switches/APs planned from fresh rows; `change` edits the controller's rows (served by reference) before apply. */
	async function planned(change, { write = "device-config", ...apply } = {}) {
		const parts = {
			devices: [device(1, "R01 switch", { type: "usw", model: "US8" }), device(2, "R02 ap")],
			clients: [],
			records: [record(1), record(2)]
		};
		const { unifi, fetch } = await open(parts);
		const plan = await unifi.devices.ip.plan(RULES);
		change(parts);
		const result = await unifi.devices.ip.apply(plan, { write, ...apply });
		await unifi.slothlet.shutdown();
		return { result, fetch };
	}

	test("a device that moved since the plan (its live address changed) is stale/current-changed and gets nothing", async () => {
		const { result, fetch } = await planned((parts) => {
			parts.devices[0] = device(1, "R01 switch", { type: "usw", model: "US8", ip: T(77), config: { ...NETWORK, ip: T(77) } });
		});
		expect(resultOf(result, 1)).toMatchObject({ status: "stale", reason: "current-changed", write: "device-config" });
		expect(resultOf(result, 2).status).toBe("applied");
		expect(devicePut(fetch)).toHaveLength(1);
	});

	test("a device whose static config address changed since the plan is stale/current-changed", async () => {
		const { result } = await planned((parts) => {
			parts.devices[0] = device(1, "R01 switch", { type: "usw", model: "US8", config: { ...NETWORK, ip: T(77) } });
		});
		expect(resultOf(result, 1)).toMatchObject({ status: "stale", reason: "current-changed" });
	});

	test("the case that wrote a duplicate: the device moved AND another device now holds its target: stale, nothing sent for it", async () => {
		const { result, fetch } = await planned((parts) => {
			parts.devices[0] = device(1, "R01 switch", { type: "usw", model: "US8", ip: T(77), config: { ...NETWORK, ip: T(77) } });
			parts.devices.push(device(9, "other", { ip: T(41), config: { ...NETWORK, ip: T(41) } }));
		});
		expect(resultOf(result, 1)).toMatchObject({ status: "stale" });
		expect(devicePut(fetch).map((call) => bodyOf(call).config_network.ip)).toEqual([T(42)]);
	});

	test("a target another device holds live now is stale/target-live", async () => {
		const { result, fetch } = await planned((parts) => {
			parts.devices.push(device(9, "other", { ip: T(41), config: { ...NETWORK, ip: T(9) } }));
		});
		expect(resultOf(result, 1)).toMatchObject({ status: "stale", reason: "target-live", write: "device-config" });
		expect(resultOf(result, 2).status).toBe("applied");
		expect(devicePut(fetch)).toHaveLength(1);
	});

	test("a target another device holds in its static config (not yet live) is stale/target-live too", async () => {
		const { result } = await planned((parts) => {
			parts.devices.push(device(9, "other", { ip: T(209), config: { ...NETWORK, ip: T(41) } }));
		});
		expect(resultOf(result, 1)).toMatchObject({ status: "stale", reason: "target-live" });
	});

	test("a client live on the target (stat/sta) is stale/target-live", async () => {
		const { result } = await planned((parts) => {
			parts.clients.push({ ...camera(8, "R08 door"), ip: T(41) });
		});
		expect(resultOf(result, 1)).toMatchObject({ status: "stale", reason: "target-live" });
	});

	test("an ordered move still goes through: the holder that moves first is not counted against the target", async () => {
		const parts = {
			devices: [
				device(1, "R01 switch", { type: "usw", model: "US8" }),
				device(2, "R02 ap", { ip: T(41), config: { ...NETWORK, ip: T(41) } })
			],
			clients: [],
			records: [record(1), record(2)]
		};
		const { unifi, fetch } = await open(parts);
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan.entries.find((entry) => entry.mac === mac(1)).after).toEqual([mac(2)]);
		const result = await unifi.devices.ip.apply(plan, { write: "device-config" });
		expect(result).toMatchObject({ ok: true, applied: 2, stale: 0 });
		expect(devicePut(fetch).map((call) => bodyOf(call).config_network.ip)).toEqual([T(42), T(41)]);
		await unifi.slothlet.shutdown();
	});

	test("an ordered move whose holder was not applied does not go through (the holder failed, so the dependent is not attempted)", async () => {
		const parts = {
			devices: [device(1, "R01 switch", { type: "usw", model: "US8" }), device(2, "R02 ap", { ip: T(41), config: { type: "dhcp" } })],
			clients: [],
			records: [record(1), record(2)]
		};
		const { unifi, fetch } = await open(parts);
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES), { write: "device-config" });
		expect(resultOf(result, 2)).toMatchObject({ status: "failed", reason: "not-static" });
		expect(resultOf(result, 1)).toMatchObject({ status: "not-attempted", reason: "dependency-failed" });
		expect(devicePut(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("the default write is unchanged: its staleness checks are the reservation checks, and it reads no device rows", async () => {
		const { result } = await planned(
			(parts) => {
				parts.devices.push(device(9, "other", { ip: T(41), config: { ...NETWORK, ip: T(41) } }));
			},
			{ write: "client-reservation" }
		);
		expect(result).toMatchObject({ applied: 2, stale: 0 });
	});
});

describe('devices.ip.apply: write: "device-config" refusals that depend on the target, and a leftover reservation', () => {
	test("S-1: a target outside the block's own subnet is refused as target-off-subnet and does not halt the run (no continueOnError)", async () => {
		const parts = mixed();
		parts.devices[0] = device(1, "R01 switch", {
			type: "usw",
			model: "US8",
			ip: "203.0.113.50",
			config: { ...NETWORK, ip: "203.0.113.50", gateway: "203.0.113.1" }
		});
		const { unifi, fetch } = await open(parts);
		const plan = await unifi.devices.ip.plan(RULES);
		const result = await unifi.devices.ip.apply(plan, { write: "device-config", batchSize: 1 });
		expect(resultOf(result, 1)).toMatchObject({
			status: "failed",
			write: "device-config",
			reason: "target-off-subnet",
			error: { code: "VALIDATION_DEVICE_GATEWAY" }
		});
		expect(resultOf(result, 2)).toMatchObject({ status: "applied" });
		expect(result.notAttempted).toBe(0);
		expect(devicePut(fetch)).toHaveLength(1);
		const dry = await unifi.devices.ip.apply(plan, { write: "device-config", dryRun: true });
		expect(dry.requests.find((entry) => entry.mac === mac(1))).toMatchObject({ reason: "target-off-subnet" });
		await unifi.slothlet.shutdown();
	});

	test("S-1: a target equal to the block's gateway is refused as target-off-subnet too", async () => {
		const parts = mixed();
		parts.devices[0] = device(1, "R01 switch", { type: "usw", model: "US8", config: { ...NETWORK, ip: T(201), gateway: T(41) } });
		const { unifi, fetch } = await open(parts);
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES), { write: "device-config", batchSize: 1 });
		expect(resultOf(result, 1)).toMatchObject({ status: "failed", reason: "target-off-subnet" });
		expect(resultOf(result, 2).status).toBe("applied");
		expect(devicePut(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("S-2: a chain stays stale/target-reserved while the device moving out of the way still has a DHCP reservation on the address", async () => {
		const parts = {
			devices: [
				device(1, "R01 switch", { type: "usw", model: "US8" }),
				device(2, "R02 ap", { ip: T(41), config: { ...NETWORK, ip: T(41) } })
			],
			clients: [],
			records: [record(1), { ...record(2), use_fixedip: true, fixed_ip: T(41) }]
		};
		const { unifi, fetch } = await open(parts);
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan.entries.find((entry) => entry.mac === mac(1)).after).toEqual([mac(2)]);
		const result = await unifi.devices.ip.apply(plan, { write: "device-config" });
		expect(resultOf(result, 2)).toMatchObject({ status: "applied", write: "device-config" });
		expect(resultOf(result, 1)).toMatchObject({ status: "stale", reason: "target-reserved" });
		expect(devicePut(fetch).map((call) => bodyOf(call).config_network.ip)).toEqual([T(42)]);
		await unifi.slothlet.shutdown();
	});
});

describe("devices.ip.apply: dryRun must be a boolean", () => {
	test.each([["true"], [1], [0], [null], [{}]])(
		"S-1: dryRun %j is refused (VALIDATION_PLAN_OPTIONS) and nothing is sent",
		async (dryRun) => {
			const { unifi, fetch } = await open(mixed());
			const plan = await unifi.devices.ip.plan(RULES);
			for (const write of ["client-reservation", "device-config"]) {
				await expect(unifi.devices.ip.apply(plan, { write, dryRun })).rejects.toMatchObject({ code: "VALIDATION_PLAN_OPTIONS" });
			}
			expect(writeCalls(fetch)).toHaveLength(0);
			await unifi.slothlet.shutdown();
		}
	);
});

describe("devices.ip.apply: via", () => {
	test("via: legacy (the explicit override) writes as the default does today, for both writes", async () => {
		const { unifi, fetch } = await open(mixed());
		const plan = await unifi.devices.ip.plan(RULES);
		const reserved = await unifi.devices.ip.apply(plan, { via: "legacy" });
		expect(reserved).toMatchObject({ applied: 5 });
		expect(resultOf(reserved, 1)).toMatchObject({ write: "client-reservation", lane: "legacy" });
		const configured = await unifi.devices.ip.apply(plan, { via: "legacy", write: "device-config" });
		expect(resultOf(configured, 1)).toMatchObject({ write: "device-config", lane: "legacy", status: "applied" });
		expect(usersPut(fetch)).toHaveLength(5);
		await unifi.slothlet.shutdown();
	});

	test("via: official is a CapabilityError (no official operation sets an address), for a write and for a dry run, and sends nothing", async () => {
		const { unifi, fetch } = await open(mixed());
		const plan = await unifi.devices.ip.plan(RULES);
		for (const write of ["client-reservation", "device-config"]) {
			await expect(unifi.devices.ip.apply(plan, { via: "official", write })).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
			await expect(unifi.devices.ip.apply(plan, { via: "official", write, dryRun: true })).rejects.toMatchObject({
				code: "CAPABILITY_UNAVAILABLE"
			});
		}
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("an unknown via is VALIDATION_PLAN_OPTIONS", async () => {
		const { unifi, fetch } = await open(mixed());
		const plan = await unifi.devices.ip.plan(RULES);
		await expect(unifi.devices.ip.apply(plan, { via: "both" })).rejects.toMatchObject({ code: "VALIDATION_PLAN_OPTIONS" });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("an official-only controller (the unsupported controller) refuses with the legacy path's CapabilityError, for both writes", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
		const rows = [
			{ id: "b1a2b3c4-d5e6-4f7a-8b9c-1a2b3c4d5e6f", macAddress: mac(0x82), ipAddress: T(220), name: "R05 lobby", model: "U7 Pro" }
		];
		const plan = await unifi.devices.ip.plan(RULES, { rows });
		await expect(unifi.devices.ip.apply(plan)).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		await expect(unifi.devices.ip.apply(plan, { write: "device-config" })).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		// the device-config write names itself (not the clients surface its staleness read would hit first)
		await expect(unifi.devices.ip.apply(plan, { write: "device-config" })).rejects.toMatchObject({ capability: "devices.ip" });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});
