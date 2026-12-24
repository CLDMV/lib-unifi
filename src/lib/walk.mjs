/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/walk.mjs
 *	@Date: 2026-12-10T00:00:12-08:00 (1796889612)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:31:07-08:00 (1796891467)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The refusal walk: runs one operation against its rows until one answers.
 *
 * Order: the cached row first, else a legacy row of the same family as a sibling operation's cached row, else the most specific covering
 * row, else the newest row; then the rest, newest to oldest (see `select.mjs`). A refusal moves to the next row, a terminal error stops
 * the walk and is rethrown as it came, with the attempts (and, for a write, `writeState`) added. The classifier (`classify.mjs`) decides
 * which is which.
 *
 * The walk sends nothing itself: the caller passes `send(row, { form, index })`, which returns the answer's body or throws, and (for a
 * derived row) `derive(row)`. Errors from `send` must be tagged with the row they belong to (`error.route = row.id`) to count as
 * refusals.
 *
 * Every real walk (not a dry run) leaves a record of its outcome in the instance's walk log (`session.mjs`), which the capabilities report's
 * `operations` block reads.
 *
 * Inside one row, payload forms (`row.forms`) are tried in order: a 400 or an error envelope moves to the next form of the same row; a
 * 404 or 405 skips the row's remaining forms. A batch row (`row.batch`, with `options.batch.size`) walks on its first request only; once
 * one request answers the row is pinned, and any later failure is a `BatchError`. A row whose empty answer is inconclusive moves on when
 * its 2xx list is empty, and the op is unavailable if no later row answers with data.
 *
 * When no row answers: two or more rows tried gives `CAPABILITY_UNAVAILABLE` carrying every attempt; exactly one row tried rethrows
 * that row's own error (with the attempts).
 *
 * The per-instance row cache holds only the row that answered (never a fallback row, `row.fallback`), keyed to the connection token (a 401 re-login keeps it; a probe that reads a different surface or version drops it); it is never written by a dry run or a terminal
 * error, and a refusal from the cached row evicts it.
 *
 * @typedef {{ row: string, lane: string, method: string|null, path: string|null, form: string|null, outcome: string, status: number|null,
 *   controllerCode: string|null, errorCode: string|null, reason: string, ms: number }} Attempt
 */

import { ROWS } from "./rows/table.mjs";
import { orderRows } from "./select.mjs";
import { classify, envelopeError } from "./classify.mjs";
import { epochToken, rowCache, walkLog } from "./session.mjs";
import { BatchError, CapabilityError, ValidationError, isUnifiError } from "./errors.mjs";

/** The failures whose whole message the library writes (the request, the failure's class and code): a batch's error may quote these. */
const OWN_TEXT_FAILURES = [
	"TRANSPORT_REQUEST_FAILED",
	"TRANSPORT_BODY_READ_FAILED",
	"TRANSPORT_BODY_TOO_LARGE",
	"TRANSPORT_BODY_UNPARSEABLE"
];

/** Whether a row is a read (anything else is a write whose state can be unknown after a failure). */
const isRead = (row) => row.kind === "read" || row.kind === "read-command";

/**
 * The payload forms a row tries, in order. A row with no forms has one body form (`[null]`). `allowed` narrows a row's forms to the ones the
 * caller can build (the fixed-IP write has no `with-network-id` form for a record with no `network_id`); it never adds or reorders one.
 * @param {{ forms?: string[] }} row
 * @param {string[]|null|undefined} [allowed]
 * @returns {(string|null)[]}
 */
export function formsOf(row, allowed = null) {
	const forms = Array.isArray(row.forms) ? row.forms : [];
	if (forms.length === 0) return [null];
	return Array.isArray(allowed) ? forms.filter((form) => allowed.includes(form)) : [...forms];
}

