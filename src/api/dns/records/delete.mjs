/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/dns/records/delete.mjs
 *	@Date: 2026-11-28T04:46:07-08:00 (1795869967)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T04:56:03-08:00 (1795870563)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { officialIdGuard, officialOnly, walkWrite } from "../../../lib/crud.mjs";
import { ValidationError } from "../../../lib/errors.mjs";

/**
 * @fileoverview `dns.records.delete(id, options)` — delete an official DNS policy.
 * Official-only.
 *
 * @param {string} id the resource id
 * @param {{ dryRun?: boolean }} [options]
 * @returns {Promise<object>} `{ ok: true, capability: "official", response, row, attempts }`, or the
 *   dry-run description `{ dryRun: true, capability: "official", request: { method, url, body }, row, candidates }`
 *   — a dry run sends nothing
 * @throws {ValidationError} on a missing id or body
 * @throws {CapabilityError} when the official surface is unavailable
 */
export default async function run(id, options = {}) {
	if (typeof id !== "string" || id.trim() === "") {
		throw new ValidationError("VALIDATION_ID_REQUIRED", "the resource id is required");
	}
	officialIdGuard(id);
	// dryRun is snapshotted once (review S-2): a getter that flips between reads cannot answer dry to the gate and real to the send.
	const dryRun = options?.dryRun === true;
	// Official-only: the table's static-DNS delete rows are not reached, and a refused delete is never repeated against them.
	return walkWrite(
		"dns.records.delete",
		{ vars: { id }, input: null, confine: { lane: "official" }, unavailable: (report) => officialOnly("dns.records", report) },
		{ dryRun }
	);
}
