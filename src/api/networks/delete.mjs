/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/networks/delete.mjs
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

import { officialOnlyWrite } from "../../lib/crud.mjs";
import { ValidationError } from "../../lib/errors.mjs";
import { dropNetworks } from "../../lib/enrich/sources.mjs";

/**
 * @fileoverview `networks.delete(id, options)` — delete a network/VLAN by id. The official
 * Integration API only (see `networks.create`).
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
	const done = await officialOnlyWrite("networks.delete", { id }, options);
	// A real write changes what clients are placed on: the cached networks are dropped (a dry run sent nothing).
	if (options?.dryRun !== true) dropNetworks();
	return done;
}
