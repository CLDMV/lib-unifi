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

/** Operations the closures run themselves (login, detection, Protect): rows for the record, never walked. */
const CLOSURE_OWNED = /^(session|detect|protect)\./;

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
 * @param {string} [options.epoch] the session epoch token the row cache is keyed to
 * @param {{ get(site: string, op: string, token?: string): object|null }} [options.cache]
 * @param {{ get(site: string, op: string): object|null }} [options.log] the walk log
 * @returns {Promise<Record<string, object>>}
 */
export async function buildOperations(report, options = {}) {
	const { table = ROWS, siteKey = "default", epoch, cache = rowCache, log = walkLog } = options;
	const lanes = {
		official: report?.official === true,
		legacy: report?.endpointVersion !== null && report?.endpointVersion !== undefined
	};
	const operations = {};
	for (const op of operationNames(table)) {
		let planned;
		let plannedSkipped;
		try {
			const plan = await walk(op, { table, controller: report?.controller ?? null, lanes, siteKey, epoch, cache, dryRun: true });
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
					skipped: last.skipped.map((entry) => ({ ...entry })),
					error: last.error ? { ...last.error } : null,
					at: last.at
				}
			: { status: "untried", row: null, reason: null, after: [], planned, attempts: [], skipped: plannedSkipped, error: null, at: null };
	}
	return operations;
}
