/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/topology/build.mjs
 *	@Date: 2026-12-09T16:27:40-08:00 (1796862460)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T17:18:08-08:00 (1796865488)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The pure part of `topology.build`: rows in, a plain data tree out.
 * Nothing here reads or writes the controller.
 *
 * Input is device rows, client rows and networks, from either lane (a legacy
 * `stat/device` / `stat/sta` row, an Integration API device detail / clients row, or a
 * hand-built one). The result is
 * ```js
 * {
 *   version: 1,
 *   sources: { devices, clients, networks },   // "legacy" | "official" | "injected" | "unavailable"
 *   roots: [Node],                             // one tree per gateway
 *   orphans: [Node],                           // a device whose uplink cannot be resolved (`orphan`: "no-uplink" | "uplink-unknown" | "loop" | "detail-unavailable"); what hangs off it stays below it
 *   loops: [{ macs }],                         // every uplink cycle, members sorted; each member is cut and listed as an orphan
 *   unattachedClients: [{ mac, name, ip, type, reason, parent }],   // reason: "no-attachment" | "unknown-parent"
 *   networks: [{ id, name, vlan, cidr }],
 *   unavailable: [string],                     // what the serving lane cannot say
 *   summary: { devices, clients, roots, orphans, loops, unattachedClients, skippedRows, detailFailures }
 * }
 * Node = { id, mac, name, kind, model, ip, online, network, uplink, ports, clients, children }, plus `orphan` on an orphan and
 * `detail: "unavailable"` on a device whose official detail read failed (a gateway stays a root and carries only this)
 * uplink = { id, mac, port, localPort, type: "wired"|"wireless"|"mesh"|"unknown", source } | null
 * ports = [{ idx, name, up, isUplink, devices: [mac], clients: [mac] }]
 * ```
 * `uplink.port` is the port on the PARENT; `localPort` is the device's own. `source` names the field the parent came
 * from, so a weaker field is never mistaken for a documented one.
 */

import { ValidationError } from "../errors.mjs";
import { isIpv4, normalizeMac } from "../normalize/client.mjs";
import { classifyDevice } from "../devices/classify.mjs";
import { mergeRows } from "../devices/ip-plan.mjs";
import { readDevice } from "../devices/row.mjs";

export const TOPOLOGY_VERSION = 1;
const KIND_RANK = ["gateway", "switch", "ap", "nvr", "camera", "other", "unknown"];
const OPTION_KEYS = new Set(["rows", "lane"]);
const ROW_KEYS = new Set(["devices", "clients", "networks"]);

const badOptions = (message) => new ValidationError("VALIDATION_TOPOLOGY_OPTIONS", `topology.build options: ${message}`);

/**
 * Checks the options.
 * @param {unknown} options
 * @returns {{ rows: { devices?: object[], clients?: object[], networks?: object[] }, lane: "legacy"|"official"|null }}
 * @throws {ValidationError} VALIDATION_TOPOLOGY_OPTIONS
 */
export function readTopologyOptions(options) {
	const given = options ?? {};
	if (typeof given !== "object" || Array.isArray(given)) throw badOptions("must be an object");
	for (const key of Object.keys(given)) if (!OPTION_KEYS.has(key)) throw badOptions(`${key} is not a known option`);
	const { rows = {}, lane = null } = given;
	if (lane !== null && lane !== "legacy" && lane !== "official") throw badOptions('lane must be "legacy" or "official"');
	if (!rows || typeof rows !== "object" || Array.isArray(rows)) throw badOptions("rows must be an object");
	for (const key of Object.keys(rows)) {
		if (!ROW_KEYS.has(key)) throw badOptions(`rows.${key} is not a known member (devices, clients, networks)`);
		const list = rows[key];
		if (list !== undefined && (!Array.isArray(list) || list.some((row) => !row || typeof row !== "object" || Array.isArray(row)))) {
			throw badOptions(`rows.${key} must be an array of objects`);
		}
	}
	return { rows: { ...rows }, lane };
}

/** Code-unit string order (not locale order), so the result never depends on the host's locale. */
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** Null sorts last. */
const compareNullable = (a, b) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : compare(a, b));

