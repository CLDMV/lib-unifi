/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/devices/ip/plan.mjs
 *	@Date: 2026-12-09T14:42:33-08:00 (1796856153)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T17:57:19-08:00 (1796867839)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { self } from "@cldmv/slothlet/runtime";
import { noSurface, walkLegacyRows, walkRead } from "../../../lib/crud.mjs";
import { normalizeRules } from "../../../lib/devices/rules.mjs";
import { buildPlan, mergeRows, readPlanOptions } from "../../../lib/devices/ip-plan.mjs";

/**
 * @fileoverview `devices.ip.plan(rules, options)` — the read side of the fixed-IP
 * batch (a port of unifi-cli's auto-ip, without its output or its writes). On the legacy lane it reads the
 * devices (`devices.list()`) AND the client rows (`stat/sta`, where cameras, recorders and other clients are
 * listed; unifi-cli reserved those rows; when that read is refused or answers 404 it plans from the devices alone), merges them by MAC (the device row wins), classifies each
 * (`devices.classify`), works out the address its name gives it (`devices.ip.target`, under the caller's naming
 * rules: site specific, so input) and diffs that against the fixed IP the controller holds for its MAC (the
 * `rest/user` records). It writes nothing; hand the result to `devices.ip.apply`.
 * Each entry is `{ id, mac, name, kind, ip, current, target, action, reason, rule }`, plus `after` on a set entry and
 * `conflictsWith` on one that a conflict blocked:
 * - `action: "set"`: the reservation is missing or different (`reason` `changed`, `not-reserved` when the live
 *   address already matches but no reservation exists, or `reservation-unknown` when the controller could not say what is reserved);
 * - `action: "unchanged"`: the controller already reserves the target (`reason: "reserved"`);
 * - `action: "skip"`: no address is written, with the reason: `no-mac`, `duplicate-mac` (the first row of a MAC
 *   wins), `kind-excluded`, `name-prefix` (always: a prefix marks a dead device, whatever it holds), every
 *   `devices.ip.target` reason (`pattern-timeout` included: the answer is unknown, never guessed), `conflict`,
 *   `ip-in-use`, `move-cycle`.
 * Every row's live address (devices and clients) and every reservation occupies its address, whatever that row's kind and
 * whether or not it is in the plan. A target occupied by something that stays put is `ip-in-use`; two entries
 * with one target are `conflict`. When the holder is itself a set entry that moves to another address, the plan
 * orders the two: the holder's MAC is in the other entry's `after`, and `devices.ip.apply` writes the holder first.
 * Entries that wait on each other in a ring (a swap, three in a rotation) can never go first, so they are `move-cycle`, and an entry
 * waiting on one of them is `ip-in-use`. Each blocked entry carries `conflictsWith`, every one is listed in
 * `plan.conflicts` as `{ ip, macs, reason }` (`same-target`, `ip-in-use`, `cycle`), and `devices.ip.apply` refuses a plan that has any.
 * A device's old live address stays held until it renews its lease, so an ordered move is planned as safe, not as instant.
 * `fixedKnown` is false, `current` null throughout and every set entry `reservation-unknown` when reservations cannot be
 * read: the official-only lane (the Integration API has no fixed-IP write either, and `apply` refuses it) or a controller whose
 * `rest/user` answers 404. The reservation is a client record, written by `clients.fixed.ip.set`; adopted gear keeps its DHCP lease and gets a reservation
 * like any other device. `options.kinds` limits the plan to the kinds you want:
 * without it, any client whose name matches a rule gets a planned reservation (a laptop called like a room does).
 * A MAC on both the device list and the client list plans from the device row, but both rows' live addresses are taken; a MAC with several
 * `rest/user` records takes its `current` from the first one that holds a reservation, and every record's reservation is a taken address.
 * @param {object} rules the naming rules (see `devices.rules.validate`)
 * @param {{ rows?: object[], offsets?: Record<string, number>, timeoutMs?: number, kinds?: string[], skipNamePrefixes?: string[] }} [options]
 *   `rows` plans from rows you already hold instead of reading the devices and clients (reservations are still read, and the live addresses taken are those of `rows`);
 *   `offsets` and `timeoutMs` go to `devices.ip.target`; `kinds` keeps only those `devices.classify` kinds (the others still occupy their addresses);
 *   `skipNamePrefixes` skips a device whose name starts with one of them, case-insensitive. No default for any of them.
 * `clientsKnown: false` is present when the client rows could not be read (a `stat/sta` that answers 404, or a clients collection the probe found
 * unusable): the plan was made from the devices alone, so a camera or other client holding a target address is not seen.
 * @returns {Promise<{ version: 1, fixedKnown: boolean, clientsKnown?: false, entries: object[], conflicts: object[], summary: { set: number, unchanged: number, skip: number, total: number } }>}
 * @throws {ValidationError} VALIDATION_RULES_INVALID or VALIDATION_PLAN_OPTIONS, or the target step's option errors
 * @throws {CapabilityError} when no devices surface answers
 */
