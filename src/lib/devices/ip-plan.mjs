/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/devices/ip-plan.mjs
 *	@Date: 2026-12-09T14:42:33-08:00 (1796856153)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T18:31:42-08:00 (1796869902)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { ValidationError } from "../errors.mjs";
import { canonicalIpv4, isIpv4, normalizeMac } from "../normalize/client.mjs";
import { classifyDevice } from "./classify.mjs";
import { targetIp } from "./rules.mjs";
import { readDevice } from "./row.mjs";
import { readVia } from "../ip-lane.mjs";

/**
 * @fileoverview The fixed-IP plan: the pure part of `devices.ip.plan` and the
 * validation `devices.ip.apply` runs on a plan it is handed. Nothing here reads
 * or writes the controller.
 *
 * A plan is
 * ```js
 * {
 *   version: 1,
 *   fixedKnown: true,            // false when the controller could not say what is reserved
 *   entries: [{
 *     id, mac, name, kind,       // the row's own id, MAC (lowercase colon form or null), name and classification
 *     ip,                        // its live address (or null)
 *     current,                   // the reserved fixed IP the controller holds for the MAC, or null
 *     target,                    // the address the naming rules give it, or null
 *     action,                    // "set" | "unchanged" | "skip"
 *     reason,                    // why (the reasons are listed on `devices.ip.plan`)
 *     rule,                      // the naming rule that answered (or the one that timed out), or null
 *     after,                     // set entries only: the MACs of the set entries that must be written first
 *     conflictsWith              // skip entries blocked by a conflict: the other MACs involved
 *   }],
 *   conflicts: [{ ip, macs, reason }],   // reason: "same-target" | "ip-in-use" | "cycle"
 *   summary: { set, unchanged, skip, total }
 * }
 * ```
 */

/** The device kinds `options.kinds` may name. */
export const DEVICE_KINDS = ["ap", "switch", "gateway", "camera", "nvr", "other", "unknown"];
const ACTIONS = new Set(["set", "unchanged", "skip"]);
const SET_REASONS = new Set(["changed", "not-reserved", "reservation-unknown"]);
const PLAN_KEYS = new Set(["rows", "offsets", "timeoutMs", "kinds", "skipNamePrefixes"]);
/** A canonical dotted quad: no leading zeros, no spaces. */
const CANONICAL_IPV4 = /^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/;
export const PLAN_VERSION = 1;
export const DEFAULT_BATCH_SIZE = 5;
export const MAX_BATCH_SIZE = 50;

const badOptions = (message) => new ValidationError("VALIDATION_PLAN_OPTIONS", `devices.ip.plan options: ${message}`);

/**
 * Checks the plan options (the rules and the target options are checked by the target step itself).
 * @param {object|null|undefined} options
 * @returns {{ rows: object[]|null, offsets: object|undefined, timeoutMs: number|undefined, kinds: Set<string>|null, prefixes: string[] }}
 * @throws {ValidationError} VALIDATION_PLAN_OPTIONS
 */
export function readPlanOptions(options) {
	const given = options ?? {};
	if (typeof given !== "object" || Array.isArray(given)) throw badOptions("must be an object");
	for (const key of Object.keys(given)) if (!PLAN_KEYS.has(key)) throw badOptions(`${key} is not a known option`);
	const { rows, kinds, skipNamePrefixes } = given;
	if (rows !== undefined && (!Array.isArray(rows) || rows.some((row) => !row || typeof row !== "object" || Array.isArray(row)))) {
		throw badOptions("rows must be an array of device rows (objects)");
	}
	if (kinds !== undefined && (!Array.isArray(kinds) || kinds.some((kind) => !DEVICE_KINDS.includes(kind)))) {
		throw badOptions(`kinds must be an array of ${DEVICE_KINDS.join(", ")}`);
	}
	if (
		skipNamePrefixes !== undefined &&
		(!Array.isArray(skipNamePrefixes) || skipNamePrefixes.some((p) => typeof p !== "string" || p.trim() === ""))
	) {
		throw badOptions("skipNamePrefixes must be an array of non-empty strings");
	}
	return {
		rows: rows ?? null,
		offsets: given.offsets,
		timeoutMs: given.timeoutMs,
		kinds: kinds ? new Set(kinds) : null,
		prefixes: (skipNamePrefixes ?? []).map((prefix) => prefix.trim().toLowerCase())
	};
}

