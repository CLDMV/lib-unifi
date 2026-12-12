/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/device-identity-collision.test.vitest.mjs
 *	@Date: 2026-12-11T22:39:15-08:00 (1797057555)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T22:55:26-08:00 (1797058526)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { readDevice, readIdentities } from "../src/lib/devices/row.mjs";
import { mergeRows } from "../src/lib/devices/ip-plan.mjs";
import { buildTopology } from "../src/lib/topology/build.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

// CLDMV/lib-unifi#37, round 2 (M1): a MAC read from a later, unverified field (`client_mac`, `system_mac`, `mac_address`) can be
// another row's MAC. It must never make a row take that row's place, and the device IP plan and apply never read it at all.
// Hand-written rows only: documentation MACs (RFC 7042) and addresses (RFC 5737, 198.51.100.0/24 for targets).
const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const RULES = {
	sections: [{ id: "room", pattern: "\\bR(?<n>\\d{2})\\b", second: "n", ip: { third: 100, fourth: "second", fourthOffset: 40 } }],
	ip: { prefix: "198.51" }
};

/** A device that has no MAC of its own: only a `client_mac` that is the camera's. */
const apWithCameraMac = (extra = {}) => ({
	_id: "b1a2b3c4d5e6f7a8b9c0d101",
	name: "AP R01",
	type: "uap",
	model: "U7PG2",
	adopted: true,
	client_mac: mac(5),
	...extra
});
const otherAp = () => ({
	_id: "b1a2b3c4d5e6f7a8b9c0d102",
	mac: mac(2),
	ip: "192.0.2.2",
	name: "AP R02",
	type: "uap",
	model: "U7PG2",
	adopted: true
});
const camera = () => ({ _id: "c1a2b3c4d5e6f7a8b9c0d105", mac: mac(5), ip: "192.0.2.5", name: "Cam R05", model: "UVC G4 Doc" });
const record = (n) => ({ _id: `u1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`, mac: mac(n), name: `doc-client-${n}` });
const both = (rows) => [rows, [...rows].reverse()];

describe("readIdentities: a fallback MAC that another row has is dropped", () => {
	test("the colliding row keeps its place with no MAC, and the other row is untouched, in either order", () => {
		for (const rows of both([apWithCameraMac(), camera()])) {
			const read = readIdentities(rows);
			const ap = read.get(rows.find((row) => row.client_mac));
			const cam = read.get(rows.find((row) => row.mac));
			expect(ap).toMatchObject({ mac: null, macFrom: null, name: "AP R01" });
			expect(cam).toMatchObject({ mac: mac(5), macFrom: "fields", name: "Cam R05" });
		}
	});
	test("two rows that read the same fallback MAC both drop it, so neither takes the other's place", () => {
		const rows = [apWithCameraMac(), apWithCameraMac({ _id: "b1a2b3c4d5e6f7a8b9c0d103", name: "AP R03" })];
		for (const order of both(rows)) for (const fields of readIdentities(order).values()) expect(fields.mac).toBeNull();
	});
	test("a fallback MAC no other row has is kept, and says so", () => {
		const [fields] = readIdentities([apWithCameraMac()]).values();
		expect(fields).toMatchObject({ mac: mac(5), macFrom: "fallback" });
	});
	test("a row that has the MAC in today's fields is never changed, even when another row has it too", () => {
		const dup = [camera(), { ...camera(), _id: "c1a2b3c4d5e6f7a8b9c0d1ff" }];
		for (const fields of readIdentities(dup).values()) expect(fields).toMatchObject({ mac: mac(5), macFrom: "fields" });
	});
});

describe("mergeRows: a fallback MAC does not hide a client row", () => {
	test("the client row stays whichever way the device rows are ordered", () => {
		for (const devices of both([apWithCameraMac(), otherAp()])) {
			const merged = mergeRows(devices, [camera()]);
			expect(merged).toHaveLength(3);
			expect(merged).toContainEqual(camera());
		}
	});
	test("with the identity reader the same holds", () => {
		for (const devices of both([apWithCameraMac(), otherAp()])) {
			const read = readIdentities([...devices, camera()]);
			expect(mergeRows(devices, [camera()], (row) => read.get(row)?.mac ?? null).length).toBe(3);
		}
	});
});

