/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/radius/ops.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:00:00-08:00 (1796889600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { legacyOnly, requireLegacy, walkRead, walkWrite } from "../crud.mjs";
import { ROWS } from "../rows/table.mjs";
import { TransportError, ValidationError, isUnifiError } from "../errors.mjs";
import { isList } from "../transport/request.mjs";
import { CONTROLLER_CODE } from "./sync.mjs";
import { radiusRows } from "../normalize/radius.mjs";

/**
 * @fileoverview The RADIUS user operations on the shared walk, behind the `radius.users.*` leaves and `radius.users.sync.apply`. They are
 * legacy-only, so every walk is confined to the legacy lane. A call walks the three collections (v2 `radius/users`, `rest/radiususer`,
 * `rest/account`) by the controller's surface and version and moves on only after a clear refusal. A plan-based apply passes `family`, the
 * collection its plan was read from, and then never walks: the call is pinned to that collection's row.
 */

/**
 * The fixed message an error from a RADIUS call carries: what was asked and what came back, never the console's own text. The console's
 * answer to a RADIUS write can echo the password in any form, and a message is what gets printed and logged, so the text stays on
 * `error.body` (kept off the enumerable surface) and the message names only the request. A `TransportError` whose answer was not JSON gets
 * the same treatment: its message quotes the console's text, and the raw answer (and the status) stay on the error's non-enumerable `body`,
 * so a caller — `radius.users.sync.apply` included — can still report the answer that arrived.
 * @param {unknown} error
 * @returns {unknown} the same error, with its message and every cause's message fixed (an `ApiError` or an unparseable-body `TransportError`)
 */
function withoutConsoleText(error) {
	const where = (fixedError) =>
		fixedError.method ? `${fixedError.method} ${fixedError.url ?? ""}`.trim() : (fixedError.route ?? "the request");
	const fixed = (apiError) => {
		apiError.message = `${where(apiError)} answered ${apiError.status ?? "with no status"}`;
		// The controller's own text can echo a password, and `controllerCode` is enumerable: only a token-shaped code stays on the error,
		// the rest stays on `body`.
		if (typeof apiError.controllerCode === "string" && !CONTROLLER_CODE.test(apiError.controllerCode)) apiError.controllerCode = null;
	};
	const fixedTransport = (transportError) => {
		transportError.message = `${where(transportError)} answered ${transportError.status ?? "with no status"} with a body that is not JSON`;
	};
	// The cause chain at every level: a wrapped error's message is fixed wherever it is an `ApiError` (or an unparseable-body
	// `TransportError`), not only the first. Bounded: an error's cause chain is finite, and five links is more than the library builds.
	const walk = (current, depth = 0) => {
		if (!current || depth > 5) return;
		// By shape, not instanceof: the slothlet instance boundary does not keep class identity (see `isUnifiError`).
		if (isUnifiError(current, "API_ERROR")) fixed(current);
		else if (isUnifiError(current, "TRANSPORT_BODY_UNPARSEABLE")) fixedTransport(current);
		walk(current.cause, depth + 1);
	};
	walk(error);
	return error;
}

/** Rethrows the error with its message fixed: a `.catch` that returned it would resolve instead. */
const rethrow = (error) => {
	throw withoutConsoleText(error);
};

/** The legacy lane only: the official Integration API carries RADIUS profiles, not user accounts. */
const CONFINE = Object.freeze({ lane: "legacy" });

/** The leaf's own refusal when there is no legacy session to send on. */
const unavailable = (report) => legacyOnly("radius.users", report);

/**
 * The row of an operation in a collection (a pin), or null for a walk that is not pinned.
 * @param {string} op e.g. "radius.users.create"
 * @param {string|null|undefined} family e.g. "radius:account"
 * @returns {string|null}
 * @throws {ValidationError} VALIDATION_PLAN_INVALID when the family has no row for the operation
 */
function pinOf(op, family) {
	if (family === undefined || family === null) return null;
	const row = ROWS.find((candidate) => candidate.op === op && candidate.lane === "legacy" && candidate.family === family);
	if (!row) {
		throw new ValidationError(
			"VALIDATION_PLAN_INVALID",
			`radius.users.sync.apply plan: ${JSON.stringify(family)} is not a RADIUS collection`
		);
	}
	return row.id;
}

/**
 * Reads the site's RADIUS users.
 * @param {{ family?: string|null, withRow?: boolean, strict?: boolean }} [options] `family` pins the read to one collection; `withRow` answers the
 *   walk's result; `strict` refuses an answer that is not a list, or whose rows are not all users with a name (the sync's reads:
 *   `radius.users.list` itself does not pass it)
 * @returns {Promise<any[]|{ data: any[], row: { id: string, reason: string }, family: string }>} the rows
 * @throws {TransportError} TRANSPORT_BODY_UNPARSEABLE when `strict` is set and the 2xx body is not a list, or is a list in which any row is not
 *   an object with a `name` string (the row is not quoted)
 */
export async function listUsers(options = {}) {
	await requireLegacy("radius.users");
	const result = await walkRead("radius.users.list", {
		confine: CONFINE,
		paged: false,
		unavailable,
		pin: pinOf("radius.users.list", options.family),
		keepBody: options.strict === true
	}).catch(rethrow);
	// The body as it came is checked: the unwrapped rows read a `null` body as an empty list and pass a string or `{}` on as it is, and the sync
	// would plan every user as a create, or write against nothing, from an answer that said nothing about the users.
	if (options.strict === true && !isList(result.body)) {
		throw new TransportError("TRANSPORT_BODY_UNPARSEABLE", "the RADIUS user list answered with something that is not a list");
	}
	// A row that is not an object, or has no `name` string, can't be matched to a wanted user: the sync would plan that user as a create, or read a
	// live row as `gone`. A row with a name and no `_id`, and a row with an invalid or empty name, are still the sync's own `skip` entries.
	if (
		options.strict === true &&
		!result.data.every((row) => row !== null && typeof row === "object" && !Array.isArray(row) && typeof row.name === "string")
	) {
		throw new TransportError("TRANSPORT_BODY_UNPARSEABLE", "the RADIUS user list holds a row that is not a user");
	}
	if (!options.withRow) return result.data;
	return { data: result.data, row: result.row, family: ROWS.find((row) => row.id === result.row.id).family };
}

/**
 * Creates one or more RADIUS users.
 * @param {object|object[]} data one row or an array of rows
 * @param {{ dryRun?: boolean, family?: string|null }} [options]
 * @returns {Promise<object>}
 */
export async function createUsers(data, options = {}) {
	await requireLegacy("radius.users");
	const rows = radiusRows(data);
	return walkWrite(
		"radius.users.create",
		{
			input: rows,
			confine: CONFINE,
			unavailable,
			pin: pinOf("radius.users.create", options.family),
			// A row that sends one request per user names the user and the controller's id for each, never the answer (it echoes x_password).
			batch: {
				size: rows.length,
				label: "RADIUS create",
				summarize: (body, index) => ({ name: rows[index]?.name ?? null, _id: body?.data?.[0]?._id ?? null })
			}
		},
		{ dryRun: options?.dryRun === true }
	).catch(rethrow);
}

/**
 * Updates one RADIUS user.
 * @param {string} id
 * @param {object|object[]} data
 * @param {{ dryRun?: boolean, family?: string|null }} [options]
 * @returns {Promise<object>}
 */
export async function updateUser(id, data, options = {}) {
	await requireLegacy("radius.users");
	return walkWrite(
		"radius.users.update",
		{ vars: { id }, input: radiusRows(data), confine: CONFINE, unavailable, pin: pinOf("radius.users.update", options.family) },
		{ dryRun: options?.dryRun === true }
	).catch(rethrow);
}

/**
 * Deletes one RADIUS user.
 * @param {string} id
 * @param {{ dryRun?: boolean, family?: string|null }} [options]
 * @returns {Promise<object>}
 */
export async function deleteUser(id, options = {}) {
	await requireLegacy("radius.users");
	return walkWrite(
		"radius.users.delete",
		{ vars: { id }, confine: CONFINE, unavailable, pin: pinOf("radius.users.delete", options.family) },
		{ dryRun: options?.dryRun === true }
	).catch(rethrow);
}
