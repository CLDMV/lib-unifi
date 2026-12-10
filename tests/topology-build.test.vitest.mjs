/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/topology-build.test.vitest.mjs
 *	@Date: 2026-12-09T16:00:00-08:00 (1796860800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T17:22:12-08:00 (1796865732)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER, SITE_ID, OFFICIAL_ROOT } from "./helpers/routes.mjs";

// Hand-written rows only: documentation MACs (RFC 7042) and documentation addresses (RFC 5737).
const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const API_KEY = { apiKey: "doc-api-key" };
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const IOT_ID = "66666666777748888899000000000000";

/** A legacy stat/device row. */
const device = (n, name, type, model, extra = {}) => ({
	_id: `b1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	mac: mac(n),
	ip: `192.0.2.${n}`,
	name,
	type,
	model,
	adopted: true,
	state: 1,
	...extra
});
/** A current wired uplink: the parent's MAC and ITS port, and the device's own port. */
const wire = (parent, remote, own, extra = {}) => ({
	uplink: { type: "wire", uplink_mac: mac(parent), uplink_remote_port: remote, port_idx: own, ...extra }
});
const ports = (...entries) => ({
	port_table: entries.map(([idx, name, up, isUplink = false]) => ({ port_idx: idx, name, up, is_uplink: isUplink }))
});
/** A legacy stat/sta client row. */
const sta = (n, name, extra = {}) => ({
	_id: `c1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	mac: mac(n),
	ip: `192.0.2.${100 + n}`,
	hostname: name,
	name,
	...extra
});

/** The `_id` of the legacy device row `device(n, ...)` builds. */
const idOf = (n) => device(n, "", "", "")._id;

const GATEWAY = 0x10;
const SWITCH = 0x11;
const AP = 0x12;
const MESH = 0x13;

/** The full legacy site: a chain, a mesh AP, orphans, a loop, a stale uplink, and clients of every kind. */
function legacyDevices() {
	return [
		device(
			GATEWAY,
			"Gateway A",
			"udm",
			"UDMPRO",
			ports([1, "Port 1", true], [2, "Port 2", true], [3, "Port 3", true], [4, "Port 4", false])
		),
		device(SWITCH, "Switch A", "usw", "USW-Pro-24", {
			...wire(GATEWAY, 3, 24),
			...ports([7, "Port 7", true], [9, "Port 9", true], [24, "Port 24", true, true])
		}),
		device(AP, "AP A", "uap", "U7PG2", wire(SWITCH, 5, 1)),
		device(MESH, "AP Mesh", "uap", "U7PG2", { uplink: { type: "wireless", uplink_mac: mac(AP) } }),
		device(0x14, "Lost Switch", "usw", "USW-24", { uplink: { type: "wire", uplink_mac: mac(0xee), uplink_remote_port: 2 } }),
		device(0x15, "Floating AP", "uap", "U7PG2"),
		device(0x16, "Loop A", "uap", "U7PG2", wire(0x17, 1, 1)),
		device(0x17, "Loop B", "uap", "U7PG2", wire(0x16, 1, 1)),
		device(0x18, "Behind Loop", "uap", "U7PG2", wire(0x16, 2, 1)),
		// Current uplink beats the last known one.
		device(0x19, "Stale AP", "uap", "U7PG2", {
			...wire(SWITCH, 6, 1),
			last_uplink: { uplink_mac: mac(AP), uplink_remote_port: 1, port_idx: 1, type: "wire" }
		}),
		// Only the last known uplink is reported (an offline device): used, and marked.
		device(0x1a, "Offline AP", "uap", "U7PG2", {
			state: 0,
			last_uplink: { uplink_mac: mac(SWITCH), uplink_remote_port: 8, port_idx: 1, type: "wire" }
		})
	];
}

function legacyClients() {
	return [
		sta(0x01, "doc-printer", { is_wired: true, sw_mac: mac(SWITCH).toUpperCase(), sw_port: 7, network_id: IOT_ID, essid: "doc-old-ssid" }),
		sta(0x02, "doc-phone", { is_wired: false, ap_mac: mac(AP), essid: "doc-ssid", ip: "198.51.100.21" }),
		sta(0x03, "doc-tablet", { is_wired: false, ap_mac: mac(MESH), essid: "doc-ssid" }),
		sta(0x04, "doc-desktop", { is_wired: true, sw_mac: mac(GATEWAY), sw_port: 2, ip: "192.0.2.50" }),
		sta(0x05, "CAM01 door", {
			is_wired: true,
			sw_mac: mac(SWITCH),
			sw_port: 9,
			unifi_device_info_from_ucore: { product_model: "UVC-G3-Flex" }
		}),
		sta(0x06, "REC1 closet", { is_wired: true, sw_mac: mac(SWITCH), sw_port: 10, unifi_device_info_from_ucore: { product_model: "UNVR" } }),
		sta(0x07, "doc-lost", { is_wired: false, ap_mac: mac(0xef) }),
		sta(0x08, "doc-nowhere")
	];
}

/** A legacy controller serving these rows. */
async function open({ devices = legacyDevices(), clients = legacyClients(), staStatus = 200 } = {}) {
	const fetch = mockFetch([
		{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: devices } },
		{ path: /\/stat\/sta$/, status: staStatus, body: { meta: { rc: "ok" }, data: clients } },
		...legacyRoutes({ devices: false, sta: false })
	]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	return { unifi, fetch };
}

/** Finds a node anywhere under roots and orphans. */
function find(tree, n) {
	const walk = (nodes) => {
		for (const node of nodes) {
			if (node.mac === mac(n)) return node;
			const inner = walk(node.children);
			if (inner) return inner;
		}
		return null;
	};
	return walk([...tree.roots, ...tree.orphans]);
}
const macsOf = (nodes) => nodes.map((node) => node.mac);
const nonGets = (fetch) => fetch.calls.filter((call) => call.method !== "GET" && !/\/auth\/login$|\/api\/login$/.test(call.pathname));

