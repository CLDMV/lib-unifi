/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/admins/list.mjs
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

import { legacyOnly, requireLegacy, walkRead } from "../../lib/crud.mjs";

/**
 * @fileoverview `admins.list()` — the site's controller login accounts (not RADIUS). The rows of the shared walk, by the controller's
 * surface and version: `v2/api/site/{site}/user` (UniFi OS, Network 7.4 and later), `api/stat/admin` (every site's admins, Art-of-WiFi
 * `list_all_admins`), `cmd/sitemgr` with `get-admins` (a POST that reads, Art-of-WiFi `list_admins`) and `api/s/{site}/rest/admin` (a
 * standalone controller). Legacy-only: the official Integration API exposes no admin management.
 *
 * Which accounts come back depends on the row that answers: `stat/admin` lists every site's admins (the controller's, not this site's), where
 * the other rows list this site's. The read is admin-only, so a complete list holds at least the caller: an empty list, or a body that is
 * not a list, means "this row gave nothing" and the walk goes on. When every row failed or came back empty the call is
 * `CAPABILITY_UNAVAILABLE` with the attempts, never `[]`. A refusal (404, 405, 400 or an error envelope) moves on; a 401, 403, 5xx, a
 * timeout, or a permission or session code in the answer stops the walk and is thrown as it came. The row that answered is in
 * `capabilities().operations["admins.list"]`.
 *
 * @returns {Promise<object[]>} the rows as the controller answers them
 * @throws {CapabilityError} when the legacy path is unavailable, or every row failed or answered empty
 */
export default async function list() {
	await requireLegacy("admins");
	const { data } = await walkRead("admins.list", { paged: false, unavailable: (report) => legacyOnly("admins", report) });
	return data;
}
