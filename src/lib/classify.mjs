/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/classify.mjs
 *	@Date: 2026-12-09T23:59:44-08:00 (1796889584)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T20:06:34-08:00 (1797134794)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The refusal classifier: the one place that decides what an answer to one row's request means, for both lanes.
 *
 * - `answered`: a usable answer.
 * - `empty`: nothing was read. On a row with a `listAt`, a body with no array where the row says it is (an empty array is an answer). On a row whose empty answer is inconclusive, a 2xx empty list, or a body with no readable list (nothing, an envelope with no `data` array, or any other non-list object such as `{}`); `row.empty === "inconclusive"` is set on the `admins.list` rows
 *   only, because a complete admin list contains at least the caller. The walk moves on.
 * - `refused`: this route is not served here (404, 405, 400, or a legacy 2xx error envelope with an `api.err.*` code that is not an auth or
 *   site code). The walk moves to the next row. A create (`row.kind === "create"`) is refused only by a 404 or 405: its 400 or error envelope
 *   is terminal (`not-applied`), so a body the controller judged is never sent to another collection.
 * - `terminal`: the controller judged the request, or the request itself failed (401/403, any other 4xx, 5xx, a redirect, a network or
 *   TLS failure, shutdown). The walk stops and surfaces it; falling through to another row would hide it or repeat a write.
 *
 * Only an error that carries `route === row.id` counts as a refusal: the closure tags the errors of the row's own request, so a
 * configuration error that happens to be 404-shaped (the official site lookup, say) is terminal.
 *
 * `writeState` is `not-applied` when nothing was changed (a shutdown refusal before the row's request was dispatched included), `unknown` after a 5xx, a redirect, a timeout, a transport or TLS failure or a
 * shutdown that landed after the dispatch (the controller may have applied the write), and null for an answer. It is only meaningful for writes.
 *
 * A later page of a paged official read tags its error with `page`, 1-based (stage 6 must tag pages 1-based), and must NOT tag it with
 * `route`: a failure past the first page is terminal, because the route clearly exists, and an error with no `route` is terminal already.
 *
 * @typedef {{ outcome: "answered"|"empty"|"refused"|"terminal", writeState: "not-applied"|"unknown"|null, status: number|null, controllerCode: string|null, errorCode: string|null }} Classification
 *
 * What each API does differently is not decided here: the controller's refusal codes and error envelope (`AUTH_CODES`, `CODE_SHAPE`,
 * `v2CodesOf`, `envelopeError`, `listAtOf`, `isSessionCode`) are the controller drivers' (`drivers/controller.mjs`), the official's
 * validation-code rule the official driver's (`drivers/official.mjs`) — both re-exported here so the old imports keep working
 * (lib-unifi#63 step 5). The flow — which status means what — is the shared part and stays.
 */

import { findTlsPinError } from "./errors.mjs";
import { CODE_SHAPE, envelopeError, isSessionCode, listAtOf } from "./drivers/controller.mjs";
import { isValidationCode } from "./drivers/official.mjs";

export { AUTH_CODES, CODE_SHAPE, envelopeError, listAtOf, v2CodesOf } from "./drivers/controller.mjs";

const keepCode = (code) => (typeof code === "string" && CODE_SHAPE.test(code) ? code : null);

/**
 * Whether a body has no readable list: nothing at all, or an envelope-shaped object (`meta` or `data` present) whose `data` is not an array.
 * A bare non-list object (a single record) is not an envelope and is an answer.
 */
function unreadable(body) {
	if (body === null || body === undefined) return true;
	if (typeof body !== "object" || Array.isArray(body)) return false;
	return ("meta" in body || "data" in body) && !Array.isArray(body.data);
}

/** The array an answer carries, when it carries one: a bare array, or an object with a `data` array. */
function listOf(body) {
	if (Array.isArray(body)) return body;
	if (body && typeof body === "object" && Array.isArray(body.data)) return body.data;
	return null;
}

/** Builds a classification. */
const result = (outcome, writeState, status, controllerCode, errorCode) => ({
	outcome,
	writeState,
	status,
	controllerCode: keepCode(controllerCode),
	errorCode: typeof errorCode === "string" ? errorCode : null
});

/** The classification of an HTTP-shaped ApiError that came from the row's own request. */
function classifyStatus(error, row) {
	const { status, controllerCode: code } = error;
	const out = (outcome, writeState) => result(outcome, writeState, status ?? null, code, error.code);
	if (typeof status !== "number" || !Number.isFinite(status)) return out("terminal", "unknown");
	if (error.page > 1) return out("terminal", status >= 500 || status < 400 ? "unknown" : "not-applied");
	// A legacy auth or site code means the session, permission or site is wrong, not the route: it surfaces on any status. So does a v2
	// body's numeric errorCode of 401 or 403, whatever string code came with it.
	if (row.lane === "legacy" && (isSessionCode(code) || error.v2ErrorCode === 401 || error.v2ErrorCode === 403))
		return out("terminal", status >= 500 || (status >= 300 && status < 400) ? "unknown" : "not-applied");
	// A create moves on only when the route is not here (404, 405). A 400 or an error envelope is the controller judging the request, and
	// a create must not be repeated on another collection, so it surfaces as the controller's own answer.
	const create = row.kind === "create";
	if (status >= 200 && status < 300)
		return row.lane === "legacy" && !create ? out("refused", "not-applied") : out("terminal", "not-applied");
	if (status === 400 && create) return out("terminal", "not-applied");
	if (status === 400) {
		if (row.lane === "legacy") return out("refused", "not-applied");
		return isValidationCode(code) ? out("terminal", "not-applied") : out("refused", "not-applied");
	}
	if (status === 404 || status === 405) return out("refused", "not-applied");
	if (status >= 400 && status < 500) return out("terminal", "not-applied");
	return out("terminal", "unknown");
}

/** The classification of an error. */
function classifyError(error, row) {
	const pin = findTlsPinError(error);
	// The pin is checked before the socket is handed back, so nothing was written.
	if (pin) return result("terminal", "not-applied", null, null, pin.code);
	const name = error?.name;
	const errorCode = error?.code;
	if (name === "TransportError") {
		// A shutdown refusal before the request was dispatched wrote nothing. One raised after the row's own request was dispatched
		// (`dispatchedRoute === row.id`, set by the closure) may have followed a write that landed, so it is unknown like any other transport
		// failure. A dispatch of another row (a read made to build the body) says nothing about this row's write.
		const refusedBeforeSend = errorCode === "TRANSPORT_NOT_REGISTERED" && error.dispatchedRoute !== row.id;
		return result("terminal", refusedBeforeSend ? "not-applied" : "unknown", null, null, errorCode);
	}
	if (name === "ValidationError" || name === "AuthError" || name === "CapabilityError")
		return result("terminal", "not-applied", null, null, errorCode);
	if (name === "ApiError") {
		// Only the row's own request can refuse the row.
		if (error.route !== row.id) return result("terminal", "not-applied", error.status ?? null, error.controllerCode, errorCode);
		return classifyStatus(error, row);
	}
	return result("terminal", "unknown", null, null, typeof errorCode === "string" ? errorCode : null);
}

/**
 * Classifies one answer or one error for a row.
 * @param {{ error: unknown } | { body: unknown }} input what the row's request produced
 * @param {{ row: { id: string, lane: string, path?: string|null, empty?: string, listAt?: string } }} context
 * @returns {Classification}
 */
export function classify(input, { row }) {
	if (input && "error" in input) return classifyError(input.error, row);
	const body = input?.body;
	const envelope = envelopeError(body, row);
	if (envelope) return classifyError(envelope, row);
	// A row that says where its list is (`listAt`) answers nothing when there is no array there, so the walk moves on; an empty array is an
	// empty list and an answer.
	if (row.listAt && listAtOf(body, row.listAt) === null) return result("empty", null, 200, null, null);
	// On a row whose empty answer is inconclusive, a 2xx body that is not a list (nothing, an envelope with no `data` array, a bare object
	// such as `{}` or `{ error: ... }`) is nothing read either, so it counts as empty.
	if (row.empty === "inconclusive" && (unreadable(body) || listOf(body) === null || listOf(body).length === 0))
		return result("empty", null, 200, null, null);
	return result("answered", null, 200, null, null);
}
