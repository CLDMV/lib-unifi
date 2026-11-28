/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/hotspot/vouchers/delete.mjs
 *	@Date: 2026-11-28T04:46:07-08:00 (1795869967)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T04:56:04-08:00 (1795870564)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { officialWrite } from "../../../lib/crud.mjs";
import { ValidationError } from "../../../lib/errors.mjs";

/**
 * @fileoverview `hotspot.vouchers.delete(id, options)` — delete ONE voucher by
 * id. Deleting every voucher is `hotspot.vouchers.purge()` — its own leaf, so
 * the bulk action is always an explicit call. The collection DELETE is
 * deliberately NOT reachable through a missing or falsy id here:
 * `delete(lookup?.id)` after a missed lookup would otherwise send the
 * collection DELETE and wipe every guest voucher on the site (review M-B).
 *
 * @param {string} id the voucher id — required
 * @param {{ dryRun?: boolean }} [options]
 * @returns {Promise<object>} `{ ok: true, capability: "official", response }`, or the
 *   dry-run description — a dry run sends nothing
 * @throws {ValidationError} on a missing or falsy id
 * @throws {CapabilityError} when the official surface is unavailable
 */
export default async function run(id, options = {}) {
	if (typeof id === "object" && id !== null && !Array.isArray(id)) {
		options = id;
		id = undefined;
	}
	if (typeof id !== "string" || id.trim() === "") {
		throw new ValidationError(
			"VALIDATION_ID_REQUIRED",
			"hotspot.vouchers.delete needs the voucher id — deleting every voucher is hotspot.vouchers.purge()"
		);
	}
	return officialWrite("hotspot.vouchers", { method: "DELETE", relative: "hotspot/vouchers/{id}", vars: { id }, body: null }, options);
}