/** The reserved fixed IP a `rest/user` record holds, or null: it counts only with `use_fixedip: true` and an IPv4 `fixed_ip`. */
export function reservationOf(record) {
	return record?.use_fixedip === true ? canonicalIpv4(record.fixed_ip) : null;
}

/**
 * The reservations a list of `rest/user` records holds, read the same way by the plan and by apply. A MAC can have
 * more than one record: the FIRST one with a reservation is the MAC's `current` one, and every record's reservation
 * is a held address.
 * @param {object[]} records
 * @returns {{ current: Map<string, string>, held: [string, string][] }} `current` MAC -> its reserved address; `held` every (MAC, address) pair, in record order
 */
export function reservationIndex(records) {
	const current = new Map();
	const held = [];
	for (const record of records) {
		const mac = normalizeMac(record?.mac ?? "");
		const ip = reservationOf(record);
		if (!mac || !ip) continue;
		if (!current.has(mac)) current.set(mac, ip);
		held.push([mac, ip]);
	}
	return { current, held };
}

/**
 * Merges the device rows with the client rows by MAC. The device row wins; a client row whose MAC no device
 * row has is appended (cameras and recorders are listed as clients, not in the device list).
 * @param {object[]} deviceRows
 * @param {object[]} clientRows
 * @returns {object[]}
 */
export function mergeRows(deviceRows, clientRows) {
	const known = new Set(deviceRows.map((row) => readDevice(row).mac).filter(Boolean));
	const extra = [];
	for (const row of clientRows) {
		if (!row || typeof row !== "object" || Array.isArray(row)) continue;
		const mac = readDevice(row).mac;
		if (mac && known.has(mac)) continue;
		if (mac) known.add(mac);
		extra.push(row);
	}
	return [...deviceRows, ...extra];
}

/**
 * Finds the entries that can reach themselves through the "waits for" edges.
 * @param {Map<string, string[]>} edges MAC -> the MACs it waits for
 * @returns {string[][]} the cycles, each as the MACs that wait on each other (in the order of `edges`)
 */
function findCycles(edges) {
	const reach = new Map();
	for (const start of edges.keys()) {
		const seen = new Set();
		const stack = [...edges.get(start)];
		while (stack.length > 0) {
			const next = stack.pop();
			if (seen.has(next)) continue;
			seen.add(next);
			stack.push(...(edges.get(next) ?? []));
		}
		reach.set(start, seen);
	}
	const cycles = [];
	const placed = new Set();
	for (const mac of edges.keys()) {
		if (placed.has(mac) || !reach.get(mac).has(mac)) continue;
		const group = [...edges.keys()].filter((other) => reach.get(mac).has(other) && reach.get(other).has(mac));
		for (const member of group) placed.add(member);
		cycles.push(group);
	}
	return cycles;
}

/**
 * Computes the plan from rows and (when the controller can say) the client records that hold the reservations.
 * @param {{ rows: object[], occupantRows?: object[], records: object[]|null, clientsKnown?: boolean, compiled: object, options: ReturnType<typeof readPlanOptions> }} input
 *   `records` null means the controller cannot say what is reserved; `occupantRows` are the source rows (device and client rows, before the merge) whose live addresses occupy addresses
 * @returns {object} the plan
 */
