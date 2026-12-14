/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/classify.mjs
 *	@Date: 2026-12-09T23:59:44-08:00 (1796889584)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T20:45:32-08:00 (1797137132)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The refusal classifier: the one place that decides what an answer to one row's request means, for both lanes.
 *
 * - `answered`: a usable answer.
 * - `wrong-data`: the route is there and spoke, but the answer is not the data the row says it can't do without (`row.valid`): no list where
 *   the row puts it, no row in it with the one field it can't do without, or (the same thing on the transport level) a 2xx whose text is not
 *   JSON. The walk moves on to the next row, like a refusal; a write ends there as `unknown`.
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
 * @typedef {{ outcome: "answered"|"wrong-data"|"empty"|"refused"|"terminal", writeState: "not-applied"|"unknown"|null, status: number|null, controllerCode: string|null, errorCode: string|null }} Classification
 *
 * What each API does differently is not decided here: the controller's refusal codes and error envelope (`AUTH_CODES`, `CODE_SHAPE`,
 * `v2CodesOf`, `envelopeError`, `listAtOf`, `isSessionCode`) are the controller drivers' (`drivers/controller.mjs`), the official's
 * validation-code rule the official driver's (`drivers/official.mjs`) — both re-exported here so the old imports keep working
 * (lib-unifi#63 step 5). The flow — which status means what — is the shared part and stays.
 */

import { findTlsPinError } from "./errors.mjs";
import { CODE_SHAPE, envelopeError, isSessionCode, listAtOf } from "./drivers/controller.mjs";
import { isValidationCode } from "./drivers/official.mjs";
import { normalizeMac } from "./normalize/client.mjs";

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

/** Whether a row's operation changes state, which decides what an unusable transport answer does to it. */
const isWrite = (row) => row.kind === "create" || row.kind === "update" || row.kind === "delete" || row.kind === "action";

/** The first non-empty string among the candidates, or null — the device reader's own pick (devices/row.mjs). */
const firstText = (...values) => {
	for (const value of values) {
		if (typeof value === "string" && value.trim() !== "") return value.trim();
	}
	return null;
};

/**
 * Whether a list entry has the field the row can't do without (`row.valid.row` maps the field name to its shape). A MAC is the
 * required field because that is what the readers match on (lib-unifi#63 step 7a, r2 M5): an entry whose MAC the readers cannot
 * normalise does not count — a list where no row carries one is wrong data, not a list the reader skips row by row. The client rows'
 * shape (`mac`, on `stat/sta` and `rest/user`) reads the field the client reader reads — `row.mac` only (r4 L1): a row whose only
 * MAC sits in `macAddress` is wrong data, because the reader would drop every row. The device row's shape (`device-mac`, on
 * `stat/device`) reads the way the device reader reads it (r3 L4): `macAddress`, then `mac`, then the ucore row's `info.mac` — a
 * `stat/device` answer whose rows carry only `info.mac` is readable, so it counts. Any other shape is a non-empty string. An entry
 * without the field is dropped by the reader, as it is dropped today.
 */
function hasField(entry, spec) {
	const [field, shape] = Object.entries(spec)[0];
	if (shape === "device-mac") {
		const info = entry.unifi_device_info_from_ucore;
		const mac = firstText(entry.macAddress, entry.mac, info && typeof info === "object" ? info.mac : null);
		return normalizeMac(mac ?? "") !== null;
	}
	if (shape === "mac") return normalizeMac(entry.mac ?? "") !== null;
	const value = entry[field];
	return typeof value === "string" && value.length > 0;
}

/**
 * Whether a body is not the data the row says it can't do without (`row.valid`): no list where the row puts it (a bare array when the spec
 * says `$`, else the named key — the answer arrives as an envelope on the wire and the readers see both shapes), or no entry in it that has
 * the one field it can't do without (lib-unifi#63 step 7a S7-1: the design's table — "a list where no row has the required field" is wrong —
 * with no carve-out for the MAC lists; a row without a valid MAC is skipped and recorded by the reader, as it is skipped today, which is
 * the design's "some rows don't have it" row, not this one). An EMPTY list in the right place is not wrong — it is right and empty, and
 * the rows below decide `empty` from it as today. A row without a `valid` spec is checked no further. Wrong data is its own outcome, not a
 * refusal.
 */
function wrongData(body, row) {
	const valid = row.valid;
	if (!valid) return false;
	let list = null;
	if (Array.isArray(body)) list = body;
	else if (valid.list !== "$" && body && typeof body === "object" && Array.isArray(body[valid.list])) list = body[valid.list];
	if (!Array.isArray(list)) return true;
	if (list.length === 0) return false;
	return !list.some((entry) => entry && typeof entry === "object" && hasField(entry, valid.row));
}

/**
 * A session or permission refusal is a certain close (lib-unifi#63 step 7a M7): the HTTP status 401 or 403, a v2 body's numeric
 * permission `errorCode` — the same signal classifyStatus reads, whatever string code came with it — or a legacy auth or site code.
 * All of them name the session or the permission, not the route, so they close on any status. The probe's family check reads the same
 * helper, so the classifier and the probe cannot disagree about what a certain close is.
 * @param {{ status?: number|null, v2ErrorCode?: number|null, controllerCode?: string|null }} error
 * @returns {boolean}
 */
export function isSessionOrPermission(error) {
	return (
		error?.status === 401 ||
		error?.status === 403 ||
		error?.v2ErrorCode === 401 ||
		error?.v2ErrorCode === 403 ||
		isSessionCode(error?.controllerCode)
	);
}

/** The classification of an HTTP-shaped ApiError that came from the row's own request. */
function classifyStatus(error, row) {
	const { status, controllerCode: code } = error;
	const out = (outcome, writeState) => result(outcome, writeState, status ?? null, code, error.code);
	if (typeof status !== "number" || !Number.isFinite(status)) return out("terminal", "unknown");
	if (error.page > 1) return out("terminal", status >= 500 || status < 400 ? "unknown" : "not-applied");
	// A legacy auth or site code means the session, permission or site is wrong, not the route: it surfaces on any status. So does a v2
	// body's numeric errorCode of 401 or 403, whatever string code came with it.
	if (row.lane === "legacy" && isSessionOrPermission(error))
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
	if (name === "TransportError" && errorCode === "TRANSPORT_BODY_NOT_JSON") {
		// The route answered 2xx with text that is not JSON: the route is there and spoke, its answer is just not the API's. Only the
		// row's own request on page 1 can say the row is wrong (lib-unifi#63 step 7a M7-1): a later page, or another request's answer
		// (the official site-id lookup, a detail read), ends the call as before — the row had half a list and the call never counts it
		// as "nothing fitted". A write ends there — the request was dispatched, so what it did is unknown.
		const own = error.route === row.id && !(error.page > 1);
		if (isWrite(row)) return result("terminal", own ? "unknown" : "not-applied", error.status ?? null, null, errorCode);
		return own
			? result("wrong-data", null, error.status ?? null, null, errorCode)
			: result("terminal", null, error.status ?? null, null, errorCode);
	}
	if (name === "TransportError" && errorCode === "TRANSPORT_PAGE_INCOMPLETE") {
		// An official page that is not a trustworthy listing (lib-unifi#63 step 7a S7-3): only the page-1 shape refusal of the row's own
		// request — no data/totalCount/count, the design's `{}` / "no list where it should be" — is wrong data, and the walk tries the
		// next route. A page whose shape held but cannot be trusted to be complete (a count mismatch, an empty page before `totalCount`,
		// an item without an id), a later page, or another request's page (the official site-id lookup) ends the call — the design's
		// "a gap ends the call and never counts as 'nothing fitted'" (r2 M1); a drift or repeat never arrives on page 1 with a route, so
		// it stays terminal. A write ends there — the request was dispatched, so what it did is unknown.
		const own = error.route === row.id && !(error.page > 1);
		if (isWrite(row)) return result("terminal", own ? "unknown" : "not-applied", error.status ?? null, null, errorCode);
		return own
			? result("wrong-data", null, error.status ?? null, null, errorCode)
			: result("terminal", null, error.status ?? null, null, errorCode);
	}
	if (name === "TransportError" && errorCode === "TRANSPORT_BODY_UNPARSEABLE") {
		// The status was read before the body was parsed (lib-unifi#63 step 7a, restored r2 H2): a 404 whose body is a page is a 404,
		// and the walk and the probe move on. #68's pinned rows keep the code and the hidden raw text; the classification follows the
		// status the way an ApiError's does, for the row's own request only — another request's unreadable body says nothing about this
		// row, and nothing of it was sent, so the write state is `not-applied` like the other branches' foreign arm (r2 review). A body
		// with no status keeps the dispatch rule: a write ends there (the request was dispatched, so what it did is unknown).
		if (error.route !== row.id) return result("terminal", "not-applied", error.status ?? null, null, errorCode);
		if (typeof error.status !== "number")
			return result("terminal", isWrite(row) ? "unknown" : "not-applied", error.status ?? null, null, errorCode);
		return classifyStatus(error, row);
	}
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
 * @param {{ row: { id: string, lane: string, path?: string|null, empty?: string, listAt?: string, valid?: { list: string, row: Record<string, "mac"|"string"> } } }} context
 * @returns {Classification}
 */
export function classify(input, { row }) {
	if (input && "error" in input) return classifyError(input.error, row);
	const body = input?.body;
	const envelope = envelopeError(body, row);
	if (envelope) return classifyError(envelope, row);
	// A row that states the shape of its answer is checked before anything else: no list where the row puts it, or no row in it with the
	// field it can't do without, is wrong data — whatever the status said. The walk moves on like a refusal; a 2xx means the request was
	// judged, so the writeState stays null (nothing was lost, the answer is just unusable).
	if (wrongData(body, row)) return result("wrong-data", null, 200, null, null);
	// A row that says where its list is (`listAt`) answers nothing when there is no array there, so the walk moves on; an empty array is an
	// empty list and an answer.
	if (row.listAt && listAtOf(body, row.listAt) === null) return result("empty", null, 200, null, null);
	// On a row whose empty answer is inconclusive, a 2xx body that is not a list (nothing, an envelope with no `data` array, a bare object
	// such as `{}` or `{ error: ... }`) is nothing read either, so it counts as empty.
	if (row.empty === "inconclusive" && (unreadable(body) || listOf(body) === null || listOf(body).length === 0))
		return result("empty", null, 200, null, null);
	return result("answered", null, 200, null, null);
}
