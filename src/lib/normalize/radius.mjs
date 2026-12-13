/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/normalize/radius.mjs
 *	@Date: 2026-12-09T07:55:24-08:00 (1796831724)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T07:55:24-08:00 (1796831724)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { ValidationError } from "../errors.mjs";

/**
 * @fileoverview The RADIUS user write bodies per endpoint version. The UniFi OS
 * surfaces (`unifi_os_v2`, `unifi_os_v1`) take unifi-cli's batch shape (an
 * ARRAY of rows, a single object wrapped as `[obj]`); the standalone `legacy`
 * surface's `rest/account` collection takes ONE object per request
 * (Art-of-WiFi UniFi API client: create_radius_account and
 * set_radius_account_base send a single payload object), so a batch there is
 * sent one request per row. unifi-cli sent the array to every surface. The
 * array body on `unifi_os_v1` (and its `rest/radiususer` path) is UNVERIFIED —
 * no public source documents it — and stays as unifi-cli's working lane.
 */

/**
 * Validates the caller's rows.
 * @param {object|object[]} data one row or an array of rows
 * @returns {object[]}
 * @throws {ValidationError} on no rows or a row that is not an object
 */
export function radiusRows(data) {
	const rows = Array.isArray(data) ? data : [data];
	if (rows.length === 0 || rows.some((row) => row === null || typeof row !== "object" || Array.isArray(row))) {
		throw new ValidationError(
			"VALIDATION_BODY",
			"RADIUS users are one row object or a non-empty array of row objects, in the controller's own field names"
		);
	}
	return rows;
}

/**
 * The body of a row that takes the batch shape (the v2 collection and `rest/radiususer`): an array of rows, one object wrapped as `[obj]`.
 * @param {object|object[]} data one row or an array of rows
 * @returns {object[]}
 * @throws {ValidationError} on no rows or a row that is not an object
 */
export function radiusArrayBody(data) {
	return radiusRows(data);
}

/**
 * The body of a row that takes one object (`rest/account/{id}`).
 * @param {object|object[]} data one row, or a one-row array
 * @returns {object}
 * @throws {ValidationError} on no rows, a row that is not an object, or more than one row
 */
export function radiusObjectBody(data) {
	const rows = radiusRows(data);
	if (rows.length !== 1) {
		throw new ValidationError(
			"VALIDATION_BODY",
			`this controller's RADIUS collection takes one row per request; ${rows.length} rows were given`
		);
	}
	return rows[0];
}

/**
 * The request bodies of a create on a row that takes one object per request (`rest/account`): one body per row, in order.
 * @param {object|object[]} data one row or an array of rows
 * @returns {object[]}
 * @throws {ValidationError} on no rows or a row that is not an object
 */
export function radiusObjectBodies(data) {
	return radiusRows(data);
}

/**
 * Shapes a RADIUS write body for the serving surface.
 * @param {object|object[]} data the caller's change: one row or an array of rows
 * @param {string|null} endpointVersion the probed endpoint version
 * @returns {object|object[]} one object on the standalone `legacy` surface, an array of rows elsewhere
 * @throws {ValidationError} on no rows, a row that is not an object, or more than one row for the one-object surface
 */
export function radiusUserBody(data, endpointVersion) {
	return endpointVersion === "legacy" ? radiusObjectBody(data) : radiusArrayBody(data);
}

/**
 * Refuses a row whose `_id` differs from the id the route carries (the update rows whose path has `{id}`).
 * @param {object[]|object} body
 * @param {string} id
 * @returns {object[]|object} the body, as given
 * @throws {ValidationError} VALIDATION_BODY
 */
export function sameId(body, id) {
	for (const row of Array.isArray(body) ? body : [body]) {
		if (row._id !== undefined && row._id !== id) {
			throw new ValidationError(
				"VALIDATION_BODY",
				`a row's _id (${JSON.stringify(row._id)}) differs from the id argument (${JSON.stringify(id)})`
			);
		}
	}
	return body;
}
