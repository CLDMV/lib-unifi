/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/hotspot/vouchers/purge.mjs
 *	@Date: 2026-11-28T09:10:00-08:00 (1795885800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T13:57:52-08:00 (1795903072)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { officialWrite } from "../../../lib/crud.mjs";

/**
 * @fileoverview `hotspot.vouchers.purge([options])` — the collection DELETE:
 * removes EVERY voucher on the site and answers how many were deleted. It
 * lives on its own leaf so the bulk action is always an explicit call —
 * `hotspot.vouchers.delete(id)` requires an id and can never turn into a
 * delete-all through a falsy one (review M-B). Official-only.
 *
 * @param {{ dryRun?: boolean }} [options]
 * @returns {Promise<object>} `{ ok: true, capability: "official", response }`, or the
 *   dry-run description — a dry run sends nothing
 * @throws {CapabilityError} when the official surface is unavailable
 */
export default async function run(options = {}) {
	return officialWrite("hotspot.vouchers", { method: "DELETE", relative: "hotspot/vouchers", vars: {}, body: null }, options ?? {});
}