export function buildPlan({ rows, occupantRows = rows, records, clientsKnown = true, compiled, options }) {
	const fixedKnown = records !== null;
	const { current: reserved, held } = reservationIndex(records ?? []);
	const seen = new Set();
	const entries = rows.map((row) => {
		const device = readDevice(row);
		const kind = classifyDevice(row).kind;
		const current = device.mac ? (reserved.get(device.mac) ?? null) : null;
		const entry = {
			id: device.id,
			mac: device.mac,
			name: device.name,
			kind,
			ip: device.ip,
			current,
			target: null,
			action: "skip",
			reason: null,
			rule: null
		};
		const skip = (reason) => ({ ...entry, reason });
		if (!device.mac) return skip("no-mac");
		if (seen.has(device.mac)) return skip("duplicate-mac");
		seen.add(device.mac);
		if (options.kinds && !options.kinds.has(kind)) return skip("kind-excluded");
		const lowered = (device.name ?? "").toLowerCase();
		if (options.prefixes.some((prefix) => lowered.startsWith(prefix))) return skip("name-prefix");
		const found = targetIp(row, compiled, { offsets: options.offsets, timeoutMs: options.timeoutMs });
		if (found.ip === null) return { ...entry, rule: found.rule, reason: found.reason };
		const withTarget = { ...entry, target: found.ip, rule: found.rule };
		if (current === found.ip) return { ...withTarget, action: "unchanged", reason: "reserved" };
		let reason = "changed";
		if (!fixedKnown) reason = "reservation-unknown";
		else if (current === null && canonicalIpv4(device.ip) === found.ip) reason = "not-reserved";
		return { ...withTarget, action: "set", reason };
	});
	const order = new Map();
	for (const entry of entries) if (entry.mac && !order.has(entry.mac)) order.set(entry.mac, order.size);
	const inPlanOrder = (macs) => [...new Set(macs)].sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity));
	const entryOf = (mac) => entries.find((entry) => entry.mac === mac && entry.reason !== "duplicate-mac");

	const conflicts = [];
	const block = (entry, reason, macs) => {
		entry.action = "skip";
		entry.reason = reason;
		entry.conflictsWith = macs;
	};

	// Two devices that map to one address. An entry that already holds its reservation stays `unchanged`.
	const byTarget = new Map();
	for (const entry of entries) {
		if (entry.target === null || entry.action === "skip") continue;
		byTarget.set(entry.target, [...(byTarget.get(entry.target) ?? []), entry]);
	}
	for (const [ip, group] of byTarget) {
		if (group.length < 2) continue;
		const macs = group.map((entry) => entry.mac);
		conflicts.push({ ip, macs, reason: "same-target" });
		for (const entry of group) {
			const others = macs.filter((mac) => mac !== entry.mac);
			if (entry.action === "set") block(entry, "conflict", others);
			else entry.conflictsWith = others;
		}
	}

	// Who holds each address right now: any row's live address (devices and clients) and every reservation.
	const holders = new Map();
	const hold = (ip, mac) => {
		if (ip && mac) holders.set(ip, [...(holders.get(ip) ?? []), mac]);
	};
	for (const row of occupantRows) {
		const device = readDevice(row);
		hold(canonicalIpv4(device.ip), device.mac);
	}
	for (const [mac, ip] of held) hold(ip, mac);
	const othersAt = (entry) => inPlanOrder(holders.get(entry.target) ?? []).filter((mac) => mac !== entry.mac);

	// A holder that is itself being moved can go first (an ordered move); anything else in the way is a conflict,
	// and so is a ring of devices waiting on each other. Repeat until nothing changes: blocking one entry can block the ones waiting on it.
	let changed = true;
	while (changed) {
		changed = false;
		const waiting = new Map();
		for (const entry of entries) {
			if (entry.action !== "set") continue;
			const others = othersAt(entry);
			const stuck = others.filter((mac) => entryOf(mac)?.action !== "set");
			if (stuck.length > 0) {
				conflicts.push({ ip: entry.target, macs: [entry.mac, ...stuck], reason: "ip-in-use" });
				block(entry, "ip-in-use", stuck);
				changed = true;
			} else waiting.set(entry.mac, others);
		}
		for (const group of findCycles(waiting)) {
			const members = group.map((mac) => entryOf(mac));
			conflicts.push({ ip: members[0].target, macs: group, reason: "cycle" });
			for (const member of members)
				block(
					member,
					"move-cycle",
					group.filter((mac) => mac !== member.mac)
				);
			changed = true;
		}
	}
	for (const entry of entries) {
		if (entry.action === "set") entry.after = othersAt(entry);
	}

	const count = (action) => entries.filter((entry) => entry.action === action).length;
	return {
		version: PLAN_VERSION,
		fixedKnown,
		...(clientsKnown ? {} : { clientsKnown: false }),
		entries,
		conflicts,
		summary: { set: count("set"), unchanged: count("unchanged"), skip: count("skip"), total: entries.length }
	};
}

