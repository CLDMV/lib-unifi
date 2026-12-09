/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/devices/ip/apply.mjs
 *	@Date: 2026-12-09T14:42:33-08:00 (1796856153)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T14:43:28-08:00 (1796856208)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { self } from "@cldmv/slothlet/runtime";
import { CapabilityError } from "../../../lib/errors.mjs";
import { legacyRead } from "../../../lib/crud.mjs";
import { resolveWriteTarget, writeFixedIp } from "../../../lib/fixed-ip.mjs";
import { describeError, readApplyOptions, reservationIndex, validatePlan } from "../../../lib/devices/ip-plan.mjs";

/**
 * @fileoverview `devices.ip.apply(plan, options)` — the write side of the fixed-IP
 * batch: takes a plan from `devices.ip.plan`, checks it, and writes only the `set`
 * entries, each as `clients.fixed.ip.set` writes it (a legacy `rest/user` write, so
 * it keeps that leaf's `network_id` first, old payload second behaviour, and its
 * unverified mark until the #1 recording).
 * The plan is checked before anything is sent: its shape, and that its `set` entries do not contradict each other
 * (one entry per MAC and per address, host addresses only, a target another entry holds only when that entry is a
 * `set` entry listed in `after`, no cycles in `after`); a plan with conflicts is refused. Each property is read once
 * and the entries are copied before they are used. The official-only lane has no fixed-IP write, so apply refuses
 * it up front with `CAPABILITY_UNAVAILABLE`. An empty plan sends and reads nothing.
 * Reads: one `stat/sta` read per apply, and one `rest/user` read before each step (see below), however many entries.
 * Order: entries are written dependency-first, in steps (an entry's step is one after the latest step of the entries in its `after`). Before
 * each step the reservations are read again, and an entry is dropped as `stale` (reason `target-reserved`: another MAC
 * now reserves its target; `current-changed`: its reservation is no longer what the plan saw) instead of being written.
 * A step's entries go out in batches of `options.batchSize` (an integer 1-50, default 5) writes at once, so a batch never holds both ends of
 * a dependency. An entry whose dependency did not apply (failed, unknown, stale or not attempted) is `not-attempted`
 * (reason `dependency-failed`). A batch with a `failed` or `unknown` entry halts the run unless `options.continueOnError` is true: the
 * entries not yet sent are `not-attempted` (reason `halted`).
 * A transport error (the request failed or timed out, or the answer was unreadable) is `status: "unknown"`: the write may or may not have
 * happened and it is never retried here; re-list the reservations before trying that entry again. A controller rejection is `failed`. A 502, 503
 * or 504 on a write is reported as `failed` too (that is how `clients.fixed.ip.set` types it), but a gateway that timed out may have passed the write on, so
 * the state is unknown there as well: plan again before retrying that entry.
 * Nothing a single entry does throws out of the call; it is a result.
 * With `{ dryRun: true }` nothing with a side effect is sent. The answer is `{ dryRun: true, plan, requests }`: `plan` is the plan you passed,
 * untouched, and `requests` holds each `set` entry's `clients.fixed.ip.set` dry-run answer (the request it would send and the `payloadForm`),
 * or `{ dryRun: true, mac, ip, error }` when that entry could not be resolved. It reads the client lists once and does not check for stale entries or order anything.
 * @param {object} plan a plan from `devices.ip.plan`
 * @param {{ dryRun?: boolean, batchSize?: number, continueOnError?: boolean }} [options]
 * @returns {Promise<object>} the dry-run answer above, or
 *   `{ ok, applied, failed, stale, unknown, notAttempted, batches, results }` where each result (in the plan's order) is
 *   `{ id, mac, name, target, status: "applied"|"failed"|"stale"|"unknown"|"not-attempted", reason?, payloadForm?, rejected?, error? }`
 *   (`payloadForm` and `rejected` as `clients.fixed.ip.set` returned them, `error` as plain data: name, code, message, status, controllerCode, attempts);
 *   `ok` is true only when every `set` entry applied; `readError` is present when a reservation read failed after writing had begun
 * @throws {ValidationError} VALIDATION_PLAN_INVALID, VALIDATION_PLAN_CONFLICTS or VALIDATION_PLAN_OPTIONS
 * @throws {CapabilityError} CAPABILITY_UNAVAILABLE when the legacy path is unavailable
 */
