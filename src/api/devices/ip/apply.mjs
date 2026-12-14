/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/devices/ip/apply.mjs
 *	@Date: 2026-12-09T14:42:33-08:00 (1796856153)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T18:30:04-08:00 (1797042604)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { self } from "@cldmv/slothlet/runtime";
import { CapabilityError, TransportError, ValidationError, findTlsPinError } from "../../../lib/errors.mjs";
import { resolveWritableLane } from "../../../lib/ip-lane.mjs";
import { writeDeviceConfig } from "../../../lib/device-config.mjs";
import { canonicalIpv4, isIpv4, repairedIpv4 } from "../../../lib/ipv4.mjs";
import { normalizeMac } from "../../../lib/normalize/client.mjs";
import { walkClientRowsForWrite, walkLegacyRows } from "../../../lib/crud.mjs";
import { hasLegacySession } from "../../../lib/legacy-session.mjs";
import { fixedIpUnavailable, resolveWriteTarget, writeFixedIp } from "../../../lib/fixed-ip.mjs";
import { describeError, readApplyOptions, reservationIndex, validatePlan } from "../../../lib/devices/ip-plan.mjs";

/**
 * @fileoverview `devices.ip.apply(plan, options)` — the write side of the fixed-IP
 * batch: takes a plan from `devices.ip.plan`, checks it, and writes only the `set`
 * entries, by default each as `clients.fixed.ip.set` writes it: a DHCP reservation (`rest/user` `fixed_ip`) in the controller,
 * for every kind of device (adopted gear stays on DHCP and gets its reservation like any client), so it keeps that leaf's `network_id`
 * first, old payload second behaviour.
 * `options.write: "device-config"` is the explicit opt-in that writes an adopted device's own `config_network` instead (`devices.ip.set`'s write;
 * it has no real-controller capture yet). A batch carries no per-call netmask, gateway or DNS, so it serves an adopted AP or switch whose `config_network` is
 * already static and complete (netmask, gateway and dns1). It fails every other entry with a code and a `reason` (`not-a-device`, `not-adopted`, `no-config-network`,
 * `not-static`, `config-incomplete`, `target-off-subnet` (the target is off the block's own subnet or equals its gateway or network address; a batch has no per-call gateway), `gateway-unverified`: `DEVICE_CONFIG_UNSERVABLE`, `VALIDATION_DEVICE_NOT_ADOPTED`, `VALIDATION_DEVICE_NO_NETWORK_CONFIG`,
 * `DEVICE_GATEWAY_UNVERIFIED`), never falling back to the reservation; a refused entry sends nothing and does not halt the run, and does not count as a batch. Convert
 * a device that is on DHCP or incomplete with `devices.ip.set` and an explicit netmask, gateway and dns1. This mode reads `stat/device` and `stat/sta` once each and checks,
 * before a device is written, that its live address and its static `config_network.ip` are still what the plan recorded (`stale`, `current-changed`) and that no other
 * device or client holds the target live or in its static config (`stale`, `target-live`; a holder in the entry's `after` that this run already applied does not count);
 * it keeps the `target-reserved` re-check and drops the reservation `current-changed` one, so a chain (`after`) stays `stale`/`target-reserved` while the device moving out of
 * the way still has a DHCP reservation on the address: clear or move that reservation first. A plan entry with no recorded `ip` (the device was offline at plan time) is
 * `stale`/`current-changed` under device-config. A mixed plan takes two calls: the device-config one first, then a second call on a plan made again with `kinds` for
 * what is left (the same plan would also reserve the devices already made static); an `after` spanning both writes shows as `dependency-failed` in the first.
 * `options.via` (`"auto"` default, `"official"`, `"legacy"`) picks the API: the documented Integration API wherever `caps.ip` says it carries the write,
 * else legacy. No published Integration API version sets a client or device address, so every call runs on the legacy lane today and `via: "official"`
 * is a `CapabilityError`. Every result entry and dry-run request carries `write` and `lane`.
 * The plan is checked before anything is sent: its shape, and that its `set` entries do not contradict each other
 * (one entry per MAC and per address, host addresses only, a target another entry holds only when that entry is a
 * `set` entry listed in `after`, no cycles in `after`); a plan with conflicts is refused. Each property is read once
 * and the entries are copied before they are used. The official-only lane has no fixed-IP write, so apply refuses
 * it up front with `CAPABILITY_UNAVAILABLE`. An empty plan sends and reads nothing.
 * Reads: one `stat/sta` read per apply, and one `rest/user` read before each step (see below), however many entries. A `rest/user` answer that is
 * not a list is wrong data now (lib-unifi#63 step 7a): the walk refuses it with `CAPABILITY_UNAVAILABLE` before this leaf sees it, and that refusal
 * surfaces as any other read failure — before any write the call throws and sends nothing (a dry run too), after a write it is the `readError` below.
 * This leaf's own `TRANSPORT_BODY_UNPARSEABLE` guard remains for a row without a `valid` spec, which the check does not cover. A real empty list is
 * "no reservations".
 * Order: entries are written dependency-first, in steps (an entry's step is one after the latest step of the entries in its `after`). Before
 * each step the reservations are read again, and an entry is dropped as `stale` (reason `target-reserved`: another MAC
 * now reserves its target; `current-changed`: its reservation is no longer what the plan saw) instead of being written.
 * A step's entries go out in batches of `options.batchSize` (an integer 1-50, default 5) writes at once, so a batch never holds both ends of
 * a dependency. An entry whose dependency did not apply (failed, error, unknown, stale or not attempted) is `not-attempted`
 * (reason `dependency-failed`). A batch with a `failed`, `error` or `unknown` entry halts the run unless `options.continueOnError` is true: the
 * entries not yet sent are `not-attempted` (reason `halted`).
 * Statuses: `applied`; `stale` (the plan no longer matches the controller); `not-attempted`; and three for a write that was sent and did not apply.
 * `failed`: the controller refused it with a 4xx, so nothing changed. `error`: the controller answered 5xx (on the first request or on the fallback after
 * a 400, 500-599 whatever the status, 502, 503 and 504 included), so it errored partway and the write may or may not have landed; the controller's error
 * (`API_ERROR` and its `status`) stays on the entry, and a caller that needs certainty re-reads the reservations (plans again) before retrying that entry.
 * `unknown`: a transport-level failure (the request failed or timed out, or the answer was unreadable): the write may or may not have happened and it is never
 * retried here; re-list the reservations before trying that entry again. A `failed`, `error` or `unknown` entry halts the run unless `continueOnError` is true.
 * Each reservation write runs on the shared walk, pinned to its one row (`clients.fixed.ip.set@legacy:rest-user-id`): the plan was read from
 * `rest/user`, so an apply never tries another route, and a refused write is that entry's `failed`. The device-config write is pinned the same way, to
 * `devices.config.update@legacy:rest-device-id`, the row the plan's `stat/device` read belongs to.
 * Nothing a single entry does throws out of the call; it is a result.
 * With `{ dryRun: true }` nothing with a side effect is sent. The answer is `{ dryRun: true, plan, requests }`: `plan` is the plan you passed,
 * untouched, and `requests` holds each `set` entry's `clients.fixed.ip.set` dry-run answer (the request it would send and the `payloadForm`),
 * or `{ dryRun: true, mac, ip, error }` when that entry could not be resolved. It reads the client lists once and does not check for stale entries or order anything.
 * @param {object} plan a plan from `devices.ip.plan`
 * @param {{ dryRun?: boolean, batchSize?: number, continueOnError?: boolean, write?: "client-reservation"|"device-config", via?: "auto"|"official"|"legacy" }} [options]
 * @returns {Promise<object>} the dry-run answer above, or
 *   `{ ok, applied, failed, stale, unknown, error, notAttempted, batches, results }` where each result (in the plan's order) is
 *   `{ id, mac, name, target, status: "applied"|"failed"|"error"|"stale"|"unknown"|"not-attempted", reason?, payloadForm?, rejected?, error? }`
 *   (`payloadForm` and `rejected` as `clients.fixed.ip.set` returned them, `error` as plain data: name, code, message, status, controllerCode, attempts);
 *   `ok` is true only when every `set` entry applied; `readError` is present when a reservation read failed after writing had begun
 * @throws {ValidationError} VALIDATION_PLAN_INVALID, VALIDATION_PLAN_CONFLICTS or VALIDATION_PLAN_OPTIONS
 * @throws {CapabilityError} CAPABILITY_UNAVAILABLE when the legacy path is unavailable, or when the probe found the clients collection unusable (a `"none"`
 *   verdict: the `stat/sta` read is refused; `capabilities({ refresh: true })` probes again), or when the controller refuses the `stat/sta` read the write
 *   needs (the full client list); the refusal is its `cause`
 */