/** Adds plain data to an error without throwing when it cannot take it (a frozen or non-object throw). */
function annotate(error, fields) {
	if (error && typeof error === "object") {
		try {
			Object.assign(error, fields);
		} catch {
			// A frozen error keeps what it has; the walk's own result still reports the attempts.
		}
	}
	return error;
}

/**
 * The walk's own copy of an answer body (a structuredClone): no answer object is shared between the entries of a batch, the error that
 * carries one and the `answers` it reports — a caller who changes one must not change the others. Bodies the walk hands out otherwise
 * (the single-request `data`) keep the parsed object as it came.
 * @param {unknown} body
 * @returns {unknown}
 */
function cloneBody(body) {
	return body !== null && typeof body === "object" ? structuredClone(body) : body;
}

/** The skipped-row report entry. */
const skippedEntry = (row, why) => ({ row: row.id, why, ...(why === "not-ready" ? { blockedBy: row.blockedBy ?? null } : {}) });

/**
 * Runs an operation's rows until one answers.
 * @param {string} op the route-table leaf name
 * @param {object} options
 * @param {ReadonlyArray<object>} [options.table] the rows to walk (default: the real table); the injection point for tests
 * @param {import("./select.mjs").Controller|null} [options.controller] the report's `controller` block
 * @param {boolean} [options.readModifyWrite] the op reads then writes: confine it to one lane and allow family affinity
 * @param {string} [options.siteKey]
 * @param {string|(() => string)} [options.epoch] the connection token the cache is keyed to (`epochToken()`). A function is read
 *   each time the token is compared or written, so an answer that arrives after a probe saw a different controller is cached under the
 *   token of the connection that answered it, not the one the walk started under
 * @param {(row: object, context: { form: string|null, index: number }) => Promise<unknown>} [options.send] required unless `dryRun`
 * @param {(row: object, context: { siteKey: string }) => Promise<unknown>} [options.derive] computes a derived row; without it derived rows are skipped (a dry run keeps them, so the plan lists what the real call computes)
 * @param {{ official?: boolean, legacy?: boolean }} [options.lanes] lanes usable on this instance
 * @param {{ lane?: string, family?: string }|null} [options.confine] stay in a lane, and (legacy rows only) a family
 * @param {string|null} [options.pin] walk this row only (a plan-based apply pinned to the family its plan was read from)
 * @param {{ size: number, label?: string, summarize?: (body: unknown, index: number) => object }|null} [options.batch] the batch's request count, the name its `BatchError` message uses (default "batch") and what it keeps of each created row
 * @param {boolean} [options.officialUsable] the official lane is known to be usable (`/info` answered): its rows cover whatever Network
 *   version was read, so a cross-lane list read stays official-first when the version is unknown or below 9.0
 * @param {string[]|null} [options.forms] the payload forms the caller can build: a row tries its own `forms` that are listed here, in the row's order
 * @param {(event: { row: object, form: string|null, error: unknown, classification: object }) => void} [options.observe] called with the error of each
 *   request that failed (or whose body was an error envelope), as it came and how it was classified, so a caller can report a refused first form
 * @param {boolean} [options.dryRun] send nothing: report the row the walk would try first
 * @param {(row: object, context: { form: string|null }) => unknown} [options.plan] builds the dry-run plan on the first row
 * @param {{ get(site: string, op: string): object|null, set(site: string, op: string, entry: object): void, delete(site: string, op: string): void, entries(site: string): [string, object][] }} [options.cache]
 *   the row cache (default: this instance's `rowCache`); `entries` lists `[op, entry]` pairs for one site
 * @param {() => number} [options.now] clock in ms, for attempt durations
 * @param {{ set(site: string, op: string, record: object): void }} [options.log] where the last walk of the operation is recorded for the
 *   capabilities report (default: this instance's `walkLog`); a dry run records nothing
 * @returns {Promise<object>} `{ data, row: { id, reason }, form, attempts, skipped, order }`, or the dry-run plan
 * @throws {import("./errors.mjs").CapabilityError} CAPABILITY_UNAVAILABLE
 */
