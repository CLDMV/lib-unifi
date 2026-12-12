/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/classify.mjs
 *	@Date: 2026-12-09T23:59:44-08:00 (1796889584)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:02:31-08:00 (1796889751)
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
 */

import { ApiError, findTlsPinError } from "./errors.mjs";

/** `meta.msg` codes that mean the session or the permission is wrong, not the route: every row would say the same. */
export const AUTH_CODES = Object.freeze(["api.err.LoginRequired", "api.err.NoPermission", "api.err.Unauthorized"]);

/** The site is wrong, so every row would say the same. */
const NO_SITE_CONTEXT = "api.err.NoSiteContext";

/** A controller code is kept in an attempt record only when it has this shape; free text can carry names, tokens or ids. */
export const CODE_SHAPE = /^api\.[A-Za-z0-9_.-]{1,96}$/;

/**
 * The controller code and numeric error code of a `/v2/api/` body: the body's own `code` string when it has the controller-code shape
 * (`api.err.NoPermission`), else the `errorCode` as text; and the numeric `errorCode` apart, so a 401 or 403 in it is never lost.
 * @param {any} body
 * @returns {{ controllerCode: string|null, v2ErrorCode: number|null }}
 */
export function v2CodesOf(body) {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { controllerCode: null, v2ErrorCode: null };
	const numeric = Number(body.errorCode);
	const v2ErrorCode = body.errorCode != null && Number.isFinite(numeric) ? numeric : null;
	const shaped = typeof body.code === "string" && CODE_SHAPE.test(body.code) ? body.code : null;
	return { controllerCode: shaped ?? (body.errorCode != null ? String(body.errorCode) : null), v2ErrorCode };
}

const keepCode = (code) => (typeof code === "string" && CODE_SHAPE.test(code) ? code : null);

/** Whether a legacy envelope code names the session, the permission or the site. */
const isSessionCode = (code) => code === NO_SITE_CONTEXT || AUTH_CODES.includes(code);

/**
 * Whether a body has no readable list: nothing at all, or an envelope-shaped object (`meta` or `data` present) whose `data` is not an array.
 * A bare non-list object (a single record) is not an envelope and is an answer.
 */
function unreadable(body) {
	if (body === null || body === undefined) return true;
	if (typeof body !== "object" || Array.isArray(body)) return false;
	return ("meta" in body || "data" in body) && !Array.isArray(body.data);
}

/**
 * The array a row's answer holds where the row says it is (`row.listAt`): the body itself for `"$"`, else the array under that key of an
 * object body. Null when it is not an array there.
 * @param {any} body
 * @param {string} listAt
 * @returns {any[]|null}
 */
export function listAtOf(body, listAt) {
	const found = listAt === "$" ? body : body !== null && typeof body === "object" && !Array.isArray(body) ? body[listAt] : undefined;
	return Array.isArray(found) ? found : null;
}

/** The array an answer carries, when it carries one: a bare array, or an object with a `data` array. */
function listOf(body) {
	if (Array.isArray(body)) return body;
	if (body && typeof body === "object" && Array.isArray(body.data)) return body.data;
	return null;
}

/**
 * Builds the ApiError for a legacy 2xx answer whose body is really a failure: a `meta.rc: "error"` envelope, or a `/v2/api/` body with an
 * `errorCode`. The error is tagged with the row and carries no part of the body except the controller's own code.
 * @param {unknown} body
 * @param {{ id: string, lane: string, path?: string|null }} row
 * @returns {ApiError|null} null when the body is not a failure (or the row is official)
 */
export function envelopeError(body, row) {
	if (row.lane !== "legacy" || !body || typeof body !== "object") return null;
	let code;
	let v2ErrorCode = null;
	if (body.meta?.rc === "error") code = typeof body.meta.msg === "string" ? body.meta.msg : null;
	else if (typeof row.path === "string" && row.path.startsWith("v2/api/") && !Array.isArray(body) && body.errorCode != null)
		({ controllerCode: code, v2ErrorCode } = v2CodesOf(body));
	else return null;
	return Object.assign(
		new ApiError(200, code, `${row.id} answered 200 with an error ${body.meta?.rc === "error" ? "envelope" : "code"}`, { body }),
		{
			route: row.id,
			v2ErrorCode
		}
	);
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
		return typeof code === "string" && code.includes(".validation.") ? out("terminal", "not-applied") : out("refused", "not-applied");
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
