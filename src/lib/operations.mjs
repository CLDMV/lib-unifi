/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/operations.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:00:00-08:00 (1796889600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The capabilities report's `operations` block: for every operation the walk serves, which row answered and why, the
 * attempts of the last walk, the rows that were skipped (and why), and what the walk would try first right now.
 *
 * `planned` is computed with the walk's own dry run, so it follows the same rules as a real call (the cached row, range matching, lane
 * confinement of id-bearing operations) and sends nothing. The rest comes from the instance's walk log (`session.mjs`), written by the
 * walk itself: an operation nobody has called yet is `untried`. Closure-owned operations (the session and detection routes, Protect) are
 * not walked and are not listed.
 *
 * Nothing here carries a body, a cookie, a token, a host or a substituted id: the attempts are the walk's own records (row id, method,
 * path template, status and codes), and an error's message is reduced to its code unless it is the walk's own unavailable message.
 */

import { ROWS } from "./rows/table.mjs";
import { walk } from "./walk.mjs";
import { rowCache, walkLog } from "./session.mjs";
import { lanesForOp } from "./lanes.mjs";

/** Operations the closures run themselves (login, detection, Protect): rows for the record, never walked. */
const CLOSURE_OWNED = /^(session|detect|protect)\./;

/**
 * The operations that stay off the walk: the probe's own reads. Every operation that is not closure-owned and not listed here goes
 * through the walk, so its status is `untried` until it is called, never `not-migrated`. `info` is the official `/info` read the probe
 * makes before any call exists to walk (it feeds `official`, the Network version and the `controller` block that selection reads), and the
 * probe's reads stay off the walk (lib-unifi#29 Q4), so the report keeps listing it as not migrated.
 */
const PROBE_OWNED = Object.freeze(new Set(["info"]));

/**
 * The operations that go through the walk: every operation the report lists except the probe's own reads. The list follows the table, so
 * an operation whose leaf does not walk has to be named in `PROBE_OWNED`, or the report would say `untried` for it.
 */
export const MIGRATED = Object.freeze(new Set(operationNames().filter((op) => !PROBE_OWNED.has(op))));

/** The legacy-only operations: their leaves always walk confined to the legacy lane, so the plan is computed the same way. */
const LEGACY_CONFINED = Object.freeze(
	new Set([
		"clients.records",
		"clients.fixed.ip.set",
		"devices.statistics.list",
		"devices.config.update",
		"switching.ports.list",
		"radius.users.list",
		"radius.users.create",
		"radius.users.update",
		"radius.users.delete"
	])
);

/** An operation whose leaf is an alias of another: its entry in the report is that operation's (`dns.forward.list` is `dns.records.list`). */
const ALIASES = Object.freeze({ "dns.forward.list": "dns.records.list" });

/** The official-only operations: their leaves always walk confined to the official lane (the table's static-DNS delete rows are not reached). */
const OFFICIAL_CONFINED = Object.freeze(new Set(["dns.records.create", "dns.records.update", "dns.records.delete"]));

/**
 * The operation names the report lists, in table order.
 * @param {ReadonlyArray<{ op: string }>} [table]
 * @returns {string[]}
 */
export function operationNames(table = ROWS) {
	return [...new Set(table.map((row) => row.op))].filter((op) => !CLOSURE_OWNED.test(op));
}

/**
 * Builds the `operations` block.
 * @param {{ controller?: object|null, official?: boolean, endpointVersion?: string|null }} report the probed report
 * @param {object} [options]
 * @param {ReadonlyArray<object>} [options.table] the rows (default: the real table); the injection point for tests
 * @param {string} [options.siteKey]
 * @param {string} [options.epoch] the connection token the row cache is keyed to (`epochToken()`)
 * @param {{ get(site: string, op: string, token?: string): object|null }} [options.cache]
 * @param {{ get(site: string, op: string): object|null }} [options.log] the walk log
 * @param {ReadonlySet<string>} [options.migrated] the operations that go through the walk (default: `MIGRATED`)
 * @param {(op: string) => { lane: string }|null} [options.confine] the lane an id-bearing operation is confined to right now (the lane its
 *   ids came from), so the plan matches what the call would do
 * @returns {Promise<Record<string, object>>}
 */
export async function buildOperations(report, options = {}) {
	const { table = ROWS, siteKey = "default", epoch, cache = rowCache, log = walkLog, migrated = MIGRATED, confine = () => null } = options;
	const operations = {};
	for (const op of operationNames(table)) {
		let planned;
		let plannedSkipped;
		const lanes = lanesForOp(report, op);
		try {
			const plan = await walk(op, {
				table,
				controller: report?.controller ?? null,
				lanes,
				officialUsable: lanes.official,
				confine: confine(op) ?? (LEGACY_CONFINED.has(op) ? { lane: "legacy" } : OFFICIAL_CONFINED.has(op) ? { lane: "official" } : null),
				siteKey,
				epoch,
				cache,
				dryRun: true
			});
			planned = { first: plan.row.id, reason: plan.row.reason, order: plan.order };
			plannedSkipped = plan.skipped;
		} catch (error) {
			// No row can be tried on this instance (every row skipped): the plan says so, and the skipped list says why.
			planned = { first: null, reason: "none", order: [] };
			plannedSkipped = Array.isArray(error?.skipped) ? error.skipped : [];
		}
		const last = log.get(siteKey, op);
		operations[op] = last
			? {
					status: last.status,
					row: last.row,
					reason: last.reason,
					after: [...last.after],
					planned,
					attempts: last.attempts.map((attempt) => ({ ...attempt })),
					attemptCount: last.attemptCount ?? last.attempts.length,
					skipped: last.skipped.map((entry) => ({ ...entry })),
					error: last.error ? { ...last.error } : null,
					at: last.at
				}
			: {
					status: migrated.has(op) ? "untried" : "not-migrated",
					row: null,
					reason: null,
					after: [],
					planned,
					attempts: [],
					attemptCount: 0,
					skipped: plannedSkipped,
					error: null,
					at: null
				};
	}
	// An alias answers as the operation it runs, so the report cannot say "untried" for a leaf whose walk it has recorded.
	for (const [alias, target] of Object.entries(ALIASES)) {
		if (operations[alias] && operations[target]) operations[alias] = structuredClone(operations[target]);
	}
	return operations;
}
