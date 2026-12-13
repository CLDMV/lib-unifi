/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/controller.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T20:15:00-08:00 (1797135300)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The controller API's own rules (lib-unifi#63, step 5): what the older controller API does differently from the official
 * Integration API, as one file per API under the drivers that the classifier, the crud helpers and the leaves ask — the shape of its
 * ids, the field its lists carry them in, its Forward Domain type word, its error envelope and its refusal codes. Its rows answer 2xx
 * with a `meta.rc` error envelope or, on a `v2/api/` path, a body with an `errorCode`; its own codes (`api.err.*`) name the session,
 * the permission or the site, and those mean every row would say the same. Data and the envelope reading only: nothing here sends a
 * request or reads a credential, and nothing reachable from the route table imports this file.
 */

import { ApiError } from "../errors.mjs";

/** A legacy controller's own record id (a Mongo ObjectId). */
export const CONTROLLER_ID = /^[0-9a-f]{24}$/i;

/** The field a legacy list answer carries its ids in. */
export const ID_KEY = "_id";

/** The legacy static-DNS record type spelling for a forward rule. */
export const LEGACY_FORWARD_TYPE = "forward";

/** `meta.msg` codes that mean the session or the permission is wrong, not the route: every row would say the same. */
export const AUTH_CODES = Object.freeze(["api.err.LoginRequired", "api.err.NoPermission", "api.err.Unauthorized"]);

/** The site is wrong, so every row would say the same. */
const NO_SITE_CONTEXT = "api.err.NoSiteContext";

/** A controller code is kept in an attempt record only when it has this shape; free text can carry names, tokens or ids. */
export const CODE_SHAPE = /^api\.[A-Za-z0-9_.-]{1,96}$/;

/**
 * Whether a legacy envelope code names the session, the permission or the site.
 * @param {string|null} code
 * @returns {boolean}
 */
export function isSessionCode(code) {
	return code === NO_SITE_CONTEXT || AUTH_CODES.includes(code);
}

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

/**
 * Builds the ApiError for a legacy 2xx answer whose body is really a failure: a `meta.rc: "error"` envelope, or a `/v2/api/` body with an
 * `errorCode`. The error is tagged with the row and carries the body on its non-enumerable `body` (the answer is what `sync.apply`
 * reports); the message quotes none of it.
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