function text(value) {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

const isPort = (value) => Number.isInteger(value) && value >= 0;

/** An IPv4 address as a number, or null. */
function ipToNumber(ip) {
	if (!isIpv4(ip)) return null;
	return ip
		.trim()
		.split(".")
		.map(Number)
		.reduce((total, octet) => total * 256 + octet, 0);
}

/**
 * Reads `a.b.c.d/n`. Every octet is checked (0-255) and the prefix must be 0-32; anything else matches nothing.
 * @param {unknown} cidr
 * @returns {{ network: number, mask: number, prefix: number }|null}
 */
function parseCidr(cidr) {
	if (typeof cidr !== "string") return null;
	const match = /^([\d.]+)\/(\d{1,2})$/.exec(cidr.trim());
	if (!match) return null;
	const base = ipToNumber(match[1]);
	const prefix = Number(match[2]);
	if (base === null || prefix > 32) return null;
	const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
	return { network: (base & mask) >>> 0, mask, prefix };
}

/** Network rows as `{ id, name, vlan, cidr }`, ordered by name then id. */
function readNetworks(rows) {
	return rows
		.map((row) => ({
			id: text(row.id),
			name: text(row.name),
			vlan: Number.isInteger(row.vlan) ? row.vlan : null,
			cidr: text(row.cidr)
		}))
		.sort((a, b) => compareNullable(a.name, b.name) || compareNullable(a.id, b.id));
}

/**
 * Places an address on a network: the most specific subnet that holds it (a /24 beats a /16 beats a /0).
 * @param {{ id: string|null, name: string|null, vlan: number|null, cidr: string|null, parsed?: object }[]} networks
 * @param {string|null} ip
 * @returns {{ id: string|null, name: string|null, vlan: number|null }|null}
 */
function networkByAddress(networks, ip) {
	const address = ip === null ? null : ipToNumber(ip);
	if (address === null) return null;
	let best = null;
	for (const network of networks) {
		const parsed = network.parsed;
		if (!parsed || (address & parsed.mask) >>> 0 !== parsed.network) continue;
		if (best === null || parsed.prefix > best.parsed.prefix) best = network;
	}
	return best ? { id: best.id, name: best.name, vlan: best.vlan } : null;
}

/** A client's network: its own `network_id` first, then its address. */
function placeNetwork(networks, networkId, ip) {
	if (networkId) {
		const known = networks.find((network) => network.id === networkId);
		if (known) return { id: known.id, name: known.name, vlan: known.vlan };
	}
	return networkByAddress(networks, ip);
}

/** `wire`/`wired`/`ethernet` -> wired, `wireless` -> wireless, anything else (or nothing) -> unknown. */
function linkType(value) {
	const lowered = typeof value === "string" ? value.trim().toLowerCase() : "";
	if (lowered === "wire" || lowered === "wired" || lowered === "ethernet") return "wired";
	if (lowered === "wireless") return "wireless";
	return "unknown";
}

/**
 * The parent a device row names, from the first field that names one: the official `uplink.deviceId`, then the
 * legacy fields in order of how well they are documented: the current `uplink.uplink_mac`, then `last_uplink` (the previous uplink,
 * which may be stale; used only when nothing current is reported). `ptp_ap_mac`, `ptmp_ap_mac`, a device-level `uplink_mac`,
 * `switch_mac` and `gateway_mac` are not in the community clients' typings; they come after the documented fields, as UNVERIFIED fallbacks.
 * @param {object} row
 * @returns {{ ref: { mac?: string, id?: string }, port: number|null, localPort: number|null, type: string, source: string }|null}
 */
function deviceParent(row) {
	const uplink = row.uplink && typeof row.uplink === "object" ? row.uplink : {};
	const last = row.last_uplink && typeof row.last_uplink === "object" ? row.last_uplink : {};
	const deviceId = text(uplink.deviceId);
	if (deviceId) return { ref: { id: deviceId }, port: null, localPort: null, type: "unknown", source: "uplink.deviceId" };
	const candidates = [
		["uplink", uplink.uplink_mac, uplink, uplink.uplink_remote_port, uplink.port_idx],
		["last_uplink", last.uplink_mac, last, last.uplink_remote_port, last.port_idx],
		["uplink.ptp_ap_mac", uplink.ptp_ap_mac, uplink, null, uplink.port_idx],
		["uplink.ptmp_ap_mac", uplink.ptmp_ap_mac, uplink, null, uplink.port_idx],
		["uplink_mac", row.uplink_mac, {}, null, null],
		["switch_mac", row.switch_mac, {}, null, null],
		["gateway_mac", row.gateway_mac, {}, null, null]
	];
	for (const [source, value, link, remote, own] of candidates) {
		const mac = normalizeMac(typeof value === "string" ? value : "");
		if (!mac) continue;
		const type = linkType(link.type);
		return {
			ref: { mac },
			port: type === "wireless" || !isPort(remote) ? null : remote,
			localPort: isPort(own) ? own : null,
			type,
			source
		};
	}
	return null;
}

/**
 * Where a client row says it is attached: wired -> `sw_mac` + `sw_port`, wireless -> `ap_mac` + `essid` (legacy), or the
 * official `uplinkDeviceId` (UNVERIFIED: read when present). The type is the field used, else `is_wired` / `isWired` / `type`.
 * @param {object} row
 * @returns {{ ref: { mac?: string, id?: string }|null, type: "wired"|"wireless"|"unknown", port: number|null, ssid: string|null, source: string }}
 */
function clientAttachment(row) {
	let declared = "unknown";
	if (row.is_wired === true || row.isWired === true) declared = "wired";
	else if (row.is_wired === false || row.isWired === false) declared = "wireless";
	else if (typeof row.type === "string" && /^(wired|wireless)$/i.test(row.type.trim())) declared = linkType(row.type);
	const swMac = normalizeMac(typeof row.sw_mac === "string" ? row.sw_mac : "");
	const apMac = normalizeMac(typeof row.ap_mac === "string" ? row.ap_mac : "");
	const deviceId = text(row.uplinkDeviceId);
	const wiredFirst = declared !== "wireless";
	const used = wiredFirst ? (swMac ? "wired" : apMac ? "wireless" : null) : apMac ? "wireless" : swMac ? "wired" : null;
	// What the controller says about the link (`is_wired`) stays; the field used only decides the type when nothing declares it.
	const type = declared !== "unknown" ? declared : (used ?? "unknown");
	const ssid = type === "wireless" ? text(row.essid) : null;
	if (used === "wired")
		return { ref: { mac: swMac }, type, port: type === "wired" && isPort(row.sw_port) ? row.sw_port : null, ssid, source: "sw_mac" };
	if (used === "wireless") return { ref: { mac: apMac }, type, port: null, ssid, source: "ap_mac" };
	return { ref: deviceId ? { id: deviceId } : null, type, port: null, ssid, source: "uplinkDeviceId" };
}

/** The ports a device row lists: legacy `port_table`, official `interfaces.ports`. */
function readPorts(row) {
	const ports = new Map();
	const add = (idx, name, up, isUplink) => {
		if (isPort(idx) && !ports.has(idx)) ports.set(idx, { idx, name, up, isUplink, devices: [], clients: [] });
	};
	if (Array.isArray(row.port_table)) {
		for (const port of row.port_table) {
			if (port && typeof port === "object")
				add(port.port_idx, text(port.name), typeof port.up === "boolean" ? port.up : null, port.is_uplink === true);
		}
	}
	const official = row.interfaces && typeof row.interfaces === "object" && !Array.isArray(row.interfaces) ? row.interfaces.ports : null;
	if (Array.isArray(official)) {
		for (const port of official) {
			if (!port || typeof port !== "object") continue;
			add(port.idx, null, port.state === "LINK_UP" ? true : port.state === "LINK_DOWN" ? false : null, false);
		}
	}
	return ports;
}

/** Whether the device is up: legacy `state` 1, official `ONLINE`; null when the row does not say. */
function readOnline(row) {
	if (typeof row.state === "number") return row.state === 1;
	if (typeof row.state === "string") return row.state.toUpperCase() === "ONLINE";
	return null;
}

const ensurePort = (node, idx) => {
	let port = node.portMap.get(idx);
	if (!port) {
		port = { idx, name: null, up: null, isUplink: false, devices: [], clients: [] };
		node.portMap.set(idx, port);
	}
	return port;
};

/** Builds a working node from a device row (or a camera / recorder client row). */
function makeNode(row, kind, parent) {
	const fields = readDevice(row);
	return {
		id: fields.id,
		mac: fields.mac,
		name: fields.name,
		kind,
		model: fields.model,
		ip: fields.ip,
		online: readOnline(row),
		network: null,
		uplink: null,
		portMap: readPorts(row),
		clients: [],
		children: [],
		parent
	};
}

const compareNodes = (a, b) =>
	KIND_RANK.indexOf(a.kind) - KIND_RANK.indexOf(b.kind) ||
	compareNullable(a.name, b.name) ||
	compareNullable(a.mac, b.mac) ||
	compareNullable(a.id, b.id);

/** The plain-data form of one node, its children given already finished. */
function plain(node, children) {
	return {
		id: node.id,
		mac: node.mac,
		name: node.name,
		kind: node.kind,
		model: node.model,
		ip: node.ip,
		online: node.online,
		network: node.network,
		uplink: node.uplink,
		...(node.orphan ? { orphan: node.orphan } : {}),
		...(node.detail ? { detail: node.detail } : {}),
		ports: [...node.portMap.values()]
			.sort((a, b) => a.idx - b.idx)
			.map((port) => ({ ...port, devices: [...port.devices].sort(compare), clients: [...port.clients].sort(compare) })),
		clients: [...node.clients].sort((a, b) => compareNullable(a.mac, b.mac)),
		children
	};
}

/**
 * Turns a working tree into plain data without recursing, so a chain of any depth finishes: every node is collected top-down,
 * then built bottom-up (a child always comes after its parent in the collected order). The tree has no cycles: loops are cut first.
 * @param {object} top
 * @returns {object}
 */
function finish(top) {
	const order = [];
	const stack = [top];
	while (stack.length > 0) {
		const node = stack.pop();
		order.push(node);
		for (const child of node.children) stack.push(child);
	}
	const done = new Map();
	for (let index = order.length - 1; index >= 0; index--) {
		const node = order[index];
		const children = [...node.children].sort(compareNodes).map((child) => done.get(child));
		done.set(node, plain(node, children));
	}
	return done.get(top);
}

/** Row order for choosing between rows that share a MAC: lowest id, then name, then the whole row as text. */
function compareRows(a, b) {
	const x = readDevice(a);
	const y = readDevice(b);
	const asJson = (row) => {
		try {
			return JSON.stringify(row) ?? "";
		} catch {
			return ""; // a row that is not JSON (a cycle, a BigInt) keeps its input order
		}
	};
	const whole = compare(asJson(a), asJson(b));
	return compareNullable(x.id, y.id) || compareNullable(x.name, y.name) || whole;
}

/**
 * Builds the topology.
 * @param {{ devices: object[], clients: object[], networks: object[], sources: object, detailFailed?: string[] }} input
 *   `detailFailed` are the ids of devices whose detail read failed (official lane): they stay as orphans, `detail-unavailable`
 * @returns {object} the tree (see the file overview)
 */
export function buildTopology({ devices: deviceInput, clients: clientInput, networks, sources, detailFailed = [] }) {
	// Rows that share a MAC are chosen between by lowest id, never by the order they arrived in.
	const devices = [...deviceInput].sort(compareRows);
	const clients = [...clientInput].sort(compareRows);
	const failed = new Set(detailFailed);
	const nets = readNetworks(networks).map((network) => ({ ...network, parsed: parseCidr(network.cidr) }));
	let skipped = 0;

	// Device nodes first (the device row wins a MAC), then the client rows no device has: cameras and recorders are nodes, the rest are clients.
	const nodes = [];
	const byMac = new Map();
	const byId = new Map();
	const sourceRows = new Map();
	const register = (node, row) => {
		if (node.mac === null && node.id === null) {
			skipped++;
			return;
		}
		if ((node.mac && byMac.has(node.mac)) || (node.id && byId.has(node.id))) {
			skipped++;
			return;
		}
		if (node.mac) byMac.set(node.mac, node);
		if (node.id) byId.set(node.id, node);
		sourceRows.set(node, row);
		nodes.push(node);
	};
	for (const row of devices) register(makeNode(row, classifyDevice(row).kind, null), row);

	const clientRows = [];
	const merged = mergeRows(devices, clients);
	for (const row of merged.slice(devices.length)) {
		const kind = classifyDevice(row).kind;
		if (kind === "camera" || kind === "nvr") register(makeNode(row, kind, null), row);
		else if (readDevice(row).mac) clientRows.push(row);
		else skipped++;
	}

	// Parents. A gateway is a root whatever its uplink says (its uplink is the WAN side).
	const deviceRows = new Set(devices);
	let detailMarked = 0;
	for (const node of [...nodes].sort(compareNodes)) {
		const row = sourceRows.get(node);
		if (node.id !== null && failed.has(node.id)) {
			node.detail = "unavailable";
			detailMarked++;
		}
		if (node.kind === "gateway") continue;
		if (node.id !== null && failed.has(node.id)) {
			node.orphan = "detail-unavailable";
			continue;
		}
		const isClientNode = !deviceRows.has(row);
		let found;
		if (isClientNode) {
			const attachment = clientAttachment(row);
			found = attachment.ref
				? { ref: attachment.ref, port: attachment.port, localPort: null, type: attachment.type, source: attachment.source }
				: null;
		} else found = deviceParent(row);
		if (!found) {
			node.orphan = "no-uplink";
			continue;
		}
		const target = found.ref.mac ? byMac.get(found.ref.mac) : byId.get(found.ref.id);
		node.uplink = {
			id: target?.id ?? found.ref.id ?? null,
			mac: found.ref.mac ?? target?.mac ?? null,
			port: found.port,
			localPort: found.localPort,
			type: found.type,
			source: found.source
		};
		if (!target) {
			node.orphan = "uplink-unknown";
			continue;
		}
		node.parent = target;
	}

	// Loops: follow each parent chain; a chain that meets itself is a cycle. Cut every member so the result is a tree.
	const loops = [];
	const state = new Map();
	for (const start of [...nodes].sort(compareNodes)) {
		const path = [];
		let current = start;
		while (current && !state.has(current)) {
			state.set(current, "walking");
			path.push(current);
			current = current.parent;
		}
		if (current && state.get(current) === "walking") {
			const cycle = path.slice(path.indexOf(current));
			loops.push({ macs: cycle.map((node) => node.mac ?? node.id).sort(compare) });
			for (const member of cycle) {
				member.orphan = "loop";
				member.parent = null;
			}
		}
		for (const node of path) state.set(node, "done");
	}
	loops.sort((a, b) => compare(a.macs[0], b.macs[0]));

	// Link children, settle the link type (an AP wirelessly linked to an AP is mesh), and place each node on a network.
	for (const node of nodes) {
		if (node.parent && node.uplink) {
			if (node.uplink.type === "wireless" && node.kind === "ap" && node.parent.kind === "ap") node.uplink.type = "mesh";
			node.parent.children.push(node);
			if (isPort(node.uplink.port)) ensurePort(node.parent, node.uplink.port).devices.push(node.mac ?? node.id);
		}
		node.network = networkByAddress(nets, node.ip);
	}

	// Clients.
	const unattached = [];
	for (const row of clientRows) {
		const fields = readDevice(row);
		const attachment = clientAttachment(row);
		const entry = {
			mac: fields.mac,
			name: fields.name,
			ip: fields.ip,
			type: attachment.type,
			port: attachment.port,
			ssid: attachment.ssid,
			network: placeNetwork(nets, text(row.network_id) ?? text(row.networkId), fields.ip)
		};
		const target = attachment.ref ? (attachment.ref.mac ? byMac.get(attachment.ref.mac) : byId.get(attachment.ref.id)) : null;
		if (!target) {
			unattached.push({
				mac: entry.mac,
				name: entry.name,
				ip: entry.ip,
				type: entry.type,
				reason: attachment.ref ? "unknown-parent" : "no-attachment",
				parent: attachment.ref?.mac ?? null
			});
			continue;
		}
		target.clients.push(entry);
		if (entry.type === "wired" && isPort(entry.port)) ensurePort(target, entry.port).clients.push(entry.mac);
	}
	unattached.sort((a, b) => compareNullable(a.mac, b.mac));

	const roots = nodes.filter((node) => node.kind === "gateway").sort(compareNodes);
	const orphans = nodes.filter((node) => node.orphan).sort(compareNodes);
	const unavailable = new Set();
	if (sources.devices === "official") {
		unavailable.add("uplinkPorts");
		unavailable.add("uplinkTypes");
	}
	if (detailMarked > 0) unavailable.add("deviceDetail");
	if (sources.clients === "official") {
		unavailable.add("clientPorts");
		unavailable.add("cameras");
	}
	for (const [name, source] of Object.entries(sources)) if (source === "unavailable") unavailable.add(name);

	const attachedClients = nodes.reduce((total, node) => total + node.clients.length, 0);
	return {
		version: TOPOLOGY_VERSION,
		sources: { ...sources },
		roots: roots.map(finish),
		orphans: orphans.map(finish),
		loops,
		unattachedClients: unattached,
		networks: nets.map(({ id, name, vlan, cidr }) => ({ id, name, vlan, cidr })),
		unavailable: [...unavailable].sort(compare),
		summary: {
			devices: nodes.length,
			clients: attachedClients + unattached.length,
			roots: roots.length,
			orphans: orphans.length,
			loops: loops.length,
			unattachedClients: unattached.length,
			skippedRows: skipped,
			detailFailures: detailMarked
		}
	};
}
