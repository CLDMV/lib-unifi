/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/normalize/radius.mjs
 *	@Date: 2026-11-28T04:46:18-08:00 (1795869978)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T04:56:07-08:00 (1795870567)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { ValidationError } from "../errors.mjs";

/**
 * @fileoverview The RADIUS user write body per endpoint version. The UniFi OS
 * v2 surface takes unifi-cli's batch shape (an ARRAY of rows to `batch_add` /
 * `batch_update`); the older `rest/account` collection takes ONE object per
 * request (Art-of-WiFi UniFi API client: create_radius_account and
 * set_radius_account_base send a single payload object). unifi-cli sent the
 * array to every surface.
 */

/**
 * Shapes a RADIUS write body for the serving surface.
 * @param {object|object[]} data the caller's change: one row or an array of rows
 * @param {string|null} endpointVersion the probed endpoint version
 * @returns {object|object[]} an array of rows on `unifi_os_v2`, one object elsewhere
 * @throws {ValidationError} on no rows, a row that is not an object, or more than one row for a one-object surface
 */
export function radiusUserBody(data, endpointVersion) {
	const rows = Array.isArray(data) ? data : [data];
	if (rows.length === 0 || rows.some((row) => row === null || typeof row !== "object" || Array.isArray(row))) {
		throw new ValidationError("VALIDATION_BODY", "RADIUS users are one row object or a non-empty array of row objects, in the controller's own field names");
	}
	if (endpointVersion === "unifi_os_v2") return rows;
	if (rows.length !== 1) {
		throw new ValidationError(
			"VALIDATION_BODY",
			`this controller's RADIUS collection takes one row per request; ${rows.length} rows were given — send them one call each`
		);
	}
	return rows[0];
}
