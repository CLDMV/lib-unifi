/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/devices/section/parse.mjs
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

import { ValidationError } from "../../../lib/errors.mjs";
import { classifyDevice } from "../../../lib/devices/classify.mjs";
import { matchSection, normalizeRules } from "../../../lib/devices/rules.mjs";

/**
 * @fileoverview `devices.section.parse(name, rules, options)` — splits a device
 * name into its section by the caller's naming rules (the convention is site
 * specific, so it is input: see `devices.rules.validate` and the README for the
 * rule shape). Pure: nothing is sent to the controller.
 *
 * Pass the device kind in `options.kind` (or a row in `options.row`, which is
 * classified) when a rule carries `appliesTo`.
 *
 * The patterns run under one time budget for the whole name (`options.timeoutMs`,
 * an integer from 10 to 1000, default 50). If it runs out the answer is unknown:
 * the result is null (no later rule is tried and nothing is thrown). By default
 * a timeout looks like no match; pass `options.detail: true` to get
 * `{ section, skipped }`, where `skipped` names the rule at which the search
 * stopped (the one running, or the next one if the budget ran out between rules)
 * as `{ rule, reason: "pattern-timeout" }`. A match that finishes after the
 * budget ran out is also reported as a timeout.
 *
 * @param {string} name the device name
 * @param {object} rules the naming rules
 * @param {{ kind?: string, row?: object, timeoutMs?: number, detail?: boolean }|null} [options]
 * @returns {{ rule: string, id: string, first: number|null, second: number|null, groups: object, rest: string, name: string }|null|{ section: object|null, skipped: object[] }}
 *   the first matching rule's section, or null when none matches; `{ section, skipped }` with `options.detail`
 * @throws {ValidationError} on invalid rules, a name that is not a string of at most 256 characters, or an invalid `options.timeoutMs`
 */
export default async function parse(name, rules, options) {
	const compiled = normalizeRules(rules);
	let kind = options?.kind;
	if (kind === undefined && options?.row !== undefined) {
		if (!options.row || typeof options.row !== "object" || Array.isArray(options.row))
			throw new ValidationError("VALIDATION_ROW_REQUIRED", "options.row must be a device row (an object)");
		kind = classifyDevice(options.row).kind;
	}
	const result = matchSection(name, compiled, { kind, timeoutMs: options?.timeoutMs });
	return options?.detail === true ? result : result.section;
}
