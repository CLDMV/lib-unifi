/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/radius/users/sync/apply.mjs
 *	@Date: 2026-12-09T15:27:07-08:00 (1796858827)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T21:19:52-08:00 (1796879992)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { self } from "@cldmv/slothlet/runtime";
import { ValidationError, findTlsPinError, isUnifiError } from "../../../../lib/errors.mjs";
import { createUsers, deleteUser, listUsers, updateUser } from "../../../../lib/radius/ops.mjs";
import {
	comparePassword,
	currentOf,
	passwordsFor,
	readSyncApplyOptions,
	safeError,
	validateSyncPlan
} from "../../../../lib/radius/sync.mjs";

/** The entry's own copy of an answer body (a structuredClone): no object is shared between entries, the error and `answers`. */
const cloneAnswer = (body) => (body !== null && typeof body === "object" ? structuredClone(body) : body);

/**
 * @fileoverview `radius.users.sync.apply(plan, users, options)` — the write side of the RADIUS user sync: takes a plan
 * from `radius.users.sync.plan` and the same `users` array it was made from, checks both, and writes the `create`,
 * `update` and `delete` entries with the same request shapes as `radius.users.create`, `radius.users.update` and `radius.users.delete`, pinned to
 * the collection the plan was read from (`plan.family`): nothing walks to another collection, and a refused write is reported for its entry. Each
 * collection keeps its own request shape (one array POST on the UniFi OS lanes, one POST per row with a
 * `BatchError` on the standalone `legacy` lane). `unchanged`, `extra` and `skip` entries are not written.
 * The plan carries no password, so the passwords come from `users` (matched by name; each create and update entry needs
 * one). Every other attribute written is the plan's own `desired` value, so a changed `users` entry cannot change what is
 * sent. The plan is checked before anything is sent: its shape, and that it holds a `delete` only when it was made with `prune`.
 * Writes go creates first, then updates, then deletes. The rows are read once before writing and each entry is
 * dropped as `stale` (not written) when the controller no longer matches the plan: a create whose name now exists
 * (`name-exists`), an update or delete whose row is gone (`gone`), a delete whose name more than one row now holds, case aside (`duplicate-existing`), or an update whose attributes or password comparison
 * changed (`current-changed`). Creates go out in batches of `options.batchSize` (an integer 1-100, default 25) rows per
 * `radius.users.create` call. A batch with a `failed` or `unknown` entry halts the run unless `options.continueOnError`
 * is true: the entries not yet sent are `not-attempted` (reason `halted`). A standalone-lane create batch that fails partway
 * leaves the rows after the failed one `not-attempted` (reason `batch-stopped`).
 * A transport error (the request failed or timed out, or the answer was unreadable) is `status: "unknown"`: the write
 * may or may not have happened and it is never retried here; list the users again before trying that entry again.
 * A controller rejection is `failed`; on the UniFi OS lanes a rejected create batch fails every row of that batch,
 * because the controller answers the array as one request. Nothing a single entry does throws out of the call.
 * These results contain passwords — the dry run's requests are the real ones, and a written or failed entry carries `answer:
 * { status, body }`, the console's own answer, which can echo a password back — so they should not be logged whole. A failed write is
 * reported as `error: { name, code, status, controllerCode, message }` and nothing else: no console text in the message, no `cause`.
 * `controllerCode` is kept only when it has the shape `api.err.<token>` (otherwise null), and any of `name`, `code` and `controllerCode`
 * that holds one of the run's passwords (a substring for 4 or more characters, a whole dot-separated segment for fewer) is replaced by
 * `Error` or null and `message` is fixed text built from `name`, `code` and `status`. (Replacing a password inside the console's text
 * cannot be made reliable: it can come back cut off, escaped or encoded.) With `{ dryRun: true }` nothing with a side effect is sent: the
 * answer is `{ dryRun: true, plan, requests }` (`plan` is the plan you passed; `requests` holds each leaf's dry-run answer
 * for the entries a real run would write; stale entries are not checked and nothing is ordered or halted).
 * The plan is also refused when it was made on another lane than this instance uses (`endpointVersion`), when `users` repeats a name
 * or two names that differ only by case, and when a `delete` entry's name is in `users` (compared without regard to case).
 * An update always sends the row's password (no source says a lane accepts a body without it), so when a row does not list its
 * password, the plan puts `password` in `changes` for every update of that row, and `rewriteUnknownPasswords: false` cannot prevent it.
 * @param {object} plan a plan from `radius.users.sync.plan`
 * @param {{ name: string, password: string }[]} users the desired users the plan was made from
 * @param {{ dryRun?: boolean, batchSize?: number, continueOnError?: boolean }} [options]
 * @returns {Promise<object>} the dry-run answer above, or
 *   `{ ok, created, updated, deleted, failed, stale, unknown, notAttempted, results }` where each result (in the plan's order)
 *   is `{ name, action, id, status: "applied"|"failed"|"stale"|"unknown"|"not-attempted", reason?, error?, answer? }` — `answer` is
 *   `{ status, body }`, the console's own answer, on every entry whose write was answered;
 *   `ok` is true only when every written entry applied
 * @throws {ValidationError} VALIDATION_PLAN_INVALID, VALIDATION_PLAN_OPTIONS or VALIDATION_SYNC_INPUT
 * @throws {CapabilityError} when the legacy path is unavailable
 * @throws {TransportError} TRANSPORT_BODY_UNPARSEABLE when the user list read (the same read for a dry run) answers with something that is not a list, or with a list in which a row is not an object with a `name` string; nothing was written
 */