describe("devices.ip.plan and apply: a fallback-only row stays no-mac, as on dev", () => {
	async function open(devices, clients) {
		const fetch = mockFetch([
			{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: devices } },
			{ path: /\/rest\/user$/, body: { meta: { rc: "ok" }, data: [record(5), record(2)] } },
			{ path: /\/stat\/sta$/, body: { meta: { rc: "ok" }, data: clients } },
			{ method: "PUT", path: /\/rest\/user\/[^/]+$/, body: { meta: { rc: "ok" }, data: [] } },
			...legacyRoutes({ devices: false, userRecords: false, sta: false })
		]);
		return { unifi: await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS }), fetch };
	}

	test.each([false, true])(
		"the camera is planned and written to its own record; the AP is skipped no-mac (reversed %s)",
		async (reversed) => {
			const devices = reversed ? [otherAp(), apWithCameraMac()] : [apWithCameraMac(), otherAp()];
			const { unifi, fetch } = await open(devices, [camera()]);
			const plan = await unifi.devices.ip.plan(RULES);
			const ap = plan.entries.find((entry) => entry.name === "AP R01");
			expect(ap).toMatchObject({ mac: null, action: "skip", reason: "no-mac" });
			expect(plan.entries.find((entry) => entry.name === "Cam R05")).toMatchObject({ mac: mac(5), action: "set", target: "198.51.100.45" });
			expect(plan.entries.some((entry) => entry.reason === "duplicate-mac")).toBe(false);
			await unifi.devices.ip.apply(plan);
			const puts = fetch.calls.filter((call) => call.method === "PUT");
			expect(puts.map((call) => call.pathname.split("/").pop()).sort()).toEqual([record(2)._id, record(5)._id].sort());
			for (const call of puts) expect(JSON.parse(call.body).fixed_ip).toMatch(/^198\.51\.100\./);
			await unifi.slothlet.shutdown();
		}
	);

	test("system_mac and mac_address on a row with no MAC do not give it one either", async () => {
		const { unifi } = await open([{ ...apWithCameraMac(), client_mac: undefined, system_mac: mac(9), mac_address: mac(8) }], []);
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan.entries[0]).toMatchObject({ mac: null, action: "skip", reason: "no-mac" });
		await unifi.slothlet.shutdown();
	});

	test("host is not a device's address in the plan: the rows read as on dev", async () => {
		const { unifi } = await open(
			[
				{ ...otherAp(), ip: undefined, host: "192.0.2.1" },
				{ ...otherAp(), _id: "b1a2b3c4d5e6f7a8b9c0d109", mac: mac(9), ip: undefined, name: "AP R09", host: "198.51.100.41" }
			],
			[]
		);
		const plan = await unifi.devices.ip.plan(RULES);
		for (const entry of plan.entries) expect(entry.ip).toBeNull();
		expect(plan.conflicts).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("devices.classify still reports the MAC a fallback gave (it only reads one row)", async () => {
		const { unifi } = await open([], []);
		expect(await unifi.devices.classify(apWithCameraMac())).toMatchObject({ mac: mac(5), kind: "ap" });
		await unifi.slothlet.shutdown();
	});
});

