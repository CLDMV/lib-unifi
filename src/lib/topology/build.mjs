/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/topology/build.mjs
 *	@Date: 2026-12-09T16:27:40-08:00 (1796862460)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T23:15:05-08:00 (1797059705)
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
 * from, so a weaker field is never mistaken for a documented one. A device no uplink field places is looked up in the switches' port
 * tables (`source: "port_table.last_connection"`, UNVERIFIED: unifi-cli read it, no recording has shown it).
 */

import { ValidationError } from "../errors.mjs";
import { normalizeMac } from "../normalize/client.mjs";
import { networkByAddress, parseCidr } from "../normalize/network.mjs";
import { onlineAt } from "../enrich/rules.mjs";
import { classifyDevice } from "../devices/classify.mjs";
import { mergeRows } from "../devices/ip-plan.mjs";
import { readDevice, readIdentities } from "../devices/row.mjs";

export const TOPOLOGY_VERSION = 1;
/** How far ahead of the clock a device's `last_seen` may be (clock skew between the controller and this host) before it says nothing. */
const FUTURE_SEC = 600;
const KIND_RANK = ["gateway", "switch", "ap", "nvr", "camera", "other", "unknown"];
const OPTION_KEYS = new Set(["rows", "lane", "enrich"]);
const ROW_KEYS = new Set(["devices", "clients", "networks"]);

const badOptions = (message) => new ValidationError("VALIDATION_TOPOLOGY_OPTIONS", `topology.build options: ${message}`);

/**
 * Checks the options.
 * @param {unknown} options
 * @returns {{ rows: { devices?: object[], clients?: object[], networks?: object[] }, lane: "legacy"|"official"|null, enrich: boolean|undefined }}
 * @throws {ValidationError} VALIDATION_TOPOLOGY_OPTIONS, or VALIDATION_ENRICH_INVALID for an `enrich` that is not a boolean
 */
export function readTopologyOptions(options) {
	const given = options ?? {};
	if (typeof given !== "object" || Array.isArray(given)) throw badOptions("must be an object");
	for (const key of Object.keys(given)) if (!OPTION_KEYS.has(key)) throw badOptions(`${key} is not a known option`);
	const { rows = {}, lane = null, enrich } = given;
	if (enrich !== undefined && typeof enrich !== "boolean")
		throw new ValidationError("VALIDATION_ENRICH_INVALID", "enrich must be true or false");
	if (lane !== null && lane !== "legacy" && lane !== "official") throw badOptions('lane must be "legacy" or "official"');
	if (!rows || typeof rows !== "object" || Array.isArray(rows)) throw badOptions("rows must be an object");
	for (const key of Object.keys(rows)) {
		if (!ROW_KEYS.has(key)) throw badOptions(`rows.${key} is not a known member (devices, clients, networks)`);
		const list = rows[key];
		if (list !== undefined && (!Array.isArray(list) || list.some((row) => !row || typeof row !== "object" || Array.isArray(row)))) {
			throw badOptions(`rows.${key} must be an array of objects`);
		}
	}
	return { rows: { ...rows }, lane, enrich };
}

/** Code-unit string order (not locale order), so the result never depends on the host's locale. */
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** Null sorts last. */
const compareNullable = (a, b) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : compare(a, b));

