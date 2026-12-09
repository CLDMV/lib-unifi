/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/devices/model/lookup.mjs
 *	@Date: 2026-12-09T09:20:00-08:00 (1796836800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T09:20:00-08:00 (1796836800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { lookupModel } from "../../../lib/devices/models.mjs";

/**
 * @fileoverview `devices.model.lookup(model)` — one entry of the device model
 * table by product name or short model code (`"U7PG2"`, `"UAP-AC-Pro"`,
 * `"u7 pro"` — case, dashes and spaces do not matter). Generic catalogue data
 * only. See `src/lib/devices/models.mjs` for what the table covers and which
 * codes are verified.
 *
 * @param {string} model
 * @param {{ lane?: "legacy"|"official" }} [options] `official` looks the string up as a product name and then as a code, anything else as a code and then a name
 * @returns {{ model: string, kind: string, codes: string[], verified: boolean }|null} a copy of the entry, or null when the table does not know the model
 */
export default async function lookup(model, options = {}) {
	const found = lookupModel(model, options?.lane);
	return found ? { ...found, codes: [...found.codes] } : null;
}
