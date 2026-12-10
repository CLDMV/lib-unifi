/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/admins/get.mjs
 *	@Date: 2026-11-28T04:46:07-08:00 (1795869967)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T04:56:02-08:00 (1795870562)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { ApiError, ValidationError } from "../../lib/errors.mjs";
import { legacyOnly, requireLegacy, walkRead } from "../../lib/crud.mjs";

/**
 * @fileoverview `admins.get(id)` — one controller login account's row. Two rows of the shared walk: the UniFi OS v2 `user/{id}` detail,
 * and a derived row that reads `admins.list` and picks the row whose `_id` is the id (it sends no request of its own). The detail row is
 * tried first where its range covers the controller (and first after a list answered from the v2 collection); a refusal of it moves on
 * to the list. An id the list does not carry is a 404-shaped `ApiError` (terminal: the controller was read and has no such admin). A 401,
 * 403, 5xx or a timeout, on either read, stops the walk. Legacy-only.
 *
 * @param {string} id the admin account's id (`admins.list()` rows carry it)
 * @returns {Promise<object|null>} the admin row as the controller answers it
 * @throws {ValidationError} on a missing id
 * @throws {ApiError} 404 when the list read succeeded and carries no such id
 * @throws {CapabilityError} when the legacy path is unavailable, or no row could answer
 */
export default async function get(id) {
	if (typeof id !== "string" || id.trim() === "") {
		throw new ValidationError("VALIDATION_ID_REQUIRED", "admins.get needs the admin account id");
	}
	await requireLegacy("admins");
	const unavailable = (report) => legacyOnly("admins", report);
	const wanted = id.trim();
	// The derived row: the list, then the row with this id. The "not found" carries no `route`, so the walk reads it as the answer.
	const derive = async () => {
		const { data } = await walkRead("admins.list", { paged: false, unavailable });
		const found = (Array.isArray(data) ? data : []).find((row) => row?._id === wanted);
		if (!found) throw new ApiError(404, null, "admins.get: the admin list carries no account with that id");
		return [found];
	};
	const { data } = await walkRead("admins.get", { vars: { id }, unavailable, derive });
	return Array.isArray(data) ? (data[0] ?? null) : data;
}
