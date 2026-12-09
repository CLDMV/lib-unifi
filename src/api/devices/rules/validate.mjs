/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/devices/rules/validate.mjs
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

import { normalizeRules } from "../../../lib/devices/rules.mjs";

/**
 * @fileoverview `devices.rules.validate(rules)` — checks a naming-rules object
 * (the shape is documented in `src/lib/devices/rules.mjs` and the README)
 * without applying it, so a caller can fail early on a bad configuration.
 *
 * @param {object} rules
 * @returns {{ ok: true, rules: number }} `rules` is the number of section rules
 * @throws {ValidationError} `VALIDATION_RULES_INVALID`, naming the offending path
 */
export default async function validate(rules) {
	const compiled = normalizeRules(rules);
	return { ok: true, rules: compiled.sections.length };
}
