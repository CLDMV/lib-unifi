/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/dns/records/update.mjs
 *	@Date: 2026-11-28T04:46:07-08:00 (1795869967)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T18:30:06-08:00 (1797042606)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { officialIdGuard, officialOnly, walkWrite } from "../../../lib/crud.mjs";
import { ValidationError } from "../../../lib/errors.mjs";
import { repairedRecordBody } from "../../../lib/normalize/dns-record.mjs";

/**
 * @fileoverview `dns.records.update(id, policy, options)` — replace an official DNS
 * policy (the same shape as `dns.records.create`). Official-only.
 *
 * @param {object} body the request body, exactly as the Integration API documents it
 * @param {{ dryRun?: boolean }} [options]
 * @returns {Promise<object>} `{ ok: true, capability: "official", response, row, attempts }`, or the
 *   dry-run description `{ dryRun: true, capability: "official", request: { method, url, body }, row, candidates }`
 *   — a dry run sends nothing
 * @throws {ValidationError} on a missing id or body, or an `ipv4Address` that is not an IPv4 address (VALIDATION_IP; a padded one is repaired)
 * @throws {CapabilityError} when the official surface is unavailable
 */
export default async function run(id, body, options = {}) {
	if (body === null || typeof body !== "object" || Array.isArray(body)) {
		throw new ValidationError("VALIDATION_BODY", "the request body must be an object, exactly as the Integration API documents it");
	}
	if (typeof id !== "string" || id.trim() === "") {
		throw new ValidationError("VALIDATION_ID_REQUIRED", "the resource id is required");
	}
	officialIdGuard(id);
	// dryRun is snapshotted once (review S-2): a getter that flips between reads cannot answer dry to the gate and real to the send.
	const dryRun = options?.dryRun === true;
	// Official-only: the walk is confined to the official lane, so a refused update is never repeated against a static-DNS collection.
	return walkWrite(
		"dns.records.update",
		{
			vars: { id },
			input: repairedRecordBody("dns.records.update", body),
			confine: { lane: "official" },
			unavailable: (report) => officialOnly("dns.records", report)
		},
		{ dryRun }
	);
}