export default async function apply(plan, options = {}) {
	const { dryRun, batchSize, continueOnError, via, write: writeKind } = readApplyOptions(options);
	const { fixedKnown, sets } = validatePlan(plan);
	if (sets.length === 0) {
		return dryRun
			? { dryRun: true, plan, requests: [] }
			: { ok: true, applied: 0, failed: 0, stale: 0, unknown: 0, error: 0, notAttempted: 0, batches: 0, results: [] };
	}
	const caps = await self.capabilities();
	const lane = resolveWritableLane(writeKind === "device-config" ? "device" : "client", caps, via);
	const route = { write: writeKind, lane };
	if (writeKind === "device-config" && !hasLegacySession(caps, true)) {
		// Named for the write: without this the first thing to fail is the stat/sta read, which blames the clients surface.
		throw new CapabilityError(
			"CAPABILITY_UNAVAILABLE",
			"the device-config write is a legacy controller API capability and the legacy path is unavailable",
			{
				capability: "devices.ip",
				hint: "pass credentials.legacy to createUnifi; the official Integration API carries no device-config write"
			}
		);
	}
	if (writeKind === "client-reservation" && caps.fixedIp !== "legacy") throw fixedIpUnavailable();
	// A client reservation resolves each MAC in the client rows; a device-config write resolves it in the adopted device rows.
	// (and, for the staleness checks of a device-config write, the live addresses of both lists).
	const staRows = (await walkClientRowsForWrite()).data;
	const deviceRows =
		writeKind === "device-config"
			? new Map((await walkLegacyRows("devices.list")).data.map((row) => [normalizeMac(row?.mac ?? ""), row]).filter(([mac]) => mac))
			: null;
	// Live and configured addresses, read once: who holds what on the controller right now (device-config staleness checks).
	// An address the plan can hold is trimmed text, canonical when it is IPv4 and as sent when it is not (a device on a non-IPv4 address
	// is planned and applied like any other), so the comparison is canonical against canonical for both.
	const ownAddress = (value) => {
		const text = typeof value === "string" ? value.trim() : "";
		return text === "" ? null : repairedIpv4(text);
	};
	const addressesOf = (row) => ({
		live: ownAddress(row?.ip),
		configured: row?.config_network?.type === "static" ? ownAddress(row.config_network.ip) : null
	});
	const holders =
		writeKind === "device-config"
			? [
					...[...deviceRows].flatMap(([mac, row]) => Object.values(addressesOf(row)).map((address) => [mac, address])),
					...staRows.map((row) => [normalizeMac(row?.mac ?? ""), canonicalIpv4(row?.ip)])
				].filter(([, address]) => address !== null)
			: [];
	// The records are read once per step. The first read walks; every later read is pinned to the row that answered it, so a step never
	// reads another collection than the one the entries before it were resolved from (a second ready `clients.records` row must not
	// answer for step 2 what `rest/user` answered for step 1).
	let recordsRow = null;
	let written = false;
	// A 2xx answer is a list only when the body is an array or an envelope whose `data` is an array. Since the data check (lib-unifi#63
	// step 7a) the walk refuses such an answer before this leaf sees it — a body that is not a list where the row says one is is wrong
	// data, and the walk's `CAPABILITY_UNAVAILABLE` surfaces as any other read failure. This leaf's own check stays as the guard for a
	// row without a `valid` spec (the check skips it), and the walk unwraps a `null` body to `[]`, so the body as it came (`keepBody`)
	// is what is checked.
	const isList = (body) => Array.isArray(body) || (body !== null && typeof body === "object" && Array.isArray(body.data));
	const readRecords = async () => {
		let read;
		try {
			read = await walkLegacyRows("clients.records", { pin: recordsRow, keepBody: true });
		} catch (err) {
			if (err?.status !== 404) throw err;
			return [];
		}
		recordsRow ??= read.row.id;
		if (!isList(read.body)) {
			const which = written ? "re-read" : "read";
			throw new TransportError("TRANSPORT_BODY_UNPARSEABLE", `the records ${which} answered with something that is not a list`);
		}
		return read.data;
	};
	const write = async (entry, records, dry) => {
		if (writeKind === "device-config") {
			const row = deviceRows.get(entry.mac);
			if (!row) {
				throw Object.assign(
					new ValidationError(
						"DEVICE_CONFIG_UNSERVABLE",
						`${entry.mac} is not an adopted device the controller lists, so there is no device config to write`
					),
					{ reason: "not-a-device", refused: true }
				);
			}
			return writeDeviceConfig({ row, ip: entry.target, dryRun: dry, lane, complete: true, pinned: true });
		}
		const { clientId, networkId } = resolveWriteTarget(records, staRows, entry.mac);
		return { ...(await writeFixedIp({ clientId, networkId, mac: entry.mac, ip: entry.target, dryRun: dry, pinned: true })), ...route };
	};
	const chunks = (list) =>
		Array.from({ length: Math.ceil(list.length / batchSize) }, (_, i) => list.slice(i * batchSize, (i + 1) * batchSize));

	if (dryRun) {
		const records = await readRecords();
		const requests = [];
		for (const chunk of chunks(sets)) {
			requests.push(
				...(await Promise.all(
					chunk.map(async (entry) => {
						try {
							return await write(entry, records, true);
						} catch (error) {
							return {
								dryRun: true,
								mac: entry.mac,
								ip: entry.target,
								...route,
								error: describeError(error),
								...(error?.reason ? { reason: error.reason } : {})
							};
						}
					})
				))
			);
		}
		return { dryRun: true, plan, requests };
	}

	// Steps: an entry goes one step after the latest entry it waits for.
	const byMac = new Map(sets.map((entry) => [entry.mac, entry]));
	const stepOf = new Map();
	const step = (entry) => {
		if (!stepOf.has(entry.mac))
			stepOf.set(entry.mac, entry.after.length === 0 ? 0 : 1 + Math.max(...entry.after.map((mac) => step(byMac.get(mac)))));
		return stepOf.get(entry.mac);
	};
	for (const entry of sets) step(entry);
	const steps = [...new Set(stepOf.values())].sort((a, b) => a - b);

	const results = new Map(sets.map((entry) => [entry.mac, null]));
	const settle = (entry, outcome) =>
		results.set(entry.mac, { id: entry.id, mac: entry.mac, name: entry.name, target: entry.target, ...route, ...outcome });
	let batches = 0;
	let halted = false;
	// An entry the chosen write cannot serve is refused before anything is sent for it: it fails, but it does not halt the run.
	const refused = new Set();
	let readError = null;

	// device-config only: the plan's view of the device and of its target against the fresh rows. A device whose live or static address is no
	// longer what the plan recorded, or a target another device or client holds now (a holder this run already moved does not count), is stale.
	const deviceStale = (entry) => {
		if (writeKind !== "device-config") return null;
		const row = deviceRows.get(entry.mac);
		if (row) {
			const own = addressesOf(row);
			// A static address that is not IPv4 (a hostname, say) says nothing about a device live on an IPv4 address: it is ignored, as it was
			// before non-IPv4 addresses were planned. Any other difference is a change.
			const configured = isIpv4(own.live) && !isIpv4(own.configured) ? null : own.configured;
			if (own.live !== entry.ip || (configured !== null && configured !== entry.ip)) return "current-changed";
		}
		// The `applied` clause is a guard: an entry whose `after` holder did not apply is settled `dependency-failed` before this check runs.
		const taken = holders.some(
			([mac, address]) =>
				address === entry.target && mac !== entry.mac && !(entry.after.includes(mac) && results.get(mac)?.status === "applied")
		);
		return taken ? "target-live" : null;
	};

	for (const number of steps) {
		const level = sets.filter((entry) => stepOf.get(entry.mac) === number);
		if (readError) {
			for (const entry of level) settle(entry, { status: "not-attempted", reason: "records-read-failed" });
			continue;
		}
		let records;
		let reservations;
		try {
			// `readRecords` refuses a 2xx answer that is not a list. Before any write that fails the call; after a write it is a read failure.
			records = await readRecords();
			reservations = reservationIndex(records);
		} catch (error) {
			// Nothing was written yet: fail the call. Otherwise report what was and was not done.
			if (!written) throw error;
			readError = describeError(error);
			for (const entry of level) settle(entry, { status: "not-attempted", reason: "records-read-failed" });
			continue;
		}
		const runnable = [];
		for (const entry of level) {
			if (entry.after.some((mac) => results.get(mac)?.status !== "applied"))
				settle(entry, { status: "not-attempted", reason: "dependency-failed" });
			else if (halted) settle(entry, { status: "not-attempted", reason: "halted" });
			else if (reservations.held.some(([mac, ip]) => ip === entry.target && mac !== entry.mac))
				settle(entry, { status: "stale", reason: "target-reserved" });
			else if (deviceStale(entry)) settle(entry, { status: "stale", reason: deviceStale(entry) });
			else if (writeKind === "client-reservation" && fixedKnown && (reservations.current.get(entry.mac) ?? null) !== entry.current)
				settle(entry, { status: "stale", reason: "current-changed" });
			else runnable.push(entry);
		}
		for (const chunk of chunks(runnable)) {
			if (halted) {
				for (const entry of chunk) settle(entry, { status: "not-attempted", reason: "halted" });
				continue;
			}
			await Promise.all(
				chunk.map(async (entry) => {
					try {
						const done = await write(entry, records, false);
						settle(entry, {
							status: "applied",
							...(done.payloadForm ? { payloadForm: done.payloadForm } : {}),
							...(done.rejected ? { rejected: done.rejected } : {})
						});
					} catch (error) {
						// A 5xx (on the write, or on the fallback after a 400) is `error`: the controller errored and the write may have landed. A transport
						// error leaves the write state unknown; a rejection from the controller (a 4xx) is a plain failure.
						if (error?.refused === true) refused.add(entry.mac);
						// A pin mismatch halts the run whatever `continueOnError` says: every later request would meet the same key.
						// Nothing was sent for the row, so it is a plain failure, not `unknown`.
						if (findTlsPinError(error)) halted = true;
						settle(entry, {
							status: answeredServerError(error) ? "error" : error?.name === "TransportError" ? "unknown" : "failed",
							error: describeError(error),
							...(error?.reason ? { reason: error.reason } : {})
						});
					}
				})
			);
			// Only entries that were not refused went out as writes; a batch of refusals sent nothing.
			if (chunk.some((entry) => !refused.has(entry.mac))) {
				batches += 1;
				written = true;
			}
			if (
				!continueOnError &&
				chunk.some((entry) => !refused.has(entry.mac) && ["failed", "unknown", "error"].includes(results.get(entry.mac).status))
			)
				halted = true;
		}
	}

	const list = sets.map((entry) => results.get(entry.mac));
	const count = (status) => list.filter((result) => result.status === status).length;
	return {
		ok: count("applied") === list.length,
		applied: count("applied"),
		failed: count("failed"),
		stale: count("stale"),
		unknown: count("unknown"),
		error: count("error"),
		notAttempted: count("not-attempted"),
		batches,
		results: list,
		...(readError ? { readError } : {})
	};
}

/**
 * Whether a write's error is the controller (or a gateway in front of it) answering 5xx with a numeric HTTP status: on the error itself, or on its `cause` when the
 * fixed-IP fallback after a 400 answered 5xx (`FixedIpWriteError`). A 5xx does not say whether the controller saved the change.
 * @param {unknown} error
 * @returns {boolean}
 */
function answeredServerError(error) {
	return [error, error?.cause].some((e) => Number.isInteger(e?.status) && e.status >= 500 && e.status <= 599);
}
