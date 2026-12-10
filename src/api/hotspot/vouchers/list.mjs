/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/hotspot/vouchers/list.mjs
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

import { officialOnlyRead } from "../../../lib/crud.mjs";

/**
 * @fileoverview `hotspot.vouchers.list()` — the site's guest hotspot vouchers (code,
 * limits, expiry). Official-only.
 *
 * @returns {Promise<object[]>} the collection as the official Integration API
 *   answers it (each page merged; the rows are the API's own shape)
 * @throws {CapabilityError} when the official surface is unavailable
 */
export default async function list() {
	return officialOnlyRead("hotspot.vouchers.list", { idOf: (item) => item?.id });
}
