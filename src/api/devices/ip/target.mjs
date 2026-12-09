/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/devices/ip/target.mjs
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
import { normalizeRules, targetIp } from "../../../lib/devices/rules.mjs";

/**
 * @fileoverview `devices.ip.target(row, rules, options)` — the IP address a
 * device should have, worked out from its name by the caller's naming rules
 * (site specific, so input: see the README for the rule shape). Pure: it reads
 * no controller state and writes nothing — the plan step of the fixed-IP batch
 * compares this against the device's current address.
 *
 * The result is `{ ip, rule, section, reason, skipped }`; `ip` is null with a `reason`
 * (`no-name`, `name-too-long`, `no-section`, `pattern-timeout`, `rule-has-no-ip`, `no-current-ip`,
 * `out-of-range`)
 * when no valid address can be derived. An address that does not fit (a host
 * octet outside 1-254) is `out-of-range`, never a malformed string; the third
 * octet cannot be out of range, because a rule's `first` / `second` / literal
 * values are validated 0-255 when the rules are read.
 *
 * The patterns run under one time budget per name (`options.timeoutMs`, an
 * integer from 10 to 1000, default 50). If it runs out the answer is unknown:
 * `ip` is null, `reason` is `pattern-timeout`, and `rule` and `skipped` name the
 * rule at which the search stopped (the one running, or the next one if the
 * budget ran out between rules); no later rule is tried, and nothing is thrown.
 * A match that finishes after the budget ran out is also reported as a timeout.
 * The worst
 * case for a pass over many devices is `timeoutMs` times the device count. A
 * row name over 256 characters is `name-too-long`, not a throw, so one odd
 * device does not abort a batch.
 *
 * @param {object} row a device row (either lane); its current IPv4 address supplies the prefix when the rules say `"from-current"`
 * @param {object} rules the naming rules
 * @param {{ offsets?: Record<string, number>, timeoutMs?: number }|null} [options] per-rule-id `fourthOffset` overrides; the per-name time budget
 * @returns {{ ip: string|null, rule: string|null, section: object|null, reason: string|null, skipped: object[] }}
 * @throws {ValidationError} on invalid rules, a non-object row, a non-integer offset or an invalid `timeoutMs`
 */
export default async function target(row, rules, options = {}) {
	if (!row || typeof row !== "object" || Array.isArray(row)) {
		throw new ValidationError("VALIDATION_ROW_REQUIRED", "devices.ip.target needs a device row (an object)");
	}
	return targetIp(row, normalizeRules(rules), options);
}
