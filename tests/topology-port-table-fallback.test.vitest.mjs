/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/topology-port-table-fallback.test.vitest.mjs
 *	@Date: 2026-12-11T19:30:00-08:00 (1797046200)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T23:15:26-08:00 (1797059726)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { buildTopology } from "../src/lib/topology/build.mjs";

// CLDMV/lib-unifi#35: a device no uplink field places is looked up in the switches' port tables
// (`port_table[].last_connection.mac`). Hand-written rows only: documentation MACs (RFC 7042) and addresses (RFC 5737).
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const GATEWAY = 0x10;
const SWITCH_A = 0x11;
const SWITCH_B = 0x12;
const CAMERA = 0x20;
const SOURCES = { devices: "legacy", clients: "legacy", networks: "legacy" };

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
/** A port; `seen` is the MAC its `last_connection` names (any string), or null for no `last_connection`. */
const port = (idx, up, seen = null, extra = {}) => ({
	port_idx: idx,
	name: `Port ${idx}`,
	up,
	...(seen === null ? {} : { last_connection: { mac: seen } }),
	...extra
});
const withPorts = (...ports) => ({ port_table: ports });
const wire = (parent, remote, own) => ({
	uplink: { type: "wire", uplink_mac: mac(parent), uplink_remote_port: remote, port_idx: own }
});
/** A camera the way the controller lists it: a client row (`stat/sta`) that names no switch. */
const camera = (n, name = "Camera") => ({
	_id: `c1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	mac: mac(n),
	ip: `192.0.2.${100 + n}`,
	hostname: name,
	name,
	model: "UVC G4 Doc"
});

const gateway = () => device(GATEWAY, "Gateway", "udm", "UDMPRO");
const build = (devices, clients = []) => buildTopology({ devices, clients, networks: [], sources: SOURCES });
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

describe("topology: a switch's port table places a device no uplink field places (unverified: unifi-cli, no recording yet)", () => {
	const site = (cameraPort = port(7, true, mac(CAMERA))) => [
		gateway(),
		device(SWITCH_A, "Switch A", "usw", "US8P150", { ...wire(GATEWAY, 1, 8), ...withPorts(port(8, true), cameraPort) })
	];

	test("a camera that names no switch is placed on the switch and port that list its MAC, up when the port is up", () => {
		const tree = build(site(), [camera(CAMERA)]);
		const node = find(tree, CAMERA);
		expect(node.kind).toBe("camera");
		expect(node.orphan).toBeUndefined();
		expect(node.uplink).toMatchObject({ mac: mac(SWITCH_A), port: 7, type: "wired", source: "port_table.last_connection" });
		expect(find(tree, SWITCH_A).children.map((child) => child.mac)).toContain(mac(CAMERA));
		const parentPort = find(tree, SWITCH_A).ports.find((entry) => entry.idx === 7);
		expect(parentPort).toMatchObject({ up: true, devices: [mac(CAMERA)] });
		expect(tree.orphans).toEqual([]);
		expect(tree.unattachedClients).toEqual([]);
	});

	test("a device row without uplink fields is placed the same way", () => {
		const tree = build([...site(port(7, true, mac(0x30))), device(0x30, "Access Point", "uap", "U7PG2")]);
		expect(find(tree, 0x30).uplink).toMatchObject({ mac: mac(SWITCH_A), port: 7, source: "port_table.last_connection" });
		expect(tree.orphans).toEqual([]);
	});

	test("the MAC is matched in any case and with dashes", () => {
		const tree = build(site(port(7, true, mac(CAMERA).toUpperCase().replace(/:/g, "-"))), [camera(CAMERA)]);
		expect(find(tree, CAMERA).uplink).toMatchObject({ mac: mac(SWITCH_A), port: 7 });
	});

	test("a last_connection that is not a MAC, or a port with none, places nothing", () => {
		const tree = build(site(port(7, true, "not-a-mac")), [camera(CAMERA)]);
		expect(find(tree, CAMERA)).toMatchObject({ orphan: "no-uplink", uplink: null });
		const none = build(site(port(7, true)), [camera(CAMERA)]);
		expect(find(none, CAMERA)).toMatchObject({ orphan: "no-uplink", uplink: null });
	});

	test("only switches are searched: an access point's port table places nothing", () => {
		const devices = [gateway(), device(0x31, "AP", "uap", "U7PG2", { ...wire(GATEWAY, 2, 0), ...withPorts(port(1, true, mac(CAMERA))) })];
		expect(find(build(devices, [camera(CAMERA)]), CAMERA).orphan).toBe("no-uplink");
	});

	test("a port that is down still places the device, with the port reported down", () => {
		const tree = build(site(port(7, false, mac(CAMERA))), [camera(CAMERA)]);
		expect(find(tree, CAMERA).uplink).toMatchObject({ mac: mac(SWITCH_A), port: 7 });
		expect(find(tree, SWITCH_A).ports.find((entry) => entry.idx === 7).up).toBe(false);
	});

	test("the uplink fields still win: a device that names its parent is not moved by a port table", () => {
		const devices = [
			...site(port(7, true, mac(0x32))),
			device(SWITCH_B, "Switch B", "usw", "US8P150", { ...wire(GATEWAY, 2, 8), ...withPorts(port(3, true)) }),
			device(0x32, "AP", "uap", "U7PG2", wire(SWITCH_B, 3, 0))
		];
		expect(find(build(devices), 0x32).uplink).toMatchObject({ mac: mac(SWITCH_B), port: 3, source: "uplink" });
	});
});

describe("topology: two switches list the same MAC", () => {
	const two = (a, b) => [
		gateway(),
		device(SWITCH_A, "Switch A", "usw", "US8P150", { ...wire(GATEWAY, 1, 8), ...withPorts(a) }),
		device(SWITCH_B, "Switch B", "usw", "US8P150", { ...wire(GATEWAY, 2, 8), ...withPorts(b) })
	];

	test("the one whose port is up wins, whatever the row order", () => {
		for (const flip of [false, true]) {
			const devices = two(port(4, false, mac(CAMERA)), port(5, true, mac(CAMERA)));
			const tree = build(flip ? devices.reverse() : devices, [camera(CAMERA)]);
			expect(find(tree, CAMERA).uplink).toMatchObject({ mac: mac(SWITCH_B), port: 5 });
		}
	});

	test.each([
		["both up", true, true],
		["both down", false, false]
	])("%s: nothing tells them apart, so the device stays an orphan (never decided by name or row order)", (_label, upA, upB) => {
		const devices = two(port(4, upA, mac(CAMERA)), port(5, upB, mac(CAMERA)));
		const forward = build(devices, [camera(CAMERA)]);
		const backward = build([...devices].reverse(), [camera(CAMERA)]);
		expect(find(forward, CAMERA)).toMatchObject({ orphan: "no-uplink", uplink: null });
		expect(backward).toEqual(forward);
	});

	test("a second candidate that is a trunk port does not count: the one left is used", () => {
		// B lists the camera on its own uplink port (a trunk carries whatever crossed it last), A lists it on a normal port.
		const devices = two(port(4, true, mac(CAMERA)), port(8, true, mac(CAMERA), { is_uplink: true }));
		expect(find(build(devices, [camera(CAMERA)]), CAMERA).uplink).toMatchObject({ mac: mac(SWITCH_A), port: 4 });
	});
});

describe("topology: trunk ports are not places a device sits (CLDMV/lib-unifi#35)", () => {
	test("a port flagged is_uplink is skipped", () => {
		const devices = [
			gateway(),
			device(SWITCH_A, "Switch A", "usw", "US8P150", {
				...wire(GATEWAY, 1, 8),
				...withPorts(port(8, true, mac(CAMERA), { is_uplink: true }))
			})
		];
		expect(find(build(devices, [camera(CAMERA)]), CAMERA)).toMatchObject({ orphan: "no-uplink", uplink: null });
	});
	test("the port a switch's own uplink names is skipped even without is_uplink", () => {
		const devices = [
			gateway(),
			device(SWITCH_A, "Switch A", "usw", "US8P150", { ...wire(GATEWAY, 1, 8), ...withPorts(port(8, true, mac(CAMERA))) })
		];
		expect(find(build(devices, [camera(CAMERA)]), CAMERA).orphan).toBe("no-uplink");
	});
	test("a port a field-placed switch hangs from is skipped: the camera sits on the edge switch, not the core's downlink", () => {
		const devices = [
			gateway(),
			device(SWITCH_A, "A-core", "usw", "US8P150", {
				...wire(GATEWAY, 1, 8),
				...withPorts(port(8, true, mac(GATEWAY), { is_uplink: true }), port(2, true, mac(CAMERA)))
			}),
			device(SWITCH_B, "B-edge", "usw", "US8P150", {
				...wire(SWITCH_A, 2, 8),
				...withPorts(port(8, true, mac(SWITCH_A), { is_uplink: true }), port(5, true, mac(CAMERA)))
			})
		];
		const tree = build(devices, [camera(CAMERA)]);
		expect(find(tree, CAMERA).uplink).toMatchObject({ mac: mac(SWITCH_B), port: 5 });
		expect(find(build([...devices].reverse(), [camera(CAMERA)]), CAMERA).uplink).toMatchObject({ mac: mac(SWITCH_B), port: 5 });
	});
	test("core and edge both list it on ordinary ports, both up: the camera stays an orphan", () => {
		const devices = [
			gateway(),
			device(SWITCH_A, "A-core", "usw", "US8P150", { ...wire(GATEWAY, 1, 8), ...withPorts(port(3, true, mac(CAMERA))) }),
			device(SWITCH_B, "B-edge", "usw", "US8P150", { ...wire(GATEWAY, 2, 8), ...withPorts(port(5, true, mac(CAMERA))) })
		];
		expect(find(build(devices, [camera(CAMERA)]), CAMERA).orphan).toBe("no-uplink");
	});
});

describe("topology: a device that says it is wireless is not looked up (CLDMV/lib-unifi#35)", () => {
	const site = () => [
		gateway(),
		device(SWITCH_A, "Switch A", "usw", "US8P150", { ...wire(GATEWAY, 1, 8), ...withPorts(port(4, false, mac(CAMERA))) })
	];
	test("a client row with is_wired false stays an orphan even with one match on a down port", () => {
		expect(find(build(site(), [{ ...camera(CAMERA), is_wired: false }]), CAMERA).orphan).toBe("no-uplink");
		expect(find(build(site(), [{ ...camera(CAMERA), isWired: false }]), CAMERA).orphan).toBe("no-uplink");
	});
	test("a device row whose uplink.type is wireless stays an orphan", () => {
		const devices = [...site(), device(0x30, "AP", "uap", "U7PG2", { uplink: { type: "wireless" } })];
		devices[1].port_table.push(port(5, false, mac(0x30)));
		expect(find(build(devices), 0x30).orphan).toBe("no-uplink");
	});
	test("a row that says wired, or nothing, is looked up as before", () => {
		expect(find(build(site(), [{ ...camera(CAMERA), is_wired: true }]), CAMERA).uplink).toMatchObject({ mac: mac(SWITCH_A), port: 4 });
		expect(find(build(site(), [camera(CAMERA)]), CAMERA).uplink).toMatchObject({ mac: mac(SWITCH_A), port: 4 });
	});
});

describe("topology: the fallback never makes a loop or moves a switch", () => {
	test("a switch that lists its own MAC is not its own parent", () => {
		const devices = [device(SWITCH_A, "Switch A", "usw", "US8P150", withPorts(port(1, true, mac(SWITCH_A))))];
		const tree = build(devices);
		expect(find(tree, SWITCH_A)).toMatchObject({ orphan: "no-uplink", uplink: null });
		expect(tree.loops).toEqual([]);
	});

	test("two switches that list only each other, with no other evidence, both stay orphans as before", () => {
		const devices = [
			device(SWITCH_A, "Switch A", "usw", "US8P150", withPorts(port(1, true, mac(SWITCH_B)))),
			device(SWITCH_B, "Switch B", "usw", "US8P150", withPorts(port(1, true, mac(SWITCH_A))))
		];
		for (const rows of [devices, [...devices].reverse()]) {
			const tree = build(rows);
			expect(tree.loops).toEqual([]);
			expect(tree.orphans.map((node) => node.mac)).toEqual([mac(SWITCH_A), mac(SWITCH_B)]);
			expect(tree.orphans.every((node) => node.orphan === "no-uplink" && node.uplink === null)).toBe(true);
		}
	});

	test("a root switch with no known uplink port is not read: its child stays an orphan too (accepted)", () => {
		const devices = [
			device(SWITCH_A, "A-root", "usw", "US8P150", withPorts(port(2, true, mac(SWITCH_B)))),
			device(SWITCH_B, "B-child", "usw", "US8P150", withPorts(port(8, true, mac(SWITCH_A), { is_uplink: true })))
		];
		for (const rows of [devices, [...devices].reverse()]) {
			const tree = build(rows);
			expect(find(tree, SWITCH_B)).toMatchObject({ orphan: "no-uplink", uplink: null });
			expect(find(tree, SWITCH_A)).toMatchObject({ orphan: "no-uplink", uplink: null });
		}
	});

	test("a longer chain of switches that list each other in a ring all stay orphans", () => {
		const devices = [
			device(SWITCH_A, "Switch A", "usw", "US8P150", withPorts(port(1, true, mac(SWITCH_B)))),
			device(SWITCH_B, "Switch B", "usw", "US8P150", withPorts(port(1, true, mac(0x13)))),
			device(0x13, "Switch C", "usw", "US8P150", withPorts(port(1, true, mac(SWITCH_A))))
		];
		const tree = build(devices);
		expect(tree.loops).toEqual([]);
		expect(tree.orphans).toHaveLength(3);
		expect(tree.summary.devices).toBe(3);
	});

	test("a loop already in the field-placed links is reported as before and does not stop a device being placed under it", () => {
		const devices = [
			device(SWITCH_A, "Switch A", "usw", "US8P150", { ...wire(SWITCH_B, 1, 1), ...withPorts(port(3, true, mac(0x13))) }),
			device(SWITCH_B, "Switch B", "usw", "US8P150", wire(SWITCH_A, 1, 1)),
			device(0x13, "Switch C", "usw", "US8P150", withPorts(port(1, true, mac(SWITCH_A))))
		];
		const tree = build(devices);
		expect(find(tree, 0x13).uplink).toMatchObject({ mac: mac(SWITCH_A), port: 3 });
		expect(tree.loops).toHaveLength(1);
	});

	test("an uplink port lists the other switch's MAC, and a switch that already has an uplink is not moved", () => {
		const devices = [
			gateway(),
			device(SWITCH_A, "Switch A", "usw", "US8P150", {
				...wire(GATEWAY, 1, 8),
				...withPorts(port(8, true, mac(GATEWAY)), port(2, true, mac(SWITCH_B)))
			}),
			device(SWITCH_B, "Switch B", "usw", "US8P150", { ...wire(SWITCH_A, 2, 8), ...withPorts(port(8, true, mac(SWITCH_A))) })
		];
		const tree = build(devices);
		expect(find(tree, SWITCH_B).uplink).toMatchObject({ mac: mac(SWITCH_A), port: 2, source: "uplink" });
		expect(find(tree, SWITCH_A).uplink).toMatchObject({ mac: mac(GATEWAY), port: 1, source: "uplink" });
		expect(tree.orphans).toEqual([]);
	});

	test("a gateway stays a root even when a switch lists it", () => {
		const devices = [
			gateway(),
			device(SWITCH_A, "Switch A", "usw", "US8P150", { ...wire(GATEWAY, 1, 8), ...withPorts(port(8, true, mac(GATEWAY))) })
		];
		const tree = build(devices);
		expect(tree.roots.map((node) => node.mac)).toEqual([mac(GATEWAY)]);
		expect(find(tree, GATEWAY).uplink).toBeNull();
	});
});

describe("characterization: a site every uplink field places is unchanged", () => {
	test("the tree is the same with and without last_connection on the switch ports", () => {
		const base = [
			gateway(),
			device(SWITCH_A, "Switch A", "usw", "US8P150", { ...wire(GATEWAY, 1, 8), ...withPorts(port(8, true), port(2, true)) }),
			device(SWITCH_B, "Switch B", "usw", "US8P150", { ...wire(SWITCH_A, 3, 8), ...withPorts(port(8, true)) }),
			device(0x30, "AP", "uap", "U7PG2", wire(SWITCH_B, 4, 0))
		];
		const stripped = build(
			base,
			[camera(0x21)].map((row) => ({ ...row, sw_mac: mac(SWITCH_A), sw_port: 2 }))
		);
		const noisy = base.map((row) =>
			row.port_table
				? {
						...row,
						port_table: row.port_table.map((entry) => ({
							...entry,
							last_connection: { mac: mac(row.mac === mac(SWITCH_A) ? 0x30 : GATEWAY) }
						}))
					}
				: row
		);
		const withLast = build(
			noisy,
			[camera(0x21)].map((row) => ({ ...row, sw_mac: mac(SWITCH_A), sw_port: 2 }))
		);
		const strip = (tree) => JSON.parse(JSON.stringify(tree));
		expect(strip(withLast)).toEqual(strip(stripped));
	});
});

describe("topology: a switch's port table is read only when its trunks can be told apart (CLDMV/lib-unifi#35)", () => {
	const C = 0x13;
	const sw = (n, name, extra) => device(n, name, "usw", "US8P150", extra);
	/** GW - A - B - C. `mode`: "full" gives every uplink its ports, "noport" only names the parent, "nouplink" gives no uplink field at all. */
	const chain = (a, b, c, mode) => {
		const link = (parent, remote, own) =>
			mode === "full" ? wire(parent, remote, own) : mode === "noport" ? { uplink: { type: "wire", uplink_mac: mac(parent) } } : {};
		return [
			gateway(),
			sw(SWITCH_A, "A", { ...link(GATEWAY, 1, 8), ...withPorts(...a) }),
			sw(SWITCH_B, "B", { ...link(SWITCH_A, 2, 8), ...withPorts(...b) }),
			sw(C, "C", { ...link(SWITCH_B, 2, 8), ...withPorts(...c) })
		];
	};
	const where = (devices) => {
		const tree = build(devices, [camera(CAMERA)]);
		const node = find(tree, CAMERA);
		expect(build([...devices].reverse(), [camera(CAMERA)])).toEqual(tree);
		return node.uplink
			? `${node.uplink.mac === mac(C) ? "C" : node.uplink.mac === mac(SWITCH_B) ? "B" : "A"} p${node.uplink.port}`
			: `orphan ${node.orphan}`;
	};
	const cases = {
		"the camera is on C p5 and every trunk lists it": [
			[port(2, true, mac(CAMERA))],
			[port(2, true, mac(CAMERA)), port(8, true, mac(SWITCH_A))],
			[port(5, true, mac(CAMERA)), port(8, true, mac(SWITCH_B))]
		],
		"only A's trunk to B lists it (it is not on C)": [
			[port(2, true, mac(CAMERA))],
			[port(2, true), port(8, true, mac(SWITCH_A))],
			[port(5, true), port(8, true)]
		],
		"only C's uplink port lists it (it is on A)": [
			[port(2, true), port(3, true)],
			[port(2, true), port(8, true)],
			[port(8, true, mac(CAMERA))]
		],
		"a real access port on C is down, A's trunk lists it up": [[port(2, true, mac(CAMERA))], [port(8, true)], [port(5, false, mac(CAMERA))]]
	};

	test.each([
		["full", "the camera is on C p5 and every trunk lists it", "C p5"],
		["full", "only A's trunk to B lists it (it is not on C)", "orphan no-uplink"],
		["full", "only C's uplink port lists it (it is on A)", "orphan no-uplink"],
		["full", "a real access port on C is down, A's trunk lists it up", "C p5"]
	])("with every uplink port known (%s): %s -> %s", (mode, name, expected) => {
		expect(where(chain(...cases[name], mode))).toBe(expected);
	});

	test.each(["noport", "nouplink"])("with no uplink port numbers (%s) no table is read, whichever way the camera sits", (mode) => {
		for (const name of Object.keys(cases)) expect([name, where(chain(...cases[name], mode))]).toEqual([name, "orphan no-uplink"]);
	});

	test("a one-sided table where B and C's uplink ports list their parent places nothing, in every mode", () => {
		for (const mode of ["full", "noport", "nouplink"]) {
			const devices = chain([port(2, true)], [port(8, true, mac(SWITCH_A))], [port(8, true, mac(SWITCH_B))], mode);
			const sources = flat(build(devices)).map((node) => node.uplink?.source);
			expect(sources).not.toContain("port_table.last_connection");
		}
	});

	test("a switch with a port flagged is_uplink is read even with no known uplink port number", () => {
		const devices = [
			gateway(),
			sw(C, "C", {
				uplink: { type: "wire", uplink_mac: mac(GATEWAY) },
				...withPorts(port(8, true, mac(SWITCH_B), { is_uplink: true }), port(5, true, mac(CAMERA)))
			})
		];
		expect(find(build(devices, [camera(CAMERA)]), CAMERA).uplink).toMatchObject({ mac: mac(C), port: 5 });
	});

	test("a switch that a child switch hangs from on a port nobody reported is left out, even when its own uplink port is known", () => {
		const devices = [
			gateway(),
			sw(SWITCH_A, "A", { ...wire(GATEWAY, 1, 8), ...withPorts(port(3, true, mac(CAMERA))) }),
			sw(SWITCH_B, "B", { uplink: { type: "wire", uplink_mac: mac(SWITCH_A) } })
		];
		expect(find(build(devices, [camera(CAMERA)]), CAMERA).orphan).toBe("no-uplink");
		// the same switch is read once the child's port is known
		devices[2] = sw(SWITCH_B, "B", wire(SWITCH_A, 2, 8));
		expect(find(build(devices, [camera(CAMERA)]), CAMERA).uplink).toMatchObject({ mac: mac(SWITCH_A), port: 3 });
	});
});

describe("topology: a switch the tree could not place keeps the second pass honest (CLDMV/lib-unifi#35)", () => {
	const C = 0x13;
	const Z = 0x14;
	const sw = (n, name, extra) => device(n, name, "usw", "US8P150", extra);
	/** Row orders: as given, reversed, and a few fixed shuffles. */
	const orders = (rows) => {
		const out = [rows, [...rows].reverse()];
		let seed = 12345;
		for (let i = 0; i < 6; i++) {
			const copy = [...rows];
			for (let j = copy.length - 1; j > 0; j--) {
				seed = (seed * 1103515245 + 12345) % 2147483648;
				const k = seed % (j + 1);
				[copy[j], copy[k]] = [copy[k], copy[j]];
			}
			out.push(copy);
		}
		return out;
	};
	/** Builds the site in every row order, checks the tree never changes, and returns where the camera sits. */
	const where = (devices, clients = [camera(CAMERA)]) => {
		const first = build(devices, clients);
		for (const rows of orders(devices)) expect(build(rows, clients)).toEqual(first);
		const node = find(first, CAMERA);
		const parent = node.uplink ? flat(first).find((candidate) => candidate.mac === node.uplink.mac) : null;
		return node.uplink ? `${parent.name} p${node.uplink.port}` : `orphan ${node.orphan}`;
	};
	/** A: a known uplink, its port 2 lists the camera (really on C, which hangs from that port). */
	const coreA = (...extra) =>
		sw(SWITCH_A, "A", { ...wire(GATEWAY, 1, 8), ...withPorts(port(2, true, mac(CAMERA)), port(8, true), ...extra) });

	describe.each([
		["has no uplink fields", () => sw(C, "C", {})],
		[
			"names a parent that is not in the rows",
			() => sw(C, "C", { uplink: { type: "wire", uplink_mac: mac(0xee), uplink_remote_port: 2, port_idx: 8 } })
		]
	])("C %s", (_label, makeC) => {
		test.each([
			["and C's port 5 lists the camera too", true],
			["and C lists nothing", false]
		])("%s: the camera stays an orphan, never on A's trunk port 2", (_name, listed) => {
			const c = makeC();
			c.port_table = listed ? [port(5, true, mac(CAMERA)), port(8, true, mac(SWITCH_A), { is_uplink: true })] : [port(5, true)];
			expect(where([gateway(), coreA(), c])).toBe("orphan no-uplink");
		});
	});

	test("a switch placed from A's table in the first pass can be read in the second", () => {
		// A's port 2 lists C (C has no uplink fields); C's own uplink port is flagged, so its port 5 is an access port.
		const devices = [
			gateway(),
			sw(SWITCH_A, "A", { ...wire(GATEWAY, 1, 8), ...withPorts(port(2, true, mac(C)), port(8, true)) }),
			sw(C, "C", withPorts(port(8, true, mac(SWITCH_A), { is_uplink: true }), port(5, true, mac(CAMERA))))
		];
		expect(find(build(devices, [camera(CAMERA)]), C).uplink).toMatchObject({
			mac: mac(SWITCH_A),
			port: 2,
			source: "port_table.last_connection"
		});
		expect(where(devices)).toBe("C p5");
	});

	test("a switch placed in the first pass whose own port cannot be told apart is conflicting evidence, not a place", () => {
		// C is placed on A's port 2, but nothing says which of C's ports is its uplink: its port 5 lists the camera, and so does A's port 3.
		const devices = [
			gateway(),
			sw(SWITCH_A, "A", { ...wire(GATEWAY, 1, 8), ...withPorts(port(2, true, mac(C)), port(3, true, mac(CAMERA)), port(8, true)) }),
			sw(C, "C", withPorts(port(5, true, mac(CAMERA))))
		];
		expect(find(build(devices, [camera(CAMERA)]), C).uplink).toMatchObject({ mac: mac(SWITCH_A), port: 2 });
		expect(where(devices)).toBe("orphan no-uplink");
	});

	test("an untrusted switch listing the camera on a port not known to be its uplink leaves it an orphan", () => {
		const devices = [
			gateway(),
			sw(SWITCH_A, "A", { ...wire(GATEWAY, 1, 8), ...withPorts(port(3, true, mac(CAMERA)), port(8, true)) }),
			// no known uplink port: its table is not read, but it still lists the camera
			sw(SWITCH_B, "B", {
				...wire(SWITCH_A, 4, 8),
				...{ uplink: { type: "wire", uplink_mac: mac(SWITCH_A), uplink_remote_port: 4 } },
				...withPorts(port(6, true, mac(CAMERA)))
			})
		];
		expect(where(devices)).toBe("orphan no-uplink");
		// the same listing on the port that is B's known uplink port is not a conflict
		devices[2] = sw(SWITCH_B, "B", {
			uplink: { type: "wire", uplink_mac: mac(SWITCH_A), uplink_remote_port: 4 },
			...withPorts(port(6, true, mac(CAMERA), { is_uplink: true }))
		});
		expect(where(devices)).toBe("A p3");
	});

	test("a switch still unplaced after the first pass blocks the second pass", () => {
		const base = [gateway(), sw(SWITCH_A, "A", { ...wire(GATEWAY, 1, 8), ...withPorts(port(3, true, mac(CAMERA)), port(8, true)) })];
		expect(where(base)).toBe("A p3");
		expect(where([...base, sw(Z, "Z", {})])).toBe("orphan no-uplink");
		expect(where([...base, sw(Z, "Z", { uplink: { type: "wire", uplink_mac: mac(0xee) } })])).toBe("orphan no-uplink");
	});

	test("when a switch stays unplaced, the first pass's placements are undone too (gateway, A, B, C; B and C have no uplink fields)", () => {
		// A's port 2 is the trunk to B, and it last saw C. B is nowhere in any table, so the tree cannot tell that port 2 is a trunk.
		const site = (lastSeen) => [
			gateway(),
			sw(SWITCH_A, "A", { ...wire(GATEWAY, 1, 8), ...withPorts(port(2, true, lastSeen), port(8, true)) }),
			sw(SWITCH_B, "B", withPorts(port(8, true, mac(SWITCH_A), { is_uplink: true }))),
			sw(C, "C", withPorts(port(8, true, mac(SWITCH_B), { is_uplink: true })))
		];
		const devices = site(mac(C));
		// the tree is exactly the one the same rows give when A's port 2 lists nothing: the same orphan reasons, no uplink, nothing left in A's ports or children
		const without = build(site(null));
		for (const rows of orders(devices)) {
			const tree = build(rows);
			expect(tree).toEqual(without);
			const a = find(tree, SWITCH_A);
			expect(a.children).toEqual([]);
			expect(a.ports.find((entry) => entry.idx === 2).devices).toEqual([]);
			for (const n of [SWITCH_B, C]) expect(find(tree, n)).toMatchObject({ orphan: "no-uplink", uplink: null, children: [] });
			expect(tree.orphans.map((node) => node.mac).sort()).toEqual([mac(SWITCH_B), mac(C)].sort());
		}
	});

	test("the one root switch of a site with no gateway does not block it, a second one does", () => {
		const root = sw(SWITCH_A, "A", withPorts(port(3, true, mac(CAMERA)), port(8, true, mac(0xee), { is_uplink: true })));
		expect(where([root])).toBe("A p3");
		expect(where([root, sw(Z, "Z", {})])).toBe("orphan no-uplink");
		expect(where([gateway(), root])).toBe("orphan no-uplink");
	});

	test("every port a placed device hangs from is a trunk, an AP's included (its port lists wireless clients)", () => {
		const apHung = (remote) =>
			device(0x30, "AP", "uap", "U7PG2", {
				uplink: { type: "wire", uplink_mac: mac(SWITCH_A), ...(remote ? { uplink_remote_port: remote } : {}) }
			});
		const a = (...ports) => sw(SWITCH_A, "A", { ...wire(GATEWAY, 1, 8), ...withPorts(...ports, port(8, true)) });
		expect(where([gateway(), a(port(4, true, mac(CAMERA))), apHung(4)])).toBe("orphan no-uplink");
		expect(where([gateway(), a(port(5, true, mac(CAMERA))), apHung(4)])).toBe("A p5");
		// an AP hung on a port nobody reported: A's trunks cannot be told apart, so A's table is not read
		expect(where([gateway(), a(port(5, true, mac(CAMERA))), apHung(null)])).toBe("orphan no-uplink");
	});
});