describe("topology.build: a fallback MAC never drops or hides a row", () => {
	const sources = { devices: "legacy", clients: "legacy", networks: "legacy" };
	const GW = { _id: "gw", mac: mac(16), ip: "192.0.2.16", name: "GW", type: "udm", model: "UDMPRO", state: 1 };
	const SW = {
		_id: "sw",
		mac: mac(17),
		ip: "192.0.2.17",
		name: "SW",
		type: "usw",
		model: "US8P150",
		state: 1,
		uplink: { type: "wire", uplink_mac: mac(16), uplink_remote_port: 1, port_idx: 8 }
	};
	const noMac = (extra = {}) => ({
		_id: "aa",
		name: "No MAC",
		type: "uap",
		model: "U7PG2",
		state: 1,
		uplink: { type: "wire", uplink_mac: mac(16), uplink_remote_port: 2, port_idx: 0 },
		...extra
	});
	const run = (devices, clients) => buildTopology({ devices, clients, networks: [], sources });
	const names = (tree) =>
		[...tree.roots, ...tree.orphans]
			.flatMap(function walk(node) {
				return [node.name, ...node.children.flatMap(walk)];
			})
			.sort();

	test("a device whose only MAC is a switch's keeps its own node, and the switch keeps its uplink and place, in either order", () => {
		for (const devices of both([GW, SW, noMac({ client_mac: mac(17) })])) {
			const tree = run(devices, []);
			expect(names(tree)).toEqual(["GW", "No MAC", "SW"]);
			expect(tree.summary.skippedRows).toBe(0);
			const sw = tree.roots[0].children.find((node) => node.name === "SW");
			expect(sw.uplink).toMatchObject({ mac: mac(16), port: 1, source: "uplink" });
			expect(tree.roots[0].children.find((node) => node.name === "No MAC")).toMatchObject({ mac: null });
		}
	});
	test("a device whose only MAC is a camera's leaves the camera a node, in either order", () => {
		const cam = { ...camera(), is_wired: true, sw_mac: mac(17), sw_port: 3 };
		for (const devices of both([GW, SW, noMac({ client_mac: mac(5) })])) {
			const tree = run(devices, [cam]);
			expect(names(tree)).toEqual(["Cam R05", "GW", "No MAC", "SW"]);
			expect(tree.summary.skippedRows).toBe(0);
		}
	});
	test("a device whose only MAC is an ordinary client's leaves that client attached", () => {
		const client = { _id: "cc", mac: mac(40), ip: "192.0.2.140", name: "Doc Phone", is_wired: true, sw_mac: mac(17), sw_port: 3 };
		const tree = run([GW, SW, noMac({ client_mac: mac(40) })], [client]);
		expect(tree.roots[0].children.find((node) => node.name === "SW").clients.map((entry) => entry.name)).toEqual(["Doc Phone"]);
		expect(tree.summary.clients).toBe(1);
	});
	test("a fallback MAC no other row has still names the node", () => {
		const tree = run([GW, SW, noMac({ client_mac: mac(44) })], []);
		expect(tree.roots[0].children.find((node) => node.name === "No MAC").mac).toBe(mac(44));
	});
	test("readDevice alone never reads the fallbacks", () => {
		expect(readDevice(apWithCameraMac()).mac).toBeNull();
	});
});