function text(value) {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

const isPort = (value) => Number.isInteger(value) && value >= 0;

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

const macOf = (value) => normalizeMac(typeof value === "string" ? value : "");

/**
 * The `port_idx` of the row's `port_table` entry whose `ifname` is `ifname`, or null when none matches or two ports share it (a name
 * that does not single out one port is not a port). UNVERIFIED (unifi-cli; no recording yet).
 */
function ownPortByName(row, ifname) {
	const wanted = text(ifname);
	if (!wanted || !Array.isArray(row.port_table)) return null;
	const found = row.port_table.filter(
		(entry) => entry && typeof entry === "object" && isPort(entry.port_idx) && text(entry.ifname) === wanted
	);
	return found.length === 1 ? found[0].port_idx : null;
}

/**
 * The parent a device row names, from the first field that names one: the official `uplink.deviceId`, then the
 * legacy fields in order of how well they are documented: the current `uplink.uplink_mac`, then `last_uplink` (the previous uplink,
 * which may be stale; used only when nothing current is reported). `ptp_ap_mac`, `ptmp_ap_mac`, a device-level `uplink_mac`,
 * `switch_mac` and `gateway_mac` are not in the community clients' typings; they come after the documented fields, as UNVERIFIED fallbacks.
 * When the link has no `type` of its own and reports no valid `uplink_remote_port` (a port on the parent means a cable) it is wireless when
 * the uplink carries `ptp_ap_mac` or `ptmp_ap_mac` (UNVERIFIED, from unifi-cli; no recording yet). A device-level `uplink_mac` alone
 * stays `unknown`: it names a parent, not a medium. A recorded UniFi OS console states `uplink.type` on every device that has an uplink,
 * wired and wireless, and sends `uplink.uplink_mac` with both, so a parent's MAC says nothing about the medium. The device's own port is `port_idx`, else the `port_idx` of the one `port_table`
 * entry whose `ifname` is the uplink's `ifname`.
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
		let type = linkType(link.type);
		if (type === "unknown" && !isPort(remote) && (macOf(link.ptp_ap_mac) || macOf(link.ptmp_ap_mac))) type = "wireless";
		return {
			ref: { mac },
			port: type === "wireless" || !isPort(remote) ? null : remote,
			localPort: isPort(own) ? own : ownPortByName(row, link.ifname),
			type,
			source
		};
	}
	return null;
}

/**
 * Where a client row says it is attached: wired -> `sw_mac` + `sw_port`, wireless -> `ap_mac` + `essid` (legacy), or the
 * official `uplinkDeviceId` (a field of the Integration API's client rows). The type is the field used, else `is_wired`, `isWired` or `type`:
 * `isWired` and `networkId` are lib-unifi's own enriched client fields (what `clients.list()` answers, and so what a caller passing its
 * output as `rows.clients` hands in), not Integration API fields; the API's own `type` (`WIRED` / `WIRELESS`) is read after them.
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

/**
 * Every switch port that reports a device's MAC as its last connection: `port_table[].last_connection.mac` of each switch row.
 * UNVERIFIED (unifi-cli read it; no recording has shown `last_connection` on a current controller): it is read only for a device no
 * uplink field placed. A value that is not a MAC is skipped.
 * - A trusted switch (its own uplink port is known, and nothing hangs from it on a port nobody reported; see the caller) gives `options`,
 *   except for its trunk ports: the switch's own uplink port (`is_uplink`, or the port its own uplink names) and any port a placed device hangs
 *   from. A trunk port's last connection is whatever crossed it last, not the device that sits there.
 * - Any other switch cannot say which of its ports are trunks, so a MAC it lists on a port not known to be its uplink is `conflicts`:
 *   evidence that cannot be trusted but cannot be ignored either, so the device is not placed from anyone else's table.
 * @param {object[]} switches the switch nodes
 * @param {Map<object, object>} sourceRows node -> row
 * @param {Map<object, Set<number>>} trunks node -> the ports of it that are trunks
 * @param {(node: object) => boolean} trusted whether a switch's table can be read
 * @returns {{ options: Map<string, { node: object, port: number, up: boolean }[]>, conflicts: Set<string> }}
 */
function readPortSightings(switches, sourceRows, trunks, trusted) {
	const options = new Map();
	const conflicts = new Set();
	for (const node of switches) {
		const table = sourceRows.get(node)?.port_table;
		if (!Array.isArray(table)) continue;
		const readable = trusted(node);
		for (const entry of table) {
			if (!entry || typeof entry !== "object" || !isPort(entry.port_idx)) continue;
			const seen = normalizeMac(typeof entry.last_connection?.mac === "string" ? entry.last_connection.mac : "");
			if (!seen) continue;
			if (readable) {
				if (entry.is_uplink === true || trunks.get(node)?.has(entry.port_idx)) continue;
				if (!options.has(seen)) options.set(seen, []);
				options.get(seen).push({ node, port: entry.port_idx, up: entry.up === true });
			} else if (entry.is_uplink !== true && node.uplink?.localPort !== entry.port_idx) conflicts.add(seen);
		}
	}
	return { options, conflicts };
}

/** True when the row says it is not on a cable: `is_wired` / `isWired` false, or an uplink whose `type` is wireless. */
function declaresWireless(row) {
	if (row.is_wired === false || row.isWired === false) return true;
	const uplink = row.uplink && typeof row.uplink === "object" ? row.uplink : {};
	return linkType(uplink.type) === "wireless";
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

const ensurePort = (node, idx) => {
	let port = node.portMap.get(idx);
	if (!port) {
		port = { idx, name: null, up: null, isUplink: false, devices: [], clients: [] };
		node.portMap.set(idx, port);
	}
	return port;
};

/** Builds a working node from a device row (or a camera / recorder client row). */
function makeNode(row, kind, parent, fields, nowMs) {
	return {
		id: fields.id,
		mac: fields.mac,
		name: fields.name,
		kind,
		model: fields.model,
		ip: fields.ip,
		// `state`, then (only when the build has a clock) `last_seen`, `status`, the ucore state: the same order `devices.list` uses. A
		// `last_seen` more than FUTURE_SEC ahead of the clock is not a time the controller could have written, so it says nothing here.
		online: onlineAt(row, nowMs, { maxFutureSec: FUTURE_SEC }),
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
 *   `detailFailed` are the ids of devices whose detail read failed (official lane): they stay as orphans, `detail-unavailable`;
 *   `now` is the clock, a function returning milliseconds, read once per build: with it a device with no `state` is online when its
 *   `last_seen` is under 10 minutes old (UNVERIFIED, from unifi-cli; a `last_seen` more than 10 minutes ahead of the clock is ignored);
 *   without it `last_seen` is never read
 * @returns {object} the tree (see the file overview)
 */
export function buildTopology({ devices: deviceInput, clients: clientInput, networks, sources, detailFailed = [], now = null }) {
	// Rows that share a MAC are chosen between by lowest id, never by the order they arrived in.
	const devices = [...deviceInput].sort(compareRows);
	const clients = [...clientInput].sort(compareRows);
	const failed = new Set(detailFailed);
	// The clock is read once for the whole build, so every device is judged against the same instant.
	const nowMs = now ? now() : null;
	// Each row's identity, with a fallback MAC dropped when any other row has the same MAC: a row never takes another row's place.
	const identities = readIdentities([...devices, ...clients]);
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
	for (const row of devices) register(makeNode(row, classifyDevice(row, { fallbacks: true }).kind, null, identities.get(row), nowMs), row);

	const clientRows = [];
	const merged = mergeRows(devices, clients, (row) => identities.get(row).mac);
	for (const row of merged.slice(devices.length)) {
		const kind = classifyDevice(row, { fallbacks: true }).kind;
		if (kind === "camera" || kind === "nvr") register(makeNode(row, kind, null, identities.get(row), nowMs), row);
		else if (identities.get(row).mac) clientRows.push(row);
		else skipped++;
	}

	// Parents. A gateway is a root whatever its uplink says (its uplink is the WAN side).
	const deviceRows = new Set(devices);
	let detailMarked = 0;
	const unplaced = [];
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
			// No uplink field placed it: the switches' port tables get a say below, once every field-placed parent is set.
			unplaced.push(node);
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

	// A device no uplink field placed: the switch whose port table lists its MAC (UNVERIFIED, see readPortSightings). This runs after every
	// field-placed parent is set, so it only ever fills a gap: a node that has a parent (or an uplink of its own) is never moved. A row that
	// says it is wireless is not looked up (a stale cable record says nothing about it). Each device's choice is made on its own: the one
	// candidate switch port, else the one candidate that is up; two or more candidates with no single one up are not told apart (never by name
	// or order), and the device stays an orphan; a MAC an untrusted switch also lists leaves it an orphan too. The choices are applied
	// together, and a device whose choice would close a loop (with another choice or with a field-placed parent) is left an orphan along with
	// the rest of that loop, so the result never depends on row order.
	// Two passes. The switches go first, so that the port each placed switch hangs from becomes a trunk port for the second pass, which
	// places everything else. If a switch is still unplaced after the first pass (other than the one root of a site with no gateway), a trunk
	// somewhere in the tree is unknown, so nothing is placed from the tables: the first pass's placements are undone too.
	if (unplaced.length > 0) {
		const trunks = new Map();
		const trunk = (node, port) => {
			if (!trunks.has(node)) trunks.set(node, new Set());
			trunks.get(node).add(port);
		};
		// Every port a placed device hangs from is a trunk (an AP's port lists its wireless clients), and so is a switch's own uplink port.
		const markTrunks = () => {
			for (const node of nodes) {
				if (!node.parent || !node.uplink) continue;
				if (isPort(node.uplink.port)) trunk(node.parent, node.uplink.port);
				if (node.kind === "switch" && isPort(node.uplink.localPort)) trunk(node, node.uplink.localPort);
			}
		};
		// A switch's port table is read only when its trunks can be told from its access ports: the switch's own uplink port is known (a port
		// flagged `is_uplink`, or the `port_idx` of its own uplink), and nothing hangs from it on a port nobody reported.
		const knowsUplinkPort = (node) =>
			isPort(node.uplink?.localPort) ||
			(Array.isArray(sourceRows.get(node)?.port_table) &&
				sourceRows.get(node).port_table.some((entry) => entry?.is_uplink === true && isPort(entry.port_idx)));
		const switches = nodes.filter((node) => node.kind === "switch");
		const place = (targets) => {
			const hungOnUnknownPort = new Set(
				nodes.filter((node) => node.parent && node.uplink && !isPort(node.uplink.port)).map((node) => node.parent)
			);
			const sightings = readPortSightings(switches, sourceRows, trunks, (node) => knowsUplinkPort(node) && !hungOnUnknownPort.has(node));
			const chosen = new Map();
			for (const node of targets) {
				if (!node.mac || declaresWireless(sourceRows.get(node)) || sightings.conflicts.has(node.mac)) continue;
				const options = (sightings.options.get(node.mac) ?? []).filter((option) => option.node !== node);
				const pick =
					options.length === 1
						? options[0]
						: options.filter((option) => option.up).length === 1
							? options.find((option) => option.up)
							: null;
				if (pick) chosen.set(node, pick);
			}
			const parentOf = (node) => (chosen.has(node) ? chosen.get(node).node : node.parent);
			const looped = new Set();
			for (const node of chosen.keys()) {
				const seen = new Set();
				for (let above = parentOf(node); above && !seen.has(above); above = parentOf(above)) {
					if (above === node) {
						looped.add(node);
						break;
					}
					seen.add(above);
				}
			}
			for (const node of targets) {
				const pick = chosen.get(node);
				if (!pick || looped.has(node)) {
					node.orphan = "no-uplink";
					continue;
				}
				node.uplink = {
					id: pick.node.id,
					mac: pick.node.mac,
					port: pick.port,
					localPort: null,
					type: "wired",
					source: "port_table.last_connection"
				};
				node.parent = pick.node;
			}
		};
		markTrunks();
		place(unplaced.filter((node) => node.kind === "switch"));
		const loose = switches.filter((node) => !node.parent);
		const rootOnly = loose.length === 1 && !nodes.some((node) => node.kind === "gateway");
		const others = unplaced.filter((node) => node.kind !== "switch");
		if (loose.length > 0 && !rootOnly) {
			// A trunk somewhere is unknown, so what the first pass placed rests on it too: undo it, and leave every node as it was before the pass.
			for (const node of unplaced) {
				node.orphan = "no-uplink";
				node.uplink = null;
				node.parent = null;
			}
		} else {
			markTrunks();
			place(others);
		}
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
		const fields = identities.get(row);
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
