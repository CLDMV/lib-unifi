/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/sites/list.mjs
 *	@Date: 2026-11-28T04:46:07-08:00 (1795869967)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T04:56:05-08:00 (1795870565)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { noSurface, walkRead } from "../../lib/crud.mjs";

/**
 * @fileoverview `sites.list()` — every site the controller serves, normalized onto
 * `site { id, name, internalReference }`.
 *
 * The official Integration API path (`GET /sites`, the site overview rows) is
 * tried first; the legacy `stat/sites` path answers when the official rows refuse (a legacy
 * row's `_id` is the site id and `attr_hidden_id` its internal reference). The rows are
 * walked by the refusal walk (`lib/walk.mjs`): the row that answered is in
 * `capabilities().operations["sites.list"]`.
 *
 * @returns {Promise<object[]>}
 * @throws {CapabilityError} when neither path can serve the read
 */
export default async function list() {
	const { data } = await walkRead("sites.list", {
		unavailable: () =>
			noSurface("sites", "no sites surface: neither the official Integration API nor the legacy controller API answered the probe")
	});
	return data;
}