export default async function apply(plan, users, options = {}) {
	const { dryRun, batchSize, continueOnError } = readSyncApplyOptions(options);
	const checked = validateSyncPlan(plan);
	const writing = checked.entries.filter((entry) => ["create", "update", "delete"].includes(entry.action));
	const passwords = passwordsFor(writing, users);
	if (writing.length === 0) {
		return dryRun
			? { dryRun: true, plan, requests: [] }
			: { ok: true, created: 0, updated: 0, deleted: 0, failed: 0, stale: 0, unknown: 0, notAttempted: 0, results: [] };
	}
	const secrets = [...passwords.values()];
	const caps = await self.capabilities();
	if (checked.endpointVersion !== (caps.endpointVersion ?? null)) {
		throw new ValidationError(
			"VALIDATION_PLAN_INVALID",
			"radius.users.sync.apply plan: it was made on another controller lane than this instance uses; plan again"
		);
	}
	// Every call below is pinned to the collection the plan was read from: nothing walks to another one (a plan's ids and diff belong to it).
	const family = checked.family;
	const rows = await listUsers({ family, strict: true });
	const present = Array.isArray(rows) ? rows.filter((row) => row && typeof row === "object" && !Array.isArray(row)) : [];
	const byId = new Map(present.filter((row) => typeof row._id === "string").map((row) => [row._id, row]));
	const holders = new Map();
	for (const row of present) holders.set(String(row.name).toLowerCase(), (holders.get(String(row.name).toLowerCase()) ?? 0) + 1);

	const createBody = (entry) => {
		const { vlan, tunnelType, tunnelMediumType } = entry.desired;
		return {
			name: entry.name,
			x_password: passwords.get(entry.name),
			...(tunnelType === null ? {} : { tunnel_type: tunnelType, tunnel_medium_type: tunnelMediumType }),
			...(vlan === null ? {} : { vlan })
		};
	};
	const updateBody = (entry, row) => {
		const { vlan, tunnelType, tunnelMediumType } = entry.desired;
		const body = {
			_id: entry.id,
			name: entry.name,
			x_password: passwords.get(entry.name),
			tunnel_type: tunnelType ?? row?.tunnel_type,
			tunnel_medium_type: tunnelMediumType ?? row?.tunnel_medium_type,
			vlan: vlan ?? row?.vlan,
			filter_ids: row?.filter_ids,
			group_policy: row?.group_policy
		};
		// Only keys the row or the plan has: an undefined key is not sent.
		return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined && value !== null));
	};
	const chunks = (list) =>
		Array.from({ length: Math.ceil(list.length / batchSize) }, (_, i) => list.slice(i * batchSize, (i + 1) * batchSize));
	const creates = writing.filter((entry) => entry.action === "create");
	const updates = writing.filter((entry) => entry.action === "update");
	const deletes = writing.filter((entry) => entry.action === "delete");

	if (dryRun) {
		const requests = [];
		const ask = async (run) => {
			try {
				requests.push(await run());
			} catch (error) {
				requests.push({ dryRun: true, error: safeError(error, secrets) });
			}
		};
		for (const chunk of chunks(creates)) await ask(() => createUsers(chunk.map(createBody), { dryRun: true, family }));
		for (const entry of updates) await ask(() => updateUser(entry.id, [updateBody(entry, byId.get(entry.id))], { dryRun: true, family }));
		for (const entry of deletes) await ask(() => deleteUser(entry.id, { dryRun: true, family }));
		return { dryRun: true, plan, requests };
	}

	const results = new Map(writing.map((entry) => [entry.name, null]));
	const settle = (entry, outcome) => results.set(entry.name, { name: entry.name, action: entry.action, id: entry.id, ...outcome });
	const stale = (entry) => {
		if (entry.action === "create") return holders.has(entry.name.toLowerCase()) ? "name-exists" : null;
		const row = byId.get(entry.id);
		if (!row || row.name !== entry.name) return "gone";
		// A name held by more than one live row (case aside) is ambiguous: nothing is deleted.
		if (entry.action === "delete") return holders.get(entry.name.toLowerCase()) > 1 ? "duplicate-existing" : null;
		const now = currentOf(row);
		const same = ["vlan", "tunnelType", "tunnelMediumType"].every((key) => now[key] === entry.current[key]);
		return same && comparePassword(row, passwords.get(entry.name)) === entry.passwordChanged ? null : "current-changed";
	};
	let halted = false;
	// A pin mismatch means the controller is not the one that was pinned: it is a plain failure (nothing was sent) and
	// it halts the run whatever `continueOnError` says, since every later request would meet the same key.
	const outcome = (error) => {
		if (findTlsPinError(error)) halted = true;
		// The console's own answer rides the entry when one arrived: an ApiError carries it on its non-enumerable `body`, and so does a
		// `TransportError` whose answer was not JSON (the raw text is on `body` there — an answer did arrive, even unreadable). A request
		// that got no answer at all (a timeout, a refused key) carries none. Every body is this entry's own copy: nothing is shared with
		// the error or another entry.
		const answered = isUnifiError(error, "API_ERROR")
			? { status: error.status ?? null, body: error.body ?? null }
			: isUnifiError(error, "TRANSPORT_BODY_UNPARSEABLE")
				? { status: error.status ?? null, body: error.body ?? null }
				: null;
		const answer = answered ? { status: answered.status, body: cloneAnswer(answered.body) } : null;
		return {
			status: error?.name === "TransportError" ? "unknown" : "failed",
			error: safeError(error, secrets),
			...(answer ? { answer } : {})
		};
	};
	const bad = (entry) => ["failed", "unknown"].includes(results.get(entry.name)?.status);

	const runnable = (list) => {
		const ready = [];
		for (const entry of list) {
			const reason = halted ? null : stale(entry);
			if (halted) settle(entry, { status: "not-attempted", reason: "halted" });
			else if (reason) settle(entry, { status: "stale", reason });
			else ready.push(entry);
		}
		return ready;
	};

	for (const chunk of chunks(runnable(creates))) {
		if (halted) {
			for (const entry of chunk) settle(entry, { status: "not-attempted", reason: "halted" });
			continue;
		}
		try {
			const sent = await createUsers(chunk.map(createBody), { dryRun: false, family });
			chunk.forEach((entry, index) => {
				const answered = sent.results ? sent.results[index] : sent;
				const rowsBack = answered?.response?.data;
				const made = Array.isArray(rowsBack)
					? (rowsBack.find((row) => row?.name === entry.name) ?? (chunk.length === 1 ? rowsBack[0] : null))
					: null;
				// The console answered the write with 2xx: the answer is the console's own status and body, one per request on a
				// one-request-per-row lane and the same one for every entry of an array write — each entry its own copy.
				settle(entry, {
					status: "applied",
					answer: { status: answered?.status ?? null, body: cloneAnswer(answered?.response ?? null) },
					...(typeof made?._id === "string" ? { id: made._id } : {})
				});
			});
		} catch (error) {
			if (error?.code === "BATCH_PARTIAL") {
				const failedAt = error.failedIndex;
				chunk.forEach((entry, index) => {
					if (index < failedAt)
						settle(entry, {
							status: "applied",
							// The console's answer to that row's own request (the BatchError carries one per request sent), this entry's own copy.
							...(error.answers?.[index]
								? { answer: { status: error.answers[index].status ?? null, body: cloneAnswer(error.answers[index].body ?? null) } }
								: {}),
							...(typeof error.created?.[index]?._id === "string" ? { id: error.created[index]._id } : {})
						});
					else if (index === failedAt) settle(entry, outcome(error.cause ?? error));
					else settle(entry, { status: "not-attempted", reason: "batch-stopped" });
				});
			} else if (family === "radius:account") {
				// One POST per row: the first row failed and nothing after it was sent.
				chunk.forEach((entry, index) =>
					index === 0 ? settle(entry, outcome(error)) : settle(entry, { status: "not-attempted", reason: "batch-stopped" })
				);
			} else {
				for (const entry of chunk) settle(entry, outcome(error));
			}
		}
		if (!continueOnError && chunk.some(bad)) halted = true;
	}

	for (const entry of runnable(updates)) {
		if (halted) {
			settle(entry, { status: "not-attempted", reason: "halted" });
			continue;
		}
		try {
			const done = await updateUser(entry.id, [updateBody(entry, byId.get(entry.id))], { dryRun: false, family });
			settle(entry, { status: "applied", answer: { status: done.status ?? null, body: cloneAnswer(done.response ?? null) } });
		} catch (error) {
			settle(entry, outcome(error));
			if (!continueOnError) halted = true;
		}
	}

	for (const entry of runnable(deletes)) {
		if (halted) {
			settle(entry, { status: "not-attempted", reason: "halted" });
			continue;
		}
		try {
			const done = await deleteUser(entry.id, { dryRun: false, family });
			settle(entry, { status: "applied", answer: { status: done.status ?? null, body: cloneAnswer(done.response ?? null) } });
		} catch (error) {
			settle(entry, outcome(error));
			if (!continueOnError) halted = true;
		}
	}

	const list = writing.map((entry) => results.get(entry.name));
	const count = (status, action) =>
		list.filter((result) => result.status === status && (action === undefined || result.action === action)).length;
	return {
		ok: count("applied") === list.length,
		created: count("applied", "create"),
		updated: count("applied", "update"),
		deleted: count("applied", "delete"),
		failed: count("failed"),
		stale: count("stale"),
		unknown: count("unknown"),
		notAttempted: count("not-attempted"),
		results: list
	};
}
