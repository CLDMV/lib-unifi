/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/topology-online-link-fallbacks.test.vitest.mjs
 *	@Date: 2026-12-11T20:00:00-08:00 (1797048000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T22:55:43-08:00 (1797058543)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { buildTopology } from "../src/lib/topology/build.mjs";
import { onlineOf, readOnline } from "../src/lib/enrich/rules.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

// CLDMV/lib-unifi#36: unifi-cli's online, link-type and own-port fallbacks. All UNVERIFIED (no recording yet). Hand-written rows only:
// documentation MACs (RFC 7042) and addresses (RFC 5737).
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const GATEWAY = 0x10;
const SWITCH = 0x11;
const AP = 0x12;
const AP2 = 0x13;
const SOURCES = { devices: "legacy", clients: "legacy", networks: "legacy" };
const NOW_MS = Date.UTC(2026, 0, 1, 12, 0, 0);
const NOW_SEC = NOW_MS / 1000;

const device = (n, name, type, model, extra = {}) => ({
	_id: `b1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	mac: mac(n),
	ip: `192.0.2.${n}`,
	name,
	type,
	model,
	adopted: true,
	...extra
});
const build = (devices, options = {}) => buildTopology({ devices, clients: [], networks: [], sources: SOURCES, ...options });
const flat = (tree) => {
	const out = [];
	const walk = (node) => {
		out.push(node);
		node.children.forEach(walk);
	};
	[...tree.roots, ...tree.orphans].forEach(walk);
	return out;
};
const find = (tree, n) => flat(tree).find((node) => node.mac === mac(n));
const uplinkTo = (parent, extra = {}) => ({ uplink: { uplink_mac: mac(parent), uplink_remote_port: 3, port_idx: 8, ...extra } });
const gateway = (extra = {}) => device(GATEWAY, "Gateway", "udm", "UDMPRO", { state: 1, ...extra });
const sw = (extra = {}) => device(SWITCH, "Switch", "usw", "US8P150", { state: 1, ...extra });
const ap = (extra = {}) => device(AP, "AP", "uap", "U7PG2", { state: 1, ...extra });

afterEach(() => vi.useRealTimers());

describe("online: state first, then status, then last_seen", () => {
	test("status connected reads as online when the row has no state", () => {
		expect(readOnline({ status: "connected" })).toBe(true);
		expect(find(build([gateway({ state: undefined, status: "connected" })]), GATEWAY).online).toBe(true);
	});
	test("a state that is there wins over status", () => {
		expect(readOnline({ state: 0, status: "connected" })).toBe(false);
		expect(readOnline({ state: "ONLINE", status: "disconnected" })).toBe(true);
	});
	test("a status that is not connected says nothing", () => {
		expect(readOnline({ status: "disconnected" })).toBeNull();
		expect(readOnline({ status: 1 })).toBeNull();
	});
	test("status comes before the ucore device_state", () => {
		expect(readOnline({ status: "connected", unifi_device_info_from_ucore: { device_state: 0 } })).toBe(true);
	});

	test.each([
		["now", NOW_SEC, true],
		["599 s ago", NOW_SEC - 599, true],
		["600 s ago", NOW_SEC - 600, false],
		["an hour ago", NOW_SEC - 3600, false]
	])("with neither field, last_seen %s", (_label, lastSeen, expected) => {
		expect(onlineOf({ last_seen: lastSeen }, NOW_MS)).toBe(expected);
		expect(find(build([gateway({ state: undefined, last_seen: lastSeen })], { now: () => NOW_MS }), GATEWAY).online).toBe(expected);
	});
	test("the order is state, last_seen, status, device_state (the same in devices.list)", () => {
		const stale = NOW_SEC - 3600;
		const at = (row) => find(build([gateway({ state: undefined, ...row })], { now: () => NOW_MS }), GATEWAY).online;
		expect(find(build([gateway({ last_seen: stale })], { now: () => NOW_MS }), GATEWAY).online).toBe(true); // state beats a stale last_seen
		expect(at({ state: 0, last_seen: NOW_SEC })).toBe(false);
		expect(at({ status: "connected", last_seen: stale })).toBe(false); // last_seen beats status
		expect(at({ status: "connected", last_seen: NOW_SEC })).toBe(true);
		expect(at({ unifi_device_info_from_ucore: { device_state: "CONNECTED" }, last_seen: NOW_SEC })).toBe(true);
		expect(at({ unifi_device_info_from_ucore: { device_state: 0 }, last_seen: NOW_SEC })).toBe(true); // last_seen beats device_state
		expect(onlineOf({ status: "connected", last_seen: stale }, NOW_MS)).toBe(false);
	});
	test.each(["connected", "CONNECTED", " Connected "])("status %j means online, with no state and no last_seen", (status) => {
		expect(readOnline({ status })).toBe(true);
		expect(onlineOf({ status }, NOW_MS)).toBe(true);
	});
	test("device_state is read when the row has no state, last_seen or status", () => {
		expect(readOnline({ unifi_device_info_from_ucore: { device_state: 1 } })).toBe(true);
		expect(readOnline({ unifi_device_info_from_ucore: { device_state: "ONLINE" } })).toBe(true);
		expect(readOnline({ unifi_device_info_from_ucore: { device_state: 0 } })).toBe(false);
		expect(readOnline({ state: 0, unifi_device_info_from_ucore: { device_state: 1 } })).toBe(false);
		expect(readOnline({})).toBeNull();
	});
	// Every row below has a `state` or a numeric `last_seen`, so it answers on origin/dev 6ac4a80; the expected value is dev's answer.
	test.each([
		["state 1", { state: 1 }, true],
		["state 0", { state: 0 }, false],
		["state ONLINE", { state: "ONLINE" }, true],
		["state online", { state: "online" }, true],
		["state offline", { state: "offline" }, false],
		["state 5 and status connected", { state: 5, status: "connected" }, false],
		["state CONNECTED and status connected", { state: "CONNECTED", status: "connected" }, false],
		["state 1, stale last_seen", { state: 1, last_seen: NOW_SEC - 9999 }, true],
		["fresh last_seen", { last_seen: NOW_SEC - 5 }, true],
		["last_seen 600 s ago", { last_seen: NOW_SEC - 600 }, false],
		["stale last_seen", { last_seen: NOW_SEC - 9999 }, false],
		["last_seen in the future", { last_seen: NOW_SEC + 9e6 }, true],
		["last_seen in ms, stale", { last_seen: (NOW_SEC - 9e6) * 1000 }, true],
		["last_seen 0", { last_seen: 0 }, false],
		["last_seen -1", { last_seen: -1 }, false],
		["fresh last_seen, status disconnected", { last_seen: NOW_SEC - 5, status: "disconnected" }, true],
		["stale last_seen, status connected", { last_seen: NOW_SEC - 9999, status: "connected" }, false],
		[
			"fresh last_seen, device_state CONNECTED",
			{ last_seen: NOW_SEC - 5, unifi_device_info_from_ucore: { device_state: "CONNECTED" } },
			true
		],
		["fresh last_seen, device_state 0", { last_seen: NOW_SEC - 5, unifi_device_info_from_ucore: { device_state: 0 } }, true]
	])("devices.list answers as on dev: %s", (_label, row, expected) => {
		expect(onlineOf(row, NOW_MS)).toBe(expected);
	});
	test("a status or device_state that is not recognised says nothing, it never turns a row offline", () => {
		for (const value of ["disconnected", "pending", "", 5, null, {}]) {
			expect(readOnline({ status: value })).toBeNull();
			expect(onlineOf({ status: value }, NOW_MS)).toBeUndefined();
			expect(onlineOf({ status: value, last_seen: NOW_SEC - 5 }, NOW_MS)).toBe(true);
		}
		for (const value of ["PROVISIONING", 5, "", {}])
			expect(readOnline({ unifi_device_info_from_ucore: { device_state: value } })).toBeNull();
		expect(readOnline({ unifi_device_info_from_ucore: { device_state: "CONNECTED" } })).toBe(true);
		expect(readOnline({ unifi_device_info_from_ucore: { device_state: "offline" } })).toBe(false);
	});
	test("a state that is there but not 1 or ONLINE stays offline, as before (status does not rescue it)", () => {
		expect(onlineOf({ state: 5, status: "connected" }, NOW_MS)).toBe(false);
		expect(onlineOf({ state: "CONNECTED", status: "connected" }, NOW_MS)).toBe(false);
	});
	test("topology ignores a last_seen well ahead of the clock; devices.list reads it as it always did", () => {
		const future = NOW_SEC + 24 * 3600;
		expect(find(build([gateway({ state: undefined, last_seen: future })], { now: () => NOW_MS }), GATEWAY).online).toBeNull();
		expect(find(build([gateway({ state: undefined, last_seen: NOW_SEC + 30 })], { now: () => NOW_MS }), GATEWAY).online).toBe(true);
		expect(
			find(build([gateway({ state: undefined, last_seen: future, status: "connected" })], { now: () => NOW_MS }), GATEWAY).online
		).toBe(true);
		expect(onlineOf({ last_seen: future }, NOW_MS)).toBe(true);
	});
	test("the clock is read once per build", () => {
		const now = vi.fn(() => NOW_MS);
		build([gateway({ state: undefined, last_seen: NOW_SEC }), sw({ state: undefined, last_seen: NOW_SEC, ...uplinkTo(GATEWAY) })], { now });
		expect(now).toHaveBeenCalledTimes(1);
	});
	test("a last_seen that is not a number says nothing", () => {
		expect(find(build([gateway({ state: undefined, last_seen: "yesterday" })], { now: () => NOW_MS }), GATEWAY).online).toBeNull();
		expect(find(build([gateway({ state: undefined })], { now: () => NOW_MS }), GATEWAY).online).toBeNull();
	});
	test("without a clock the build never reads last_seen", () => {
		expect(find(build([gateway({ state: undefined, last_seen: NOW_SEC })]), GATEWAY).online).toBeNull();
	});

	test("topology.build reads the clock from Date.now", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(NOW_MS);
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({
			baseUrl: CONTROLLER,
			fetch,
			credentials: { legacy: { username: "digby", password: "doc-password" } }
		});
		const rows = {
			devices: [
				gateway({ state: undefined, last_seen: NOW_SEC - 60 }),
				sw({ state: undefined, last_seen: NOW_SEC - 7200, ...uplinkTo(GATEWAY) })
			],
			clients: [],
			networks: []
		};
		const tree = await unifi.topology.build({ rows });
		await unifi.slothlet.shutdown();
		expect(find(tree, GATEWAY).online).toBe(true);
		expect(find(tree, SWITCH).online).toBe(false);
	});
});

describe("link type: uplink.type first, then the AP fields, then a device-level uplink_mac", () => {
	test.each(["ptp_ap_mac", "ptmp_ap_mac"])("%s without uplink.type is a wireless link", (field) => {
		const tree = build([gateway(), sw(uplinkTo(GATEWAY)), ap({ uplink: { [field]: mac(SWITCH) } })]);
		expect(find(tree, AP).uplink).toMatchObject({ mac: mac(SWITCH), type: "wireless", port: null, source: `uplink.${field}` });
	});
	test("an uplink that names a port on its parent keeps it: an AP field alone does not make it wireless", () => {
		const tree = build([
			gateway(),
			sw(uplinkTo(GATEWAY)),
			ap({ uplink: { uplink_mac: mac(SWITCH), uplink_remote_port: 4, port_idx: 1, ptp_ap_mac: mac(SWITCH) } })
		]);
		expect(find(tree, AP).uplink).toMatchObject({ type: "unknown", port: 4, localPort: 1, source: "uplink" });
	});
	test("an uplink with an AP field and no port on the parent is wireless", () => {
		const tree = build([gateway(), sw(uplinkTo(GATEWAY)), ap({ uplink: { uplink_mac: mac(SWITCH), ptmp_ap_mac: mac(SWITCH) } })]);
		expect(find(tree, AP).uplink).toMatchObject({ type: "wireless", port: null, source: "uplink" });
	});
	test("a wireless AP under an AP is mesh", () => {
		const tree = build([
			gateway(),
			sw(uplinkTo(GATEWAY)),
			ap(uplinkTo(SWITCH)),
			device(AP2, "AP 2", "uap", "U7PG2", { state: 1, uplink: { ptp_ap_mac: mac(AP) } })
		]);
		expect(find(tree, AP2).uplink).toMatchObject({ type: "mesh" });
	});
	test("a device-level uplink_mac that is not a MAC is skipped, the next parent field is read", () => {
		const tree = build([gateway(), sw({ uplink_mac: "not-a-mac", switch_mac: mac(GATEWAY) })]);
		expect(find(tree, SWITCH).uplink).toMatchObject({ type: "unknown", source: "switch_mac" });
	});
	test("uplink.type wins over the fallbacks", () => {
		const wired = build([
			gateway(),
			sw(uplinkTo(GATEWAY)),
			ap({ uplink: { type: "wire", uplink_mac: mac(SWITCH), ptmp_ap_mac: mac(SWITCH) } })
		]);
		expect(find(wired, AP).uplink).toMatchObject({ type: "wired" });
		const wireless = build([
			gateway(),
			sw(uplinkTo(GATEWAY)),
			ap({ uplink: { type: "wireless", uplink_mac: mac(SWITCH) }, uplink_mac: mac(SWITCH) })
		]);
		expect(find(wireless, AP).uplink).toMatchObject({ type: "wireless" });
	});
	test("the uplink order stays: the current uplink first, then last_uplink", () => {
		const tree = build([
			gateway(),
			sw(uplinkTo(GATEWAY)),
			ap({ uplink: { uplink_mac: mac(SWITCH) }, last_uplink: { uplink_mac: mac(GATEWAY) } }),
			device(AP2, "AP 2", "uap", "U7PG2", { state: 1, last_uplink: { uplink_mac: mac(SWITCH) } })
		]);
		expect(find(tree, AP).uplink).toMatchObject({ mac: mac(SWITCH), source: "uplink" });
		expect(find(tree, AP2).uplink).toMatchObject({ mac: mac(SWITCH), source: "last_uplink" });
	});
});

describe("own uplink port: port_idx first, then uplink.ifname against the port table", () => {
	const table = [
		{ port_idx: 1, name: "Port 1", ifname: "eth0" },
		{ port_idx: 2, name: "Uplink", ifname: "eth1" }
	];
	test("a missing port_idx is found by ifname", () => {
		const tree = build([gateway(), sw({ port_table: table, uplink: { uplink_mac: mac(GATEWAY), uplink_remote_port: 5, ifname: "eth1" } })]);
		expect(find(tree, SWITCH).uplink).toMatchObject({ port: 5, localPort: 2 });
	});
	test("only ifname is matched, never a port's display name", () => {
		const byName = build([gateway(), sw({ port_table: table, uplink: { uplink_mac: mac(GATEWAY), ifname: "Uplink" } })]);
		expect(find(byName, SWITCH).uplink.localPort).toBeNull();
	});
	test("an ifname two ports share names no port, whatever order the table is in", () => {
		for (const ports of [
			[
				{ port_idx: 5, ifname: "eth1" },
				{ port_idx: 2, ifname: "eth1" }
			],
			[
				{ port_idx: 2, ifname: "eth1" },
				{ port_idx: 5, ifname: "eth1" }
			]
		]) {
			const tree = build([gateway(), sw({ port_table: ports, uplink: { uplink_mac: mac(GATEWAY), ifname: "eth1" } })]);
			expect(find(tree, SWITCH).uplink.localPort).toBeNull();
		}
	});
	test("port_idx wins over ifname", () => {
		const tree = build([gateway(), sw({ port_table: table, uplink: { uplink_mac: mac(GATEWAY), port_idx: 1, ifname: "eth1" } })]);
		expect(find(tree, SWITCH).uplink.localPort).toBe(1);
	});
	test("an ifname with no match, or no port table, leaves the port null", () => {
		expect(
			find(build([gateway(), sw({ port_table: table, uplink: { uplink_mac: mac(GATEWAY), ifname: "eth9" } })]), SWITCH).uplink.localPort
		).toBeNull();
		expect(find(build([gateway(), sw({ uplink: { uplink_mac: mac(GATEWAY), ifname: "eth1" } })]), SWITCH).uplink.localPort).toBeNull();
	});
	test("a matching entry with no port_idx is not used", () => {
		const tree = build([
			gateway(),
			sw({ port_table: [{ name: "x", ifname: "eth1" }], uplink: { uplink_mac: mac(GATEWAY), ifname: "eth1" } })
		]);
		expect(find(tree, SWITCH).uplink.localPort).toBeNull();
	});
});

describe("characterization: rows that resolve today read the same", () => {
	test("a site whose fields all resolve builds the same tree with the fallback fields added", () => {
		const base = [
			gateway(),
			sw({ ...uplinkTo(GATEWAY, { type: "wire" }), port_table: [{ port_idx: 8, name: "Port 8", up: true }] }),
			ap({ uplink: { type: "wireless", uplink_mac: mac(SWITCH), port_idx: 0 } })
		];
		const plain = build(base);
		const extra = build(
			base.map((row) => ({
				...row,
				status: "disconnected",
				last_seen: 1,
				uplink_mac: mac(GATEWAY),
				...(row.uplink ? { uplink: { ...row.uplink, ifname: "eth9", ptmp_ap_mac: mac(GATEWAY) } } : {})
			})),
			{ now: () => NOW_MS }
		);
		const strip = (tree) => JSON.parse(JSON.stringify(tree));
		expect(strip(extra)).toEqual(strip(plain));
	});
});