describe("devices.ip.plan and apply: no fallback is read on a write path (the Protect product_line step included)", () => {
	// A camera-only section first, then a general one. On dev a client whose model only a Protect `product_line` could place is `unknown`,
	// so the general section answers (.45); with the product-line step it would be a camera and the camera section would answer (.105).
	const CAM_RULES = {
		sections: [
			{
				id: "cam",
				pattern: "\\bR(?<n>\\d{2})\\b",
				second: "n",
				appliesTo: ["camera"],
				ip: { third: 100, fourth: "second", fourthOffset: 100 }
			},
			{ id: "room", pattern: "\\bR(?<n>\\d{2})\\b", second: "n", ip: { third: 100, fourth: "second", fourthOffset: 40 } }
		],
		ip: { prefix: "198.51" }
	};
	const protectCamera = () => ({
		_id: "c1a2b3c4d5e6f7a8b9c0d105",
		mac: mac(5),
		ip: "192.0.2.5",
		name: "Cam R05",
		model: "Doc Cam G4",
		unifi_device_info_from_ucore: { product_line: "unifi-protect" }
	});
	async function open() {
		const fetch = mockFetch([
			{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: [] } },
			{ path: /\/rest\/user$/, body: { meta: { rc: "ok" }, data: [record(5)] } },
			{ path: /\/stat\/sta$/, body: { meta: { rc: "ok" }, data: [protectCamera()] } },
			{ method: "PUT", path: /\/rest\/user\/[^/]+$/, body: { meta: { rc: "ok" }, data: [] } },
			...legacyRoutes({ devices: false, userRecords: false, sta: false })
		]);
		return { unifi: await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS }), fetch };
	}
	const puts = (fetch) => fetch.calls.filter((call) => call.method === "PUT");

	test("the row is planned and written as the dev kind (unknown) places it: .45, not the camera section's .105", async () => {
		const { unifi, fetch } = await open();
		const plan = await unifi.devices.ip.plan(CAM_RULES);
		expect(plan.entries[0]).toMatchObject({ name: "Cam R05", kind: "unknown", target: "198.51.100.45", action: "set" });
		await unifi.devices.ip.apply(plan);
		expect(puts(fetch)).toHaveLength(1);
		expect(JSON.parse(puts(fetch)[0].body).fixed_ip).toBe("198.51.100.45");
		await unifi.slothlet.shutdown();
	});

	test('with kinds: ["camera"] the row is skipped kind-excluded and apply writes nothing', async () => {
		const { unifi, fetch } = await open();
		const plan = await unifi.devices.ip.plan(CAM_RULES, { kinds: ["camera"] });
		expect(plan.entries[0]).toMatchObject({ kind: "unknown", action: "skip", reason: "kind-excluded" });
		await unifi.devices.ip.apply(plan);
		expect(puts(fetch)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("devices.classify and topology.build do read the product line", async () => {
		const { unifi } = await open();
		expect(await unifi.devices.classify(protectCamera())).toMatchObject({ kind: "camera", source: "product-line" });
		await unifi.slothlet.shutdown();
	});

	test("rows that carry the later fields plan as they did: the plan's mac and ip are today's fields", async () => {
		const withLater = (n, name, extra) => ({
			_id: `b1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
			mac: mac(n),
			name,
			type: "uap",
			model: "U7PG2",
			adopted: true,
			...extra
		});
		const fetch = mockFetch([
			{
				path: /\/stat\/device$/,
				body: {
					meta: { rc: "ok" },
					data: [
						withLater(1, "A R01", { host: "192.0.2.77", client_mac: mac(5), system_mac: mac(6), mac_address: mac(7), serial: "DOC-1" }),
						withLater(2, "B R02", { host: "198.51.100.41" }),
						withLater(3, "C R03", { ip: "192.0.2.3" })
					]
				}
			},
			{ path: /\/rest\/user$/, body: { meta: { rc: "ok" }, data: [] } },
			{ path: /\/stat\/sta$/, body: { meta: { rc: "ok" }, data: [] } },
			...legacyRoutes({ devices: false, userRecords: false, sta: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan.entries.map((entry) => [entry.name, entry.mac, entry.ip])).toEqual([
			["A R01", mac(1), null],
			["B R02", mac(2), null],
			["C R03", mac(3), "192.0.2.3"]
		]);
		expect(plan.conflicts).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});

describe("devices.classify marks a borrowed MAC, and topology keeps one whose owner is not in the rows", () => {
	test("macFrom: fallback is present only when the MAC came from a later field", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		expect(await unifi.devices.classify(apWithCameraMac())).toMatchObject({ mac: mac(5), macFrom: "fallback" });
		const own = await unifi.devices.classify(otherAp());
		expect("macFrom" in own).toBe(false);
		expect("macFrom" in (await unifi.devices.classify({ name: "x", type: "uap" }))).toBe(false);
		await unifi.slothlet.shutdown();
	});
	test("a borrowed MAC whose real owner is not in the rows is kept (nothing says it is borrowed)", () => {
		const sources = { devices: "legacy", clients: "legacy", networks: "legacy" };
		const tree = buildTopology({ devices: [apWithCameraMac()], clients: [], networks: [], sources });
		expect([...tree.roots, ...tree.orphans].map((node) => node.mac)).toEqual([mac(5)]);
	});
});