describe("topology.build: legacy lane", () => {
	test("a gateway -> switch -> AP chain, each node with the uplink port on the PARENT and its own port", async () => {
		const { unifi } = await open();
		const tree = await unifi.topology.build();
		expect(tree.version).toBe(1);
		expect(tree.sources).toMatchObject({ devices: "legacy", clients: "legacy" });
		expect(macsOf(tree.roots)).toEqual([mac(GATEWAY)]);
		const gateway = tree.roots[0];
		expect(gateway).toMatchObject({ kind: "gateway", name: "Gateway A", model: "UDMPRO", ip: "192.0.2.16", uplink: null, online: true });
		const sw = find(tree, SWITCH);
		expect(sw).toMatchObject({
			kind: "switch",
			uplink: { id: idOf(GATEWAY), mac: mac(GATEWAY), port: 3, localPort: 24, type: "wired", source: "uplink" }
		});
		expect(macsOf(gateway.children)).toContain(mac(SWITCH));
		const ap = find(tree, AP);
		expect(ap.uplink).toEqual({ id: idOf(SWITCH), mac: mac(SWITCH), port: 5, localPort: 1, type: "wired", source: "uplink" });
		expect(macsOf(sw.children)).toContain(mac(AP));
		// The parent's port table records which port leads where.
		expect(sw.ports.find((port) => port.idx === 24)).toMatchObject({ isUplink: true, up: true });
		expect(sw.ports.find((port) => port.idx === 5)).toMatchObject({ devices: [mac(AP)], clients: [] });
		await unifi.slothlet.shutdown();
	});

	test("the CURRENT uplink beats last_uplink; last_uplink alone is used and marked", async () => {
		const { unifi } = await open();
		const tree = await unifi.topology.build();
		expect(find(tree, 0x19).uplink).toMatchObject({ mac: mac(SWITCH), port: 6, source: "uplink" });
		expect(find(tree, 0x1a).uplink).toMatchObject({ mac: mac(SWITCH), port: 8, type: "wired", source: "last_uplink" });
		expect(find(tree, 0x1a).online).toBe(false);
		await unifi.slothlet.shutdown();
	});

	test("a wireless uplink between two APs is mesh", async () => {
		const { unifi } = await open();
		const tree = await unifi.topology.build();
		const mesh = find(tree, MESH);
		expect(mesh.uplink).toMatchObject({ mac: mac(AP), port: null, type: "mesh", source: "uplink" });
		expect(macsOf(find(tree, AP).children)).toContain(mac(MESH));
		await unifi.slothlet.shutdown();
	});

	test("wired clients sit on their switch port, wireless clients on their AP with the SSID", async () => {
		const { unifi } = await open();
		const tree = await unifi.topology.build();
		const sw = find(tree, SWITCH);
		// The upper-case sw_mac still resolves.
		expect(sw.clients).toEqual([expect.objectContaining({ mac: mac(1), name: "doc-printer", type: "wired", port: 7, ssid: null })]);
		expect(sw.ports.find((port) => port.idx === 7).clients).toEqual([mac(1)]);
		const ap = find(tree, AP);
		expect(ap.clients).toEqual([
			expect.objectContaining({ mac: mac(2), type: "wireless", port: null, ssid: "doc-ssid", ip: "198.51.100.21" })
		]);
		expect(find(tree, MESH).clients).toEqual([expect.objectContaining({ mac: mac(3), type: "wireless" })]);
		expect(tree.roots[0].clients).toEqual([expect.objectContaining({ mac: mac(4), type: "wired", port: 2 })]);
		expect(tree.roots[0].ports.find((port) => port.idx === 2).clients).toEqual([mac(4)]);
		await unifi.slothlet.shutdown();
	});

	test("a device with an unknown uplink and one with none are orphans, never dropped or guessed", async () => {
		const { unifi } = await open();
		const tree = await unifi.topology.build();
		const lost = tree.orphans.find((node) => node.mac === mac(0x14));
		expect(lost).toMatchObject({ orphan: "uplink-unknown", uplink: { mac: mac(0xee), port: 2, type: "wired" } });
		const floating = tree.orphans.find((node) => node.mac === mac(0x15));
		expect(floating).toMatchObject({ orphan: "no-uplink", uplink: null });
		expect(macsOf(tree.roots)).toEqual([mac(GATEWAY)]);
		await unifi.slothlet.shutdown();
	});

	test("a loop is reported once, cut, and the tree stays finite", async () => {
		const { unifi } = await open();
		const tree = await unifi.topology.build();
		expect(tree.loops).toEqual([{ macs: [mac(0x16), mac(0x17)] }]);
		const loopA = tree.orphans.find((node) => node.mac === mac(0x16));
		const loopB = tree.orphans.find((node) => node.mac === mac(0x17));
		expect(loopA).toMatchObject({ orphan: "loop" });
		expect(loopB).toMatchObject({ orphan: "loop" });
		// What hangs off a loop member stays below it.
		expect(macsOf(loopA.children)).toEqual([mac(0x18)]);
		expect(() => JSON.stringify(tree)).not.toThrow();
		await unifi.slothlet.shutdown();
	});

	test("a device that uplinks to itself is a one-member loop", async () => {
		const { unifi } = await open({
			devices: [device(GATEWAY, "Gateway A", "udm", "UDMPRO"), device(0x20, "Self AP", "uap", "U7PG2", wire(0x20, 1, 1))],
			clients: []
		});
		const tree = await unifi.topology.build();
		expect(tree.loops).toEqual([{ macs: [mac(0x20)] }]);
		expect(tree.orphans).toEqual([expect.objectContaining({ mac: mac(0x20), orphan: "loop" })]);
		await unifi.slothlet.shutdown();
	});

	test("cameras and recorders (client rows with a Protect model) are leaf nodes on their port; other clients stay clients", async () => {
		const { unifi } = await open();
		const tree = await unifi.topology.build();
		const sw = find(tree, SWITCH);
		const camera = find(tree, 0x05);
		const nvr = find(tree, 0x06);
		expect(camera).toMatchObject({
			kind: "camera",
			name: "CAM01 door",
			children: [],
			clients: [],
			uplink: { mac: mac(SWITCH), port: 9, type: "wired", source: "sw_mac" }
		});
		expect(nvr).toMatchObject({ kind: "nvr", uplink: { mac: mac(SWITCH), port: 10 } });
		expect(macsOf(sw.children)).toEqual(expect.arrayContaining([mac(5), mac(6)]));
		expect(sw.clients.map((client) => client.mac)).toEqual([mac(1)]);
		expect(sw.ports.find((port) => port.idx === 9).devices).toEqual([mac(5)]);
		await unifi.slothlet.shutdown();
	});

	test("a client with no attachment, or one naming a parent that is not in the site, is reported not dropped", async () => {
		const { unifi } = await open();
		const tree = await unifi.topology.build();
		expect(tree.unattachedClients).toEqual([
			expect.objectContaining({ mac: mac(7), type: "wireless", reason: "unknown-parent", parent: mac(0xef) }),
			expect.objectContaining({ mac: mac(8), reason: "no-attachment", parent: null })
		]);
		expect(tree.summary).toMatchObject({ roots: 1, loops: 1, unattachedClients: 2 });
		await unifi.slothlet.shutdown();
	});

	test("networks: the client's own network_id first, then the most specific subnet", async () => {
		const { unifi } = await open();
		const tree = await unifi.topology.build();
		expect(tree.networks.map((network) => network.name)).toEqual(["Default", "IoT"]);
		const printer = find(tree, SWITCH).clients[0];
		expect(printer.network).toEqual({ id: IOT_ID, name: "IoT", vlan: 20 });
		expect(tree.roots[0].clients[0].network).toMatchObject({ name: "Default" });
		// A device is placed by its address.
		expect(tree.roots[0].network).toMatchObject({ name: "Default" });
		await unifi.slothlet.shutdown();
	});

	test("overlapping subnets: the longest prefix wins, and a bad prefix matches nothing", async () => {
		const { unifi } = await open({ devices: [device(GATEWAY, "Gateway A", "udm", "UDMPRO")], clients: [] });
		const tree = await unifi.topology.build({
			rows: {
				devices: [device(GATEWAY, "Gateway A", "udm", "UDMPRO", { ip: "192.0.2.77" })],
				clients: [],
				networks: [
					{ id: "n-wide", name: "A wide", vlan: null, cidr: "192.0.0.0/16" },
					{ id: "n-narrow", name: "Narrow", vlan: 5, cidr: "192.0.2.1/24" },
					{ id: "n-bad", name: "Bad", vlan: null, cidr: "192.0.2.1/33" },
					{ id: "n-zero", name: "Zero", vlan: null, cidr: "0.0.0.0/0" }
				]
			}
		});
		expect(tree.roots[0].network).toEqual({ id: "n-narrow", name: "Narrow", vlan: 5 });
		await unifi.slothlet.shutdown();
	});

	test("several gateways are all roots, in a fixed order", async () => {
		const { unifi } = await open({
			devices: [
				device(0x30, "Gateway B", "ugw", "UGW3"),
				device(GATEWAY, "Gateway A", "udm", "UDMPRO"),
				device(0x31, "AP B", "uap", "U7PG2", wire(0x30, 1, 1))
			],
			clients: []
		});
		const tree = await unifi.topology.build();
		expect(tree.roots.map((root) => root.name)).toEqual(["Gateway A", "Gateway B"]);
		expect(macsOf(tree.roots[1].children)).toEqual([mac(0x31)]);
		await unifi.slothlet.shutdown();
	});

	test("a gateway is a root whatever its own uplink says (that is the WAN side), so it cannot form a loop with its switch", async () => {
		const { unifi } = await open({
			devices: [
				device(GATEWAY, "Gateway A", "udm", "UDMPRO", wire(SWITCH, 1, 1)),
				device(SWITCH, "Switch A", "usw", "USW-Pro-24", wire(GATEWAY, 3, 24))
			],
			clients: []
		});
		const tree = await unifi.topology.build();
		expect(tree.loops).toEqual([]);
		expect(tree.orphans).toEqual([]);
		expect(tree.roots[0]).toMatchObject({ mac: mac(GATEWAY), uplink: null });
		expect(macsOf(tree.roots[0].children)).toEqual([mac(SWITCH)]);
		await unifi.slothlet.shutdown();
	});

	test("an ethernet uplink with no type is unknown, never guessed wired", async () => {
		const { unifi } = await open({
			devices: [device(GATEWAY, "Gateway A", "udm", "UDMPRO"), device(0x32, "Bare AP", "uap", "U7PG2", { uplink_mac: mac(GATEWAY) })],
			clients: []
		});
		const tree = await unifi.topology.build();
		expect(find(tree, 0x32).uplink).toEqual({
			id: idOf(GATEWAY),
			mac: mac(GATEWAY),
			port: null,
			localPort: null,
			type: "unknown",
			source: "uplink_mac"
		});
		await unifi.slothlet.shutdown();
	});

	test("the legacy parent fallbacks that no public typing documents are marked in `source`", async () => {
		const { unifi } = await open({
			devices: [
				device(GATEWAY, "Gateway A", "udm", "UDMPRO"),
				device(0x33, "Bridge", "uap", "U7PG2", { uplink: { type: "wireless", ptp_ap_mac: mac(GATEWAY) } }),
				device(0x34, "Legacy Link", "uap", "U7PG2", { switch_mac: mac(GATEWAY) })
			],
			clients: []
		});
		const tree = await unifi.topology.build();
		expect(find(tree, 0x33).uplink).toMatchObject({ mac: mac(GATEWAY), type: "wireless", source: "uplink.ptp_ap_mac" });
		expect(find(tree, 0x34).uplink).toMatchObject({ mac: mac(GATEWAY), type: "unknown", source: "switch_mac" });
		await unifi.slothlet.shutdown();
	});
});