export async function walk(op, options = {}) {
	const { log = walkLog, siteKey = "default", dryRun = false } = options;
	if (dryRun) return runWalk(op, options);
	const confined = confineKeyOf(options.confine);
	/** A confined walk never replaces the record of an unconfined one: the unconfined list is what says which lane the ids came from. */
	const record = (entry) => {
		const existing = confined && typeof log.get === "function" ? log.get(siteKey, op) : null;
		if (existing && !existing.confined) return;
		log.set(siteKey, op, { ...entry, confined });
	};
	try {
		const result = await runWalk(op, options);
		record(answeredRecord(result));
		return result;
	} catch (error) {
		record(failedRecord(error));
		throw error;
	}
}

/** How many attempts a log record or a cache entry keeps (the last ones); a batch of thousands of requests must not be stored whole. */
export const KEPT_ATTEMPTS = 20;
const lastAttempts = (attempts) => (attempts.length > KEPT_ATTEMPTS ? attempts.slice(-KEPT_ATTEMPTS) : [...attempts]);

/** "lane" or "lane:family" for a confined walk, else null: the key a confined walk's cache entry and log record are kept under. */
function confineKeyOf(confine) {
	const parts = [confine?.lane, confine?.family].filter(Boolean);
	return parts.length > 0 ? parts.join(":") : null;
}

/** The ids of the rows that were tried and did not answer (refused, or answered empty where that is inconclusive), in order, once each. */
function afterOf(attempts, answered) {
	const ids = [];
	for (const a of attempts ?? []) {
		if ((a.outcome === "refused" || a.outcome === "empty") && a.row !== answered && !ids.includes(a.row)) ids.push(a.row);
	}
	return ids;
}

/** The report record of a walk that answered. */
function answeredRecord(result) {
	return {
		status: "answered",
		row: result.row.id,
		reason: result.row.reason,
		after: afterOf(result.attempts, result.row.id),
		attempts: lastAttempts(result.attempts),
		attemptCount: result.attempts.length,
		skipped: result.skipped,
		error: null,
		at: new Date().toISOString()
	};
}

/**
 * The text of an error as the report may carry it: a walk's own `CAPABILITY_UNAVAILABLE` message (built from row ids and statuses), else
 * only the error's code or name. An API or transport error's own message names the request URL, which the report never carries.
 */
function safeMessage(error) {
	if (error?.name === "CapabilityError" && typeof error.message === "string") return error.message;
	return String(error?.code ?? error?.name ?? "error");
}

/** The report record of a walk that did not answer. */
function failedRecord(error) {
	const attempts = Array.isArray(error?.attempts) ? error.attempts : [];
	// A walk whose every attempt was refused (or empty where that is inconclusive) found nothing to serve the operation: it is
	// unavailable, even when a lone row's own error is what the caller got. `error` is a terminal error stopping the walk.
	const unserved =
		error?.code === "CAPABILITY_UNAVAILABLE" ||
		(attempts.length > 0 && attempts.every((a) => a.outcome === "refused" || a.outcome === "empty"));
	return {
		status: unserved ? "unavailable" : "error",
		row: null,
		reason: null,
		after: afterOf(error?.attempts, null),
		attempts: lastAttempts(attempts),
		attemptCount: attempts.length,
		skipped: Array.isArray(error?.skipped) ? error.skipped : [],
		error: { code: error?.code ?? null, status: typeof error?.status === "number" ? error.status : null, message: safeMessage(error) },
		at: new Date().toISOString()
	};
}