export default async function apply(plan, options = {}) {
	const { dryRun, batchSize, continueOnError } = readApplyOptions(options);
	const { fixedKnown, sets } = validatePlan(plan);
	if (sets.length === 0) {
		return dryRun
			? { dryRun: true, plan, requests: [] }
			: { ok: true, applied: 0, failed: 0, stale: 0, unknown: 0, notAttempted: 0, batches: 0, results: [] };
	}
	const caps = await self.capabilities();
	if (caps.fixedIp !== "legacy") {
		throw new CapabilityError(
			"CAPABILITY_UNAVAILABLE",
			"the fixed-IP write is a legacy controller API capability and the legacy path is unavailable",
			{
				capability: "fixedIp",
				hint: "pass credentials.legacy to createUnifi; the official Integration API carries no client fixed-IP write"
			}
		);
	}
	const staRows = await legacyRead("clients.list");
	const readRecords = async () => {
		try {
			return await legacyRead("clients.records");
		} catch (err) {
			if (err?.status !== 404) throw err;
			return [];
		}
	};
	const write = (entry, records, dry) => {
		const { clientId, networkId } = resolveWriteTarget(records, staRows, entry.mac);
		return writeFixedIp({ clientId, networkId, mac: entry.mac, ip: entry.target, dryRun: dry });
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
							return { dryRun: true, mac: entry.mac, ip: entry.target, error: describeError(error) };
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
		results.set(entry.mac, { id: entry.id, mac: entry.mac, name: entry.name, target: entry.target, ...outcome });
	let batches = 0;
	let halted = false;
	let written = false;
	let readError = null;

	for (const number of steps) {
		const level = sets.filter((entry) => stepOf.get(entry.mac) === number);
		if (readError) {
			for (const entry of level) settle(entry, { status: "not-attempted", reason: "records-read-failed" });
			continue;
		}
		let records;
		try {
			records = await readRecords();
		} catch (error) {
			// Nothing was written yet: fail the call. Otherwise report what was and was not done.
			if (!written) throw error;
			readError = describeError(error);
			for (const entry of level) settle(entry, { status: "not-attempted", reason: "records-read-failed" });
			continue;
		}
		const reservations = reservationIndex(records);
		const runnable = [];
		for (const entry of level) {
			if (entry.after.some((mac) => results.get(mac)?.status !== "applied"))
				settle(entry, { status: "not-attempted", reason: "dependency-failed" });
			else if (halted) settle(entry, { status: "not-attempted", reason: "halted" });
			else if (reservations.held.some(([mac, ip]) => ip === entry.target && mac !== entry.mac))
				settle(entry, { status: "stale", reason: "target-reserved" });
			else if (fixedKnown && (reservations.current.get(entry.mac) ?? null) !== entry.current)
				settle(entry, { status: "stale", reason: "current-changed" });
			else runnable.push(entry);
		}
		for (const chunk of chunks(runnable)) {
			if (halted) {
				for (const entry of chunk) settle(entry, { status: "not-attempted", reason: "halted" });
				continue;
			}
			batches += 1;
			written = true;
			await Promise.all(
				chunk.map(async (entry) => {
					try {
						const done = await write(entry, records, false);
						settle(entry, { status: "applied", payloadForm: done.payloadForm, ...(done.rejected ? { rejected: done.rejected } : {}) });
					} catch (error) {
						// A transport error leaves the write state unknown; a rejection from the controller is a plain failure.
						settle(entry, { status: error?.name === "TransportError" ? "unknown" : "failed", error: describeError(error) });
					}
				})
			);
			if (!continueOnError && chunk.some((entry) => ["failed", "unknown"].includes(results.get(entry.mac).status))) halted = true;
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
		notAttempted: count("not-attempted"),
		batches,
		results: list,
		...(readError ? { readError } : {})
	};
}