export default async function plan(rules, options = {}) {
	const compiled = normalizeRules(rules);
	const read = readPlanOptions(options);
	const caps = await self.capabilities();
	const legacy = caps.fixedIp === "legacy";
	let rows = read.rows;
	let occupantRows = rows;
	let clientsKnown = true;
	if (rows === null) {
		// A plan is built from the rows as the controller sent them: no enrichment (CLDMV/lib-unifi#31).
		// The device read is `devices.list`'s, kept off the v2 fallback: its rows have no `config_network`, so a plan from them would read the
		// current configuration as unknown.
		const deviceRows = await readDevices();
		// Cameras and recorders are clients, not adopted gear: the controller lists them in stat/sta.
		const clients = legacy ? await readOrEmpty("clients.list", false, true) : { rows: [], known: true };
		clientsKnown = clients.known;
		const clientRows = clients.rows ?? [];
		rows = mergeRows(deviceRows, clientRows);
		// A MAC on both lists plans from the device row, but both rows' live addresses are taken.
		occupantRows = [...deviceRows, ...clientRows];
	}
	// Without a rest/user collection (older controller builds) nothing can be said about reservations.
	const records = legacy ? (await readOrEmpty("clients.records", true)).rows : null;
	return buildPlan({ rows, occupantRows, records, clientsKnown, compiled, options: read });
}

/** `devices.list` without enrichment, with its legacy rows kept to `stat/device` (the official rows are unaffected). */
async function readDevices() {
	const { data } = await walkRead("devices.list", {
		confine: { family: "devices:stat" },
		unavailable: () =>
			noSurface("devices", "no devices surface: neither the official Integration API nor the legacy controller API answered the probe")
	});
	return data;
}

/**
 * Reads a legacy list. When the controller has no such collection (a 404), or the walk refuses the read because the probe found the
 * collection unusable (a `"none"` clients verdict), the rows are `[]` (null with `unknown`) and `known` is false; any other failure
 * surfaces as it came. A body that is not an array counts as no rows. With `anyRefusal` (the client list), every refusal the walk's
 * classifier knows (a 400, a 404, a 405, an error envelope that is not an auth or site code) counts like a 404: the plan goes on from the
 * devices alone. A 401, 403, 5xx, network, TLS or shutdown error still surfaces.
 */
async function readOrEmpty(leaf, unknown = false, anyRefusal = false) {
	try {
		const { data } = await walkLegacyRows(leaf);
		return { rows: Array.isArray(data) ? data : unknown ? null : [], known: Array.isArray(data) };
	} catch (err) {
		const refused =
			anyRefusal && Array.isArray(err?.attempts) && err.attempts.length > 0 && err.attempts.every((a) => a.outcome === "refused");
		if (err?.status !== 404 && err?.code !== "CAPABILITY_UNAVAILABLE" && !refused) throw err;
		return { rows: unknown ? null : [], known: false };
	}
}