const badPlan = (message) => new ValidationError("VALIDATION_PLAN_INVALID", `devices.ip.apply plan: ${message}`);

/** The canonical form of an IPv4 string (trimmed, no leading zeros); anything else comes back as it was. */
const repaired = (value) => (typeof value === "string" ? (canonicalIpv4(value) ?? value) : value);

/** A usable unicast host address: canonical dotted quad, first octet 1-223 but not 127, last octet 1-254. */
function isHostAddress(value) {
	if (typeof value !== "string" || !CANONICAL_IPV4.test(value) || !isIpv4(value)) return false;
	const [first, , , last] = value.split(".").map(Number);
	return first >= 1 && first <= 223 && first !== 127 && last >= 1 && last <= 254;
}

/**
 * Validates a plan handed to `devices.ip.apply`, refuses one that carries conflicts, and returns a private copy
 * of its `set` entries. Every property of the plan and of each entry is read exactly once, so a getter (or a
 * plan changed while apply runs) cannot make what is sent differ from what was checked.
 * @param {unknown} plan
 * @returns {{ fixedKnown: boolean, sets: { id: string|null, mac: string, name: string|null, target: string, current: string|null, ip: string|null, after: string[] }[] }}
 * @throws {ValidationError} VALIDATION_PLAN_INVALID for a bad shape or entries that contradict each other, VALIDATION_PLAN_CONFLICTS for a plan with conflicts
 */
export function validatePlan(plan) {
	if (!plan || typeof plan !== "object" || Array.isArray(plan)) throw badPlan("must be an object");
	const { version, fixedKnown, entries, conflicts } = plan;
	if (version !== PLAN_VERSION) throw badPlan(`version must be ${PLAN_VERSION}`);
	if (typeof fixedKnown !== "boolean") throw badPlan("fixedKnown must be a boolean");
	if (!Array.isArray(entries)) throw badPlan("entries must be an array");
	if (!Array.isArray(conflicts)) throw badPlan("conflicts must be an array");
	const count = entries.length;
	const copies = [];
	for (let index = 0; index < count; index++) {
		const raw = entries[index];
		const where = `entries[${index}]`;
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw badPlan(`${where} must be an object`);
		const { action, mac, ip, current } = raw;
		if (!ACTIONS.has(action)) throw badPlan(`${where}.action must be "set", "unchanged" or "skip"`);
		const copy = {
			action,
			mac: typeof mac === "string" ? normalizeMac(mac) : null,
			// Compared as canonical addresses, so a padded or spaced string cannot hide a holder.
			ip: typeof ip === "string" ? (canonicalIpv4(ip) ?? ip) : null,
			current: typeof current === "string" ? (canonicalIpv4(current) ?? current) : null
		};
		if (action === "set") {
			const { id, name, reason, conflictsWith, after } = raw;
			// A padded or zero-led address is repaired, as every other leaf does; what is still not an address after that is refused.
			const target = repaired(raw.target);
			if (copy.mac === null) throw badPlan(`${where}.mac must be a MAC address`);
			if (!isHostAddress(target)) throw badPlan(`${where}.target must be a host IPv4 address (dotted quad, last octet 1-254)`);
			if (current !== null && current !== undefined && !isHostAddress(repaired(current)))
				throw badPlan(`${where}.current must be null or a host IPv4 address`);
			if (!SET_REASONS.has(reason)) throw badPlan(`${where}.reason "${String(reason)}" is not a reason for a set entry`);
			if (conflictsWith !== undefined) throw badPlan(`${where} carries conflictsWith and cannot be a set entry`);
			if (after !== undefined && (!Array.isArray(after) || after.some((item) => typeof item !== "string")))
				throw badPlan(`${where}.after must be an array of MACs`);
			if (target === copy.current) throw badPlan(`${where}.target equals its own current reservation`);
			Object.assign(copy, {
				id: typeof id === "string" ? id : null,
				name: typeof name === "string" ? name : null,
				target,
				after: (after ?? []).map((item) => normalizeMac(item))
			});
		}
		copies.push(copy);
	}

	const sets = copies.filter((copy) => copy.action === "set");
	const byMac = new Map();
	const targets = new Set();
	for (const entry of sets) {
		if (byMac.has(entry.mac)) throw badPlan(`two set entries for ${entry.mac}`);
		if (targets.has(entry.target)) throw badPlan(`two set entries for the address ${entry.target}`);
		byMac.set(entry.mac, entry);
		targets.add(entry.target);
	}
	for (const entry of sets) {
		for (const item of entry.after) {
			if (item === null || item === entry.mac || !byMac.has(item))
				throw badPlan(`after of ${entry.mac} names ${item}, which is not another set entry`);
		}
		for (const other of copies) {
			if (other === entry || other.mac === entry.mac) continue;
			if (other.current !== entry.target && other.ip !== entry.target) continue;
			// Only an ordered move may take an address another entry holds: the holder is a set entry written first.
			if (!(other.action === "set" && entry.after.includes(other.mac))) {
				throw badPlan(`the target ${entry.target} of ${entry.mac} is held by ${other.mac}, which is not a set entry it waits for`);
			}
		}
	}
	if (findCycles(new Map(sets.map((entry) => [entry.mac, entry.after]))).length > 0) throw badPlan("the after lists contain a cycle");
	if (conflicts.length > 0) {
		throw new ValidationError(
			"VALIDATION_PLAN_CONFLICTS",
			`devices.ip.apply: the plan has ${conflicts.length} conflict(s); resolve them and plan again`
		);
	}
	return {
		fixedKnown,
		sets: sets.map(({ id, mac, name, target, current, ip, after }) => ({ id, mac, name, target, current, ip, after }))
	};
}

