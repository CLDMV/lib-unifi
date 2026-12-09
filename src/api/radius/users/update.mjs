/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/radius/users/update.mjs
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

import { legacyWrite, requireLegacy } from "../../../lib/crud.mjs";
import { radiusUserBody } from "../../../lib/normalize/radius.mjs";
import { ValidationError } from "../../../lib/errors.mjs";

/**
 * @fileoverview `radius.users.update(id, users, options)` — update RADIUS user accounts
 * (the legacy batch shape: an ARRAY of the full rows incl. `_id`, sent to
 * `batch_update` on UniFi OS v2, the row path on unifi_os_v1, as unifi-cli sends
 * it — a single object is wrapped as `[obj]` on both; the standalone `legacy`
 * surface's `rest/account/{id}` takes the one row as an object, so a one-row
 * array is unwrapped there).
 * Legacy-only.
 *
 * @param {string} id the row id (`list()` rows carry it)
 * @param {object|object[]} data the change, in the legacy controller's own field names
 * @param {{ dryRun?: boolean }} [options]
 * @returns {Promise<object>} `{ ok: true, capability: "legacy", response }`, or the dry-run
 *   description `{ dryRun: true, capability: "legacy", request: { method, url, body } }`
 * @throws {ValidationError} on a bad argument, or (where the path carries `{id}`, i.e. not on
 *   `unifi_os_v2`) a row whose `_id` differs from `id`
 * @throws {CapabilityError} when the legacy path is unavailable
 */
export default async function run(id, data, options = {}) {
	if (typeof id !== "string" || id.trim() === "") {
		throw new ValidationError("VALIDATION_ID_REQUIRED", "the row id is required");
	}
	if (data === null || (typeof data !== "object" && !Array.isArray(data))) {
		throw new ValidationError("VALIDATION_BODY", "the change must be an object or an array of rows, in the controller's own field names");
	}
	const caps = await requireLegacy("radius.users");
	const body = radiusUserBody(data, caps.endpointVersion);
	// Only where the path carries {id}: the unifi_os_v2 batch_update path does not, so a
	// multi-row batch with distinct _ids goes out as given.
	for (const row of caps.endpointVersion === "unifi_os_v2" ? [] : Array.isArray(body) ? body : [body]) {
		if (row._id !== undefined && row._id !== id) {
			throw new ValidationError(
				"VALIDATION_BODY",
				`a row's _id (${JSON.stringify(row._id)}) differs from the id argument (${JSON.stringify(id)})`
			);
		}
	}
	return legacyWrite("radius.users.update", { id, data: body }, options);
}