async function runWalk(op, options = {}) {
	const {
		table = ROWS,
		controller = null,
		siteKey = "default",
		epoch: epochOption = epochToken(), // read at call time: a different controller seen by the probe invalidates the cache
		send,
		derive = null,
		lanes,
		confine = null,
		pin = null,
		dryRun = false,
		plan = null,
		cache = rowCache,
		now = Date.now
	} = options;
	if (!dryRun && typeof send !== "function")
		throw new ValidationError("VALIDATION_WALK_SEND", "walk needs a send function unless it is a dry run");
	// A confined walk keeps its own cache entry: it sees fewer rows than the unconfined one, so its answer says nothing about where the
	// unconfined order should start.
	const confineKey = confineKeyOf(confine);
	const cacheOp = confineKey ? `${op}#${confineKey}` : op;
	const epochNow = () => (typeof epochOption === "function" ? epochOption() : epochOption);
	const batchSize = Number.isInteger(options.batch?.size) && options.batch.size > 0 ? options.batch.size : null;

	const byId = new Map(table.map((r) => [r.id, r]));
	const opRows = table.filter((r) => r.op === op);

	// --- candidates: not-ready, unusable lane, lane confinement (orderRows), then derived and family confinement ---
	const first = orderRows(opRows, controller, { lanes, confine: confine?.lane ? { lane: confine.lane } : null });
	const skipped = first.skipped.map(({ id, reason }) => skippedEntry(byId.get(id), reason));
	const skippedIds = new Set(first.skipped.map((s) => s.id));
	let remaining = opRows.filter((r) => !skippedIds.has(r.id));
	// Official families are coarse (the first path segment), so only legacy rows are confined by family.
	if (confine?.family) {
		const out = remaining.filter((r) => r.lane === "legacy" && r.family !== confine.family);
		for (const r of out) skipped.push(skippedEntry(r, "lane-confined"));
		remaining = remaining.filter((r) => !out.includes(r));
	}
	// A dry run (the report's plan) has no `derive`, and must still show a derived row the real call computes.
	if (!dryRun && typeof derive !== "function") {
		for (const r of remaining.filter((x) => x.derived)) skipped.push(skippedEntry(r, "derived"));
		remaining = remaining.filter((r) => !r.derived);
	}
	if (pin) {
		for (const r of remaining.filter((x) => x.id !== pin)) skipped.push(skippedEntry(r, "pinned"));
		remaining = remaining.filter((r) => r.id === pin);
	}
	const ordered = orderRows(remaining, controller, {
		lanes: { official: true, legacy: true },
		officialCovers: options.officialUsable === true
	});
	let walkRows = ordered.walk;
	let firstReason = pin ? "pinned" : ordered.reason;

	// --- the cached row, else family affinity ---
	let cachedId = null;
	if (walkRows.length > 0) {
		const entry = cache.get(siteKey, cacheOp);
		if (entry) {
			const known = byId.get(entry.rowId);
			if (entry.epoch !== epochNow() || !known) {
				// A token from another controller, or a row the table no longer has: not trusted, and gone (a dry run writes nothing).
				if (!dryRun) cache.delete(siteKey, cacheOp);
			} else if (walkRows.some((r) => r.id === entry.rowId)) {
				cachedId = entry.rowId;
				walkRows = [known, ...walkRows.filter((r) => r !== known)];
				// A pinned walk keeps saying so: the pin, not the cache, is why it starts there.
				if (!pin) firstReason = "cached";
			}
		}
		// Family affinity is for id-bearing and read-then-write ops only: an id belongs to the collection it came from. An operation with no
		// {id} (a list, a create) never takes it, confined or not: confinement restricts the lane, it does not tie the op to a family. A list
		// read also always follows the official-then-legacy order (Q6).
		const affine = options.readModifyWrite === true || walkRows.some((r) => r.path?.includes("{id}"));
		if (cachedId === null && affine) {
			const siblings = cache
				.entries(siteKey)
				.filter(
					([siblingOp, entry]) => siblingOp.split("#")[0] !== op && entry.epoch === epochNow() && byId.get(entry.rowId)?.lane === "legacy"
				)
				.sort(([, a], [, b]) => String(b.at).localeCompare(String(a.at)));
			for (const [, entry] of siblings) {
				const sibling = byId.get(entry.rowId);
				const match = walkRows.find((r) => r.lane === "legacy" && r.family === sibling.family);
				if (!match) continue;
				walkRows = [match, ...walkRows.filter((r) => r !== match)];
				// A pinned walk keeps saying so: the pin, not a sibling row, is why it starts there.
				if (!pin) firstReason = "family-affinity";
				break;
			}
		}
		// Fail closed: an op that takes an id, or reads then writes, never leaves the lane of the first row tried unless the caller said so.
		if (!confine?.lane && (options.readModifyWrite === true || walkRows.some((r) => r.path?.includes("{id}")))) {
			const lane = walkRows[0].lane;
			for (const r of walkRows.filter((x) => x.lane !== lane)) skipped.push(skippedEntry(r, "lane-confined"));
			walkRows = walkRows.filter((r) => r.lane === lane);
		}
	}
	const order = walkRows.map((r) => r.id);
	const write = walkRows.length > 0 && !isRead(walkRows[0]);

	/** @type {Attempt[]} */
	const attempts = [];
	const unavailable = (cause, hint) => {
		const tried = attempts.map((a) => `${a.row} (${a.outcome === "empty" ? "empty" : (a.status ?? a.errorCode ?? "failed")})`);
		const message = tried.length
			? `${op} is unavailable: tried ${tried.join(", ")}`
			: `${op} is unavailable: no usable row${skipped.length ? ` (${skipped.map((s) => `${s.row} ${s.why}`).join(", ")})` : ""}`;
		const error = new CapabilityError("CAPABILITY_UNAVAILABLE", message, {
			capability: op,
			hint: hint ?? null,
			...(cause ? { cause } : {})
		});
		return annotate(error, { attempts, skipped, ...(write ? { writeState: "not-applied" } : {}) });
	};

	if (walkRows.length === 0) throw unavailable(null, null);

	if (dryRun) {
		const row = walkRows[0];
		return {
			dryRun: true,
			row: { id: row.id, reason: firstReason },
			order,
			skipped,
			...(plan ? { plan: plan(row, { form: formsOf(row, options.forms)[0] ?? null }) } : {})
		};
	}

	/** Sends one request for a row (or computes a derived row), classifies it, and records the attempt. */
	async function once(row, form, index, reason) {
		const started = now();
		let body;
		let error;
		// The status box the transport writes the response's real status onto (see answer-status.mjs): the classifier answers every 2xx
		// body with its own 200, so an answered request's real status (a 201, a 204) rides here instead.
		const statusBox = {};
		try {
			body = row.derived ? await derive(row, { siteKey }) : await send(row, { form, index, statusBox });
			error = envelopeError(body, row);
		} catch (caught) {
			error = caught ?? new Error("the request failed with no error");
		}
		const c = error == null ? classify({ body }, { row }) : classify({ error }, { row });
		attempts.push({
			row: row.id,
			lane: row.lane,
			method: row.derived ? null : (row.method ?? null),
			path: row.derived ? null : (row.path ?? null),
			form,
			outcome: c.outcome,
			status: c.status,
			controllerCode: c.controllerCode,
			errorCode: c.errorCode,
			reason,
			ms: now() - started
		});
		if (error != null) options.observe?.({ row, form, error, classification: c });
		// The answer's real status when the transport read one (a body path that got a response), else the classifier's.
		const status = typeof statusBox.status === "number" ? statusBox.status : c.status;
		return { c, body, error, status };
	}

	let firstError = null;
	let lastError = null;
	for (const row of walkRows) {
		const reason = attempts.length === 0 ? firstReason : "fallback";
		for (const form of formsOf(row, options.forms)) {
			const { c, body, error, status } = await once(row, form, 0, reason);
			if (c.outcome === "terminal") {
				throw annotate(error, { attempts, skipped, ...(isRead(row) ? {} : { writeState: c.writeState }) });
			}
			if (c.outcome === "answered") {
				const entry = { rowId: row.id, epoch: epochNow(), reason, attempts: lastAttempts(attempts), at: new Date().toISOString() };
				// A write that got here past a 400 or an error envelope was refused for something about that request, not because the route is
				// absent, so the row that took it is not remembered for the next write. (A 404 or 405 says the route is not there.)
				const pastSoftRefusal =
					!isRead(row) && attempts.some((a) => a.row !== row.id && a.outcome === "refused" && a.status !== 404 && a.status !== 405);
				// A fallback row is never remembered as the place to start: it answers only because the main row refused, and the next call asks the main row first.
				if (!pastSoftRefusal && !row.fallback) cache.set(siteKey, cacheOp, entry);
				const result = { row: { id: row.id, reason }, form, skipped, order };
				if (!(row.batch && batchSize)) return { data: body, status, ...result, attempts };
				// The first request answered: the row is pinned for the rest of the batch. A later failure never switches collection.
				const bodies = [body];
				const statuses = [status];
				// The console's answer to each request sent, in order, the failed one included (nulls when no answer arrived). It rides the
				// BatchError non-enumerably: the bodies can echo passwords, and a message or a log of the error must not. Each answer is its
				// own copy: no object is shared between the entries, the error and `answers`.
				const answers = [{ status, body: cloneBody(body) }];
				for (let index = 1; index < batchSize; index += 1) {
					const next = await once(row, form, index, reason);
					if (next.c.outcome !== "answered" && next.c.outcome !== "empty") {
						answers.push({ status: next.error?.status ?? null, body: cloneBody(next.error?.body ?? null) });
						const created = bodies.map((b, i) => ({ index: i, ...(options.batch.summarize?.(b, i) ?? {}) }));
						const named = created.map((entry) => entry.name ?? `#${entry.index + 1}`).join(", ");
						const label = options.batch.label ?? "batch";
						// A transport failure is quoted, its text is the library's own. The console's text is never quoted here (it can echo passwords): it stays on the cause's non-enumerable `body`
						// (the message a RADIUS leaf fixes, the raw text an unparseable answer leaves on `error.body`).
						const why = OWN_TEXT_FAILURES.some((code) => isUnifiError(next.error, code)) ? ` (${next.error.message})` : "";
						const batchError = new BatchError(`${label} stopped at row ${index + 1} of ${batchSize}${why}; created before it: ${named}`, {
							created,
							failedIndex: index,
							total: batchSize,
							answers,
							cause: next.error
						});
						throw annotate(batchError, { attempts, skipped, writeState: next.c.writeState });
					}
					bodies.push(next.body);
					statuses.push(next.status);
					answers.push({ status: next.status, body: cloneBody(next.body) });
				}
				return { data: bodies, statuses, ...result, attempts };
			}
			if (c.outcome === "empty") break;
			// A refusal. The cached row refusing evicts it before the walk goes on.
			if (cachedId === row.id) {
				cache.delete(siteKey, cacheOp);
				cachedId = null;
			}
			firstError ??= error;
			lastError = error;
			// 404 and 405 say the route is not here: the row's other forms would say the same. A 400 or an envelope may be about the form.
			if (c.status === 404 || c.status === 405) break;
		}
	}

	// Nothing answered.
	const tried = new Set(attempts.map((a) => a.row));
	if (tried.size === 1 && lastError) {
		throw annotate(lastError, { attempts, skipped, ...(write ? { writeState: "not-applied" } : {}) });
	}
	const idRoutes =
		attempts.length > 0 && attempts.every((a) => a.outcome === "refused" && a.status === 404 && byId.get(a.row)?.path?.includes("{id}"));
	throw unavailable(firstError, idRoutes ? "every route answered 404 for this id: the record may not exist" : null);
}