/**
 * Reads the apply options.
 * @param {object|null|undefined} options
 * @returns {{ dryRun: boolean, batchSize: number, continueOnError: boolean, via: "auto"|"official"|"legacy", write: "client-reservation"|"device-config" }}
 * @throws {ValidationError} VALIDATION_PLAN_OPTIONS
 */
export function readApplyOptions(options) {
	const given = options ?? {};
	if (typeof given !== "object" || Array.isArray(given))
		throw new ValidationError("VALIDATION_PLAN_OPTIONS", "devices.ip.apply options must be an object");
	const { dryRun, batchSize = DEFAULT_BATCH_SIZE, continueOnError, write = "client-reservation" } = given;
	if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_BATCH_SIZE) {
		throw new ValidationError("VALIDATION_PLAN_OPTIONS", `devices.ip.apply batchSize must be an integer from 1 to ${MAX_BATCH_SIZE}`);
	}
	if (continueOnError !== undefined && typeof continueOnError !== "boolean") {
		throw new ValidationError("VALIDATION_PLAN_OPTIONS", "devices.ip.apply continueOnError must be a boolean");
	}
	if (dryRun !== undefined && typeof dryRun !== "boolean") {
		throw new ValidationError("VALIDATION_PLAN_OPTIONS", "devices.ip.apply dryRun must be a boolean");
	}
	if (write !== "client-reservation" && write !== "device-config") {
		throw new ValidationError("VALIDATION_PLAN_OPTIONS", 'devices.ip.apply write must be "client-reservation" or "device-config"');
	}
	let via;
	try {
		via = readVia(given.via);
	} catch (error) {
		throw new ValidationError("VALIDATION_PLAN_OPTIONS", `devices.ip.apply ${error.message}`);
	}
	return { dryRun: dryRun === true, batchSize, continueOnError: continueOnError === true, via, write };
}

/** An error as plain data: never a request body, never the error object. */
export function describeError(error) {
	const out = { name: error?.name ?? "Error", code: error?.code ?? null, message: error?.message ?? String(error) };
	if (error?.status !== undefined) out.status = error.status;
	if (error?.controllerCode !== undefined) out.controllerCode = error.controllerCode;
	if (Array.isArray(error?.attempts)) out.attempts = error.attempts;
	return out;
}