describe("topology.build: properties", () => {
	test("read-only: nothing but GETs (and the login) is sent", async () => {
		const { unifi, fetch } = await open();
		await unifi.topology.build();
		expect(nonGets(fetch)).toHaveLength(0);
		expect(fetch.calls.some((call) => /stat\/device$/.test(call.pathname))).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("deterministic: the same site in any row order gives the same tree", async () => {
		const first = await open();
		const second = await open({ devices: legacyDevices().reverse(), clients: legacyClients().reverse() });
		const a = await first.unifi.topology.build();
		const b = await second.unifi.topology.build();
		expect(b).toEqual(a);
		expect(JSON.stringify(b)).toBe(JSON.stringify(a));
		await first.unifi.slothlet.shutdown();
		await second.unifi.slothlet.shutdown();
	});

	test("plain data: a JSON round trip changes nothing", async () => {
		const { unifi } = await open();
		const tree = await unifi.topology.build();
		expect(JSON.parse(JSON.stringify(tree))).toEqual(tree);
		await unifi.slothlet.shutdown();
	});

	test("children are ordered by kind, then name, then MAC", async () => {
		const { unifi } = await open();
		const tree = await unifi.topology.build();
		const kinds = find(tree, SWITCH).children.map((node) => node.kind);
		const rank = ["gateway", "switch", "ap", "nvr", "camera", "other", "unknown"];
		expect(kinds.map((kind) => rank.indexOf(kind))).toEqual([...kinds.map((kind) => rank.indexOf(kind))].sort((x, y) => x - y));
		await unifi.slothlet.shutdown();
	});
});

describe("topology.build: injected rows", () => {
	test("rows build the tree with no read of the rows that were handed in", async () => {
		const { unifi, fetch } = await open();
		await unifi.capabilities();
		const before = fetch.calls.length;
		const tree = await unifi.topology.build({
			rows: { devices: legacyDevices(), clients: legacyClients(), networks: [{ id: "n1", name: "Doc", vlan: null, cidr: "192.0.2.1/24" }] }
		});
		expect(tree.sources).toEqual({ devices: "injected", clients: "injected", networks: "injected" });
		expect(fetch.calls.length).toBe(before);
		expect(find(tree, AP).uplink).toMatchObject({ mac: mac(SWITCH), port: 5 });
		expect(tree.networks).toEqual([{ id: "n1", name: "Doc", vlan: null, cidr: "192.0.2.1/24" }]);
		await unifi.slothlet.shutdown();
	});

	test("a member left out is still read from the controller", async () => {
		const { unifi, fetch } = await open();
		// The first capability read probes the controller; do it before counting.
		await unifi.capabilities();
		const count = (pattern) => fetch.calls.filter((call) => pattern.test(call.pathname)).length;
		const devicesBefore = count(/stat\/device$/);
		const clientsBefore = count(/stat\/sta$/);
		const tree = await unifi.topology.build({ rows: { devices: [device(GATEWAY, "Gateway A", "udm", "UDMPRO")] } });
		expect(tree.sources).toMatchObject({ devices: "injected", clients: "legacy" });
		expect(count(/stat\/sta$/)).toBe(clientsBefore + 1);
		expect(count(/stat\/device$/)).toBe(devicesBefore);
		await unifi.slothlet.shutdown();
	});

	test("the options are checked", async () => {
		const { unifi } = await open();
		await expect(unifi.topology.build(7)).rejects.toMatchObject({ code: "VALIDATION_TOPOLOGY_OPTIONS" });
		await expect(unifi.topology.build({ nope: 1 })).rejects.toMatchObject({ code: "VALIDATION_TOPOLOGY_OPTIONS" });
		await expect(unifi.topology.build({ lane: "satellite" })).rejects.toMatchObject({ code: "VALIDATION_TOPOLOGY_OPTIONS" });
		await expect(unifi.topology.build({ rows: [] })).rejects.toMatchObject({ code: "VALIDATION_TOPOLOGY_OPTIONS" });
		await expect(unifi.topology.build({ rows: { devices: "x" } })).rejects.toMatchObject({ code: "VALIDATION_TOPOLOGY_OPTIONS" });
		await expect(unifi.topology.build({ rows: { devices: [1] } })).rejects.toMatchObject({ code: "VALIDATION_TOPOLOGY_OPTIONS" });
		await expect(unifi.topology.build({ rows: { sideways: [] } })).rejects.toMatchObject({ code: "VALIDATION_TOPOLOGY_OPTIONS" });
		await unifi.slothlet.shutdown();
	});

	test("a client list the controller does not serve is an empty list, marked unavailable", async () => {
		const { unifi } = await open({ staStatus: 404 });
		const tree = await unifi.topology.build();
		expect(tree.sources.clients).toBe("unavailable");
		expect(tree.unavailable).toContain("clients");
		expect(tree.roots).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});
});

// The official lane: ids, not MACs, name the parent; the overview rows carry no uplink, so each device's detail is read.
const OFF_GW = "d3c4d5e6-f7a8-4b9c-0d1e-3c4d5e6f7a8b";
const OFF_SW = "c2b3c4d5-e6f7-4a8b-9c0d-2b3c4d5e6f7a";
const OFF_AP = "b1a2b3c4-d5e6-4f7a-8b9c-1a2b3c4d5e6f";
const page = (data) => ({ offset: 0, limit: 200, count: data.length, totalCount: data.length, data });
const offRow = (id, n, name, model, features, extra = {}) => ({
	id,
	macAddress: mac(n),
	ipAddress: `192.0.2.${n}`,
	model,
	name,
	state: "ONLINE",
	features,
	...extra
});

function officialSite({ clients, apUplink = OFF_SW } = {}) {
	const site = `${OFFICIAL_ROOT}/sites/${SITE_ID}`;
	const rows = [
		offRow(OFF_GW, 0x40, "Gateway O", "UCG-Max", { gateway: null }),
		offRow(OFF_SW, 0x41, "Switch O", "USW-Pro-Max-24-PoE", { switching: null }),
		offRow(OFF_AP, 0x42, "AP O", "U7-Pro", { accessPoint: null })
	];
	const detail = (row, uplink, ports = []) => ({
		...row,
		interfaces: { ports, radios: [] },
		...(uplink ? { uplink: { deviceId: uplink } } : {})
	});
	return mockFetch([
		{ method: "GET", path: `${site}/devices`, body: page(rows) },
		{ method: "GET", path: `${site}/devices/${OFF_GW}`, body: detail(rows[0], null) },
		{
			method: "GET",
			path: `${site}/devices/${OFF_SW}`,
			body: detail(rows[1], OFF_GW, [
				{ idx: 1, connector: "RJ45", state: "LINK_UP" },
				{ idx: 2, connector: "RJ45", state: "LINK_DOWN" }
			])
		},
		{ method: "GET", path: `${site}/devices/${OFF_AP}`, body: detail(rows[2], apUplink) },
		{ method: "GET", path: `${site}/clients`, body: page(clients ?? []) },
		...officialRoutes({ devices: false, clients: false })
	]);
}

describe("topology.build: official lane", () => {
	test("parents come from the device detail's uplink.deviceId; the lane cannot name ports or link types", async () => {
		const fetch = officialSite({
			clients: [
				{
					id: "e1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b01",
					macAddress: mac(1),
					ipAddress: "192.0.2.101",
					name: "doc-wired",
					type: "WIRED",
					uplinkDeviceId: OFF_SW
				},
				{
					id: "e1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b02",
					macAddress: mac(2),
					ipAddress: "192.0.2.102",
					name: "doc-wifi",
					type: "WIRELESS",
					uplinkDeviceId: OFF_AP
				},
				{ id: "e1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b03", macAddress: mac(3), ipAddress: "192.0.2.103", name: "doc-nowhere", isWired: true }
			]
		});
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		const tree = await unifi.topology.build();
		expect(tree.sources).toMatchObject({ devices: "official", clients: "official" });
		expect(macsOf(tree.roots)).toEqual([mac(0x40)]);
		const sw = find(tree, 0x41);
		expect(sw).toMatchObject({
			id: OFF_SW,
			kind: "switch",
			uplink: { id: OFF_GW, mac: mac(0x40), port: null, localPort: null, type: "unknown", source: "uplink.deviceId" }
		});
		// The ports come from the detail's interfaces; no client or child is placed on one (the lane does not say which).
		expect(sw.ports).toEqual([
			{ idx: 1, name: null, up: true, isUplink: false, devices: [], clients: [] },
			{ idx: 2, name: null, up: false, isUplink: false, devices: [], clients: [] }
		]);
		expect(find(tree, 0x42).uplink).toMatchObject({ mac: mac(0x41), source: "uplink.deviceId" });
		expect(sw.clients).toEqual([expect.objectContaining({ mac: mac(1), type: "wired", port: null })]);
		expect(find(tree, 0x42).clients).toEqual([expect.objectContaining({ mac: mac(2), type: "wireless" })]);
		expect(tree.unattachedClients).toEqual([expect.objectContaining({ mac: mac(3), type: "wired", reason: "no-attachment" })]);
		expect(tree.unavailable).toEqual(expect.arrayContaining(["clientPorts", "uplinkPorts", "cameras"]));
		expect(nonGets(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("an uplink id the site does not have is an orphan that keeps the id", async () => {
		const missing = "e9f8a7b6-c5d4-4e3f-8a2b-1c0d9e8f7a6b";
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: officialSite({ apUplink: missing }), credentials: API_KEY });
		const tree = await unifi.topology.build();
		expect(tree.orphans).toEqual([
			expect.objectContaining({
				mac: mac(0x42),
				orphan: "uplink-unknown",
				uplink: expect.objectContaining({ id: missing, mac: null, source: "uplink.deviceId" })
			})
		]);
		expect(find(tree, 0x41).children).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a client row cannot be a camera on this lane (the clients page carries no model)", async () => {
		const fetch = officialSite({
			clients: [
				{
					id: "e1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b09",
					macAddress: mac(9),
					ipAddress: "192.0.2.109",
					name: "CAM09",
					type: "WIRED",
					uplinkDeviceId: OFF_SW
				}
			]
		});
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		const tree = await unifi.topology.build();
		expect(find(tree, 9)).toBeNull();
		expect(find(tree, 0x41).clients.map((client) => client.mac)).toEqual([mac(9)]);
		await unifi.slothlet.shutdown();
	});

	test("with both lanes available the legacy rows are read; `lane: official` forces the other", async () => {
		const fetch = mockFetch([
			{
				method: "GET",
				path: `${OFFICIAL_ROOT}/sites/${SITE_ID}/devices`,
				body: page([offRow(OFF_GW, 0x40, "Gateway O", "UCG-Max", { gateway: null })])
			},
			{
				method: "GET",
				path: new RegExp(`${OFFICIAL_ROOT}/sites/${SITE_ID}/devices/[^/]+$`),
				body: { ...offRow(OFF_GW, 0x40, "Gateway O", "UCG-Max", { gateway: null }), interfaces: { ports: [] } }
			},
			{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: legacyDevices() } },
			{ path: /\/stat\/sta$/, body: { meta: { rc: "ok" }, data: [] } },
			...officialRoutes({ devices: false }),
			...legacyRoutes({ devices: false, sta: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { ...API_KEY, ...LEGACY_CREDS } });
		const both = await unifi.topology.build();
		expect(both.sources.devices).toBe("legacy");
		expect(find(both, AP)).not.toBeNull();
		const official = await unifi.topology.build({ lane: "official" });
		expect(official.sources.devices).toBe("official");
		expect(macsOf(official.roots)).toEqual([mac(0x40)]);
		expect(nonGets(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});

// Round 2: the review's findings.
const walkDepth = (root) => {
	// Iterative on purpose: the tree under test is deeper than a recursive walk (or JSON.stringify) survives.
	let depth = 0;
	let level = [root];
	while (level.length > 0) {
		depth++;
		level = level.flatMap((node) => node.children);
	}
	return depth;
};
const bigMac = (i) =>
	`00:00:5e:${((i >> 16) & 255).toString(16).padStart(2, "0")}:${((i >> 8) & 255).toString(16).padStart(2, "0")}:${(i & 255).toString(16).padStart(2, "0")}`;

describe("topology.build: networks come from the lane the clients came from", () => {
	/** Both credentials: devices and clients are legacy rows; the official networks have other ids. */
	async function both() {
		const devices = [device(GATEWAY, "Gateway A", "udm", "UDMPRO")];
		// The address lies outside the IoT network (198.51.100.0/24): only its network_id can place it there.
		const clients = [sta(0x02, "doc-far", { is_wired: true, sw_mac: mac(GATEWAY), sw_port: 1, ip: "203.0.113.9", network_id: IOT_ID })];
		const fetch = mockFetch([
			{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: devices } },
			{ path: /\/stat\/sta$/, body: { meta: { rc: "ok" }, data: clients } },
			...officialRoutes({ devices: false, clients: false }),
			...legacyRoutes({ devices: false, sta: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { ...API_KEY, ...LEGACY_CREDS } });
		return { unifi, fetch };
	}

	test("with both credentials a legacy client's network_id still matches its network", async () => {
		const { unifi, fetch } = await both();
		const tree = await unifi.topology.build();
		expect(tree.sources).toEqual({ devices: "legacy", clients: "legacy", networks: "legacy" });
		expect(tree.roots[0].clients[0].network).toEqual({ id: IOT_ID, name: "IoT", vlan: 20 });
		expect(tree.networks.map((network) => network.id)).toContain(IOT_ID);
		expect(nonGets(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("`lane: official` reads the official networks", async () => {
		const { unifi } = await both();
		const tree = await unifi.topology.build({ lane: "official", rows: { devices: [], clients: [] } });
		expect(tree.sources.networks).toBe("official");
		expect(tree.networks.map((network) => network.id)).not.toContain(IOT_ID);
		await unifi.slothlet.shutdown();
	});
});

describe("topology.build: deep trees", () => {
	test("a 5000-device daisy chain from injected rows builds without a stack overflow", async () => {
		const { unifi } = await open();
		const devices = [device(GATEWAY, "Gateway A", "udm", "UDMPRO")];
		let parent = mac(GATEWAY);
		for (let i = 1; i <= 5000; i++) {
			devices.push({
				...device(0x20, `AP ${i}`, "uap", "U7PG2"),
				_id: `d${i}`,
				mac: bigMac(i),
				ip: null,
				uplink: { type: "wire", uplink_mac: parent, uplink_remote_port: 1, port_idx: 1 }
			});
			parent = bigMac(i);
		}
		const tree = await unifi.topology.build({ rows: { devices, clients: [], networks: [] } });
		expect(tree.summary).toMatchObject({ devices: 5001, roots: 1, orphans: 0, loops: 0 });
		expect(walkDepth(tree.roots[0])).toBe(5001);
		await unifi.slothlet.shutdown();
	});
});

describe("topology.build: parent field order", () => {
	test("the fields no public typing documents come after last_uplink", async () => {
		const { unifi } = await open();
		const last = { uplink_mac: mac(SWITCH), uplink_remote_port: 4, port_idx: 1, type: "wire" };
		const tree = await unifi.topology.build({
			rows: {
				devices: [
					device(GATEWAY, "Gateway A", "udm", "UDMPRO"),
					device(SWITCH, "Switch A", "usw", "USW-Pro-24", wire(GATEWAY, 3, 24)),
					device(0x40, "Bridge", "uap", "U7PG2", { uplink: { type: "wireless", ptp_ap_mac: mac(GATEWAY) }, last_uplink: last }),
					device(0x41, "Bridge 2", "uap", "U7PG2", { uplink: { type: "wireless", ptmp_ap_mac: mac(GATEWAY) }, last_uplink: last }),
					device(0x42, "Bare", "uap", "U7PG2", { uplink_mac: mac(GATEWAY), last_uplink: last })
				],
				clients: [],
				networks: []
			}
		});
		for (const n of [0x40, 0x41, 0x42]) expect(find(tree, n).uplink).toMatchObject({ mac: mac(SWITCH), port: 4, source: "last_uplink" });
		await unifi.slothlet.shutdown();
	});
});

// The official lane with a slow, failing detail read.
const detailSite = (count, { fail = {}, track, onDetail } = {}) => {
	const site = `${OFFICIAL_ROOT}/sites/${SITE_ID}`;
	const ids = Array.from({ length: count }, (_, i) => `a0000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
	const rows = ids.map((id, i) =>
		offRow(
			id,
			0x50 + i,
			i === 0 ? "Gateway O" : `AP ${i}`,
			i === 0 ? "UCG-Max" : "U7-Pro",
			i === 0 ? { gateway: null } : { accessPoint: null }
		)
	);
	const routes = [
		{ method: "GET", path: `${site}/devices`, body: page(rows) },
		{ method: "GET", path: `${site}/clients`, body: page([]) }
	];
	rows.forEach((row, i) => {
		const detail = { ...row, interfaces: { ports: [] }, ...(i > 0 ? { uplink: { deviceId: ids[0] } } : {}) };
		routes.push({
			method: "GET",
			path: `${site}/devices/${row.id}`,
			status: fail[i] ?? 200,
			body: fail[i] ? { statusCode: fail[i], message: "doc failure" } : detail
		});
	});
	const inner = mockFetch([...routes, ...officialRoutes({ devices: false, clients: false })]);
	let inflight = 0;
	const wrapped = async (url, init) => {
		const target = String(url);
		if (/\/devices\/[^/]+$/.test(target)) {
			const index = ids.findIndex((id) => target.endsWith(id));
			if (fail[index] === "network") throw new TypeError("doc network down");
			inflight++;
			track?.(inflight);
			onDetail?.();
			await new Promise((resolve) => setTimeout(resolve, 5));
			inflight--;
		}
		return inner(url, init);
	};
	wrapped.calls = inner.calls;
	return { fetch: wrapped, ids };
};

describe("topology.build: official detail reads", () => {
	test("a failed detail read keeps the overview row as an orphan and is counted, never a crash", async () => {
		const { fetch, ids } = detailSite(5, { fail: { 2: 404, 3: 500, 4: "network" } });
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		const tree = await unifi.topology.build();
		expect(macsOf(tree.roots)).toEqual([mac(0x50)]);
		expect(macsOf(tree.roots[0].children)).toEqual([mac(0x51)]);
		expect(tree.orphans.map((node) => [node.mac, node.orphan, node.id])).toEqual([
			[mac(0x52), "detail-unavailable", ids[2]],
			[mac(0x53), "detail-unavailable", ids[3]],
			[mac(0x54), "detail-unavailable", ids[4]]
		]);
		expect(tree.unavailable).toContain("deviceDetail");
		expect(tree.summary).toMatchObject({ devices: 5, orphans: 3, detailFailures: 3 });
		await unifi.slothlet.shutdown();
	});

	test("detail reads run a few at a time, not one by one and not all at once", async () => {
		let peak = 0;
		const { fetch } = detailSite(12, { track: (n) => (peak = Math.max(peak, n)) });
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		const tree = await unifi.topology.build();
		expect(tree.summary.devices).toBe(12);
		expect(peak).toBeGreaterThan(1);
		expect(peak).toBeLessThanOrEqual(4);
		await unifi.slothlet.shutdown();
	});

	test("the official lane says the link type is missing too", async () => {
		const { fetch } = detailSite(2);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		const tree = await unifi.topology.build();
		expect(tree.unavailable).toEqual(expect.arrayContaining(["uplinkPorts", "uplinkTypes"]));
		await unifi.slothlet.shutdown();
	});
});

describe("topology.build: stable choices", () => {
	test("duplicate MACs: the lowest id wins, whatever the row order", async () => {
		const { unifi } = await open();
		const low = { ...device(AP, "Low", "uap", "U7PG2", wire(SWITCH, 5, 1)), _id: "a-low" };
		const high = { ...device(AP, "High", "uap", "U7PG2", wire(SWITCH, 6, 1)), _id: "z-high" };
		const base = [device(GATEWAY, "Gateway A", "udm", "UDMPRO"), device(SWITCH, "Switch A", "usw", "USW-Pro-24", wire(GATEWAY, 3, 24))];
		const first = await unifi.topology.build({ rows: { devices: [...base, low, high], clients: [], networks: [] } });
		const second = await unifi.topology.build({ rows: { devices: [...base, high, low], clients: [], networks: [] } });
		expect(find(first, AP)).toMatchObject({ name: "Low", id: "a-low", uplink: { port: 5 } });
		expect(second).toEqual(first);
		expect(first.summary.skippedRows).toBe(1);
		await unifi.slothlet.shutdown();
	});

	test("duplicate client MACs resolve the same way", async () => {
		const { unifi } = await open();
		const devices = [device(GATEWAY, "Gateway A", "udm", "UDMPRO")];
		const one = sta(0x02, "doc-one", { _id: "a-1", is_wired: true, sw_mac: mac(GATEWAY), sw_port: 1 });
		const two = sta(0x02, "doc-two", { _id: "b-2", is_wired: true, sw_mac: mac(GATEWAY), sw_port: 2 });
		const a = await unifi.topology.build({ rows: { devices, clients: [one, two], networks: [] } });
		const b = await unifi.topology.build({ rows: { devices, clients: [two, one], networks: [] } });
		expect(b).toEqual(a);
		expect(a.roots[0].clients).toEqual([expect.objectContaining({ name: "doc-one", port: 1 })]);
		await unifi.slothlet.shutdown();
	});

	test("is_wired: true stays wired even when the row carries only an ap_mac", async () => {
		const { unifi } = await open();
		const tree = await unifi.topology.build({
			rows: {
				devices: [device(GATEWAY, "Gateway A", "udm", "UDMPRO"), device(AP, "AP A", "uap", "U7PG2", wire(GATEWAY, 2, 1))],
				clients: [sta(0x02, "doc-wired", { is_wired: true, ap_mac: mac(AP), essid: "doc-ssid" })],
				networks: []
			}
		});
		expect(find(tree, AP).clients).toEqual([expect.objectContaining({ mac: mac(2), type: "wired", ssid: null, port: null })]);
		await unifi.slothlet.shutdown();
	});

	test("a client-derived uplink names the field it came from", async () => {
		const { unifi } = await open();
		const tree = await unifi.topology.build({
			rows: {
				devices: [device(GATEWAY, "Gateway A", "udm", "UDMPRO"), device(AP, "AP A", "uap", "U7PG2", wire(GATEWAY, 2, 1))],
				clients: [
					sta(0x05, "CAM01 door", {
						is_wired: true,
						sw_mac: mac(GATEWAY),
						sw_port: 4,
						unifi_device_info_from_ucore: { product_model: "UVC-G3-Flex" }
					}),
					sta(0x06, "CAM02 yard", { is_wired: false, ap_mac: mac(AP), unifi_device_info_from_ucore: { product_model: "UVC-G3-Flex" } })
				],
				networks: []
			}
		});
		expect(find(tree, 5).uplink.source).toBe("sw_mac");
		expect(find(tree, 6).uplink.source).toBe("ap_mac");
		await unifi.slothlet.shutdown();
	});

	test("forcing a lane the credentials cannot serve is an error, not a quiet gap", async () => {
		const fetch = mockFetch([...officialRoutes({})]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		await expect(unifi.topology.build({ lane: "legacy", rows: { devices: [] } })).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		await unifi.slothlet.shutdown();
	});
});

// Round 3.
describe("topology.build: networks are never from a lane other than the one named", () => {
	const site = `${OFFICIAL_ROOT}/sites/${SITE_ID}`;
	const gone = (path, status = 404) => ({ method: "GET", path, status, body: { statusCode: status, message: "doc failure" } });

	test("both credentials, lane official, official networks 404: unavailable, never the legacy rows", async () => {
		const fetch = mockFetch([gone(`${site}/networks`), ...officialRoutes({ networks: false }), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { ...API_KEY, ...LEGACY_CREDS } });
		const tree = await unifi.topology.build({ lane: "official", rows: { devices: [], clients: [] } });
		expect(tree.sources.networks).toBe("unavailable");
		expect(tree.networks).toEqual([]);
		expect(tree.unavailable).toContain("networks");
		await unifi.slothlet.shutdown();
	});

	test("a networks read that fails any other way leaves the tree built and networks unavailable", async () => {
		for (const [creds, routes, lane, status] of [
			[LEGACY_CREDS, [gone(/\/rest\/networkconf$/, 500)], "legacy", 500],
			[API_KEY, [gone(`${site}/networks`, 429)], "official", 429]
		]) {
			const fetch = mockFetch([...routes, ...officialRoutes({ networks: false }), ...legacyRoutes({ networkconf: false })]);
			const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: creds });
			const tree = await unifi.topology.build({ lane, rows: { devices: [device(GATEWAY, "Gateway A", "udm", "UDMPRO")], clients: [] } });
			expect(`${lane} ${status} ${tree.sources.networks}`).toBe(`${lane} ${status} unavailable`);
			expect(tree.roots).toHaveLength(1);
			await unifi.slothlet.shutdown();
		}
	});
});

describe("topology.build: errors that must not become orphans", () => {
	test.each([401, 403])("a %i on the networks read fails the build", async (status) => {
		const site = `${OFFICIAL_ROOT}/sites/${SITE_ID}`;
		const fetch = mockFetch([
			{ method: "GET", path: `${site}/networks`, status, body: { statusCode: status, message: "doc failure" } },
			...officialRoutes({ networks: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		await expect(unifi.topology.build({ rows: { devices: [], clients: [] } })).rejects.toMatchObject({ status });
		await unifi.slothlet.shutdown();
	});

	test.each([401, 403])("a %i on a detail read fails the build", async (status) => {
		const { fetch } = detailSite(4, { fail: { 2: status } });
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		await expect(unifi.topology.build()).rejects.toMatchObject({ status });
		await unifi.slothlet.shutdown();
	});

	test("every detail read refused with 401 fails the build", async () => {
		const { fetch } = detailSite(4, { fail: { 0: 401, 1: 401, 2: 401, 3: 401 } });
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		await expect(unifi.topology.build()).rejects.toMatchObject({ status: 401 });
		await unifi.slothlet.shutdown();
	});

	test("a refused re-login on the legacy networks read fails the build (an AuthError, not an unavailable list)", async () => {
		const inner = mockFetch([
			{ path: /\/rest\/networkconf$/, status: 401, body: { meta: { rc: "error", msg: "api.err.LoginRequired" }, data: [] } },
			...legacyRoutes()
		]);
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

	test("a shutdown in the middle of the build is an error, not a tree of orphans", async () => {
		const holder = {};
		let closing = null;
		const { fetch } = detailSite(9, { onDetail: () => (closing ??= holder.unifi.slothlet.shutdown().catch(() => {})) });
		holder.unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		// Clients and networks are handed in, so only the detail reads can notice the shutdown.
		await expect(holder.unifi.topology.build({ rows: { clients: [], networks: [] } })).rejects.toMatchObject({
			code: "TRANSPORT_NOT_REGISTERED"
		});
		await closing;
	});
});

describe("topology.build: a gateway whose detail read failed", () => {
	test("stays a root, is marked, and the count agrees with the marks", async () => {
		const { fetch } = detailSite(4, { fail: { 0: 404, 2: 500 } });
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		const tree = await unifi.topology.build();
		expect(tree.roots).toEqual([expect.objectContaining({ mac: mac(0x50), kind: "gateway", detail: "unavailable" })]);
		expect(tree.roots[0].orphan).toBeUndefined();
		const marked = [];
		const walk = (nodes) => nodes.forEach((node) => (node.detail === "unavailable" && marked.push(node.mac), walk(node.children)));
		walk([...tree.roots, ...tree.orphans]);
		expect(marked.sort()).toEqual([mac(0x50), mac(0x52)]);
		expect(tree.summary.detailFailures).toBe(2);
		expect(find(tree, 0x51).detail).toBeUndefined();
		await unifi.slothlet.shutdown();
	});
});

describe("topology.build: a wireless client has no port", () => {
	test("is_wired: false with only a sw_mac and sw_port is wireless with port null", async () => {
		const { unifi } = await open();
		const tree = await unifi.topology.build({
			rows: {
				devices: [device(GATEWAY, "Gateway A", "udm", "UDMPRO")],
				clients: [sta(0x02, "doc-odd", { is_wired: false, sw_mac: mac(GATEWAY), sw_port: 4, essid: "doc-ssid" })],
				networks: []
			}
		});
		expect(tree.roots[0].clients).toEqual([expect.objectContaining({ mac: mac(2), type: "wireless", port: null, ssid: "doc-ssid" })]);
		expect(tree.roots[0].ports.find((port) => port.idx === 4)).toBeUndefined();
		await unifi.slothlet.shutdown();
	});
});
