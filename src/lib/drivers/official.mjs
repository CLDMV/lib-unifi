/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/official.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T20:15:00-08:00 (1797135300)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The official Integration API's own rules (lib-unifi#63, step 5): what it does differently from the controller API, as
 * one file per API under the drivers that the classifier, the crud helpers and the leaves ask — the shape of its ids, the field its
 * lists carry them in, its paged envelope, its DNS policy type words and its validation codes. A driver holds only what differs; what
 * both APIs share stays in the shared machinery (`classify.mjs`, `crud.mjs`), which asks here. Data and shape rules only: nothing here
 * sends a request or reads a credential, and nothing reachable from the route table imports this file.
 */

/** The official Integration API's own record id (a UUID). */
export const OFFICIAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The field an official list answer carries its ids in. */
export const ID_KEY = "id";

/** Official DNS policy types. */
export const OFFICIAL_TYPES = ["A_RECORD", "AAAA_RECORD", "CNAME_RECORD", "MX_RECORD", "TXT_RECORD", "SRV_RECORD", "FORWARD_DOMAIN"];

/** The official type discriminator for a Forward Domain policy. */
export const FORWARD_DOMAIN_TYPE = "FORWARD_DOMAIN";

/**
 * The paged envelope an official list answer must carry: the items in `data`, the collection size in `totalCount`, this page's size in
 * `count`. A page without all three is not a trustworthy listing (`officialPages` refuses it before any item is read).
 * @param {unknown} body
 * @returns {boolean}
 */
export function officialPageShape(body) {
	return (
		Boolean(body) &&
		typeof body === "object" &&
		Array.isArray(body.data) &&
		typeof body.totalCount === "number" &&
		typeof body.count === "number"
	);
}

/**
 * The official Integration API's validation codes: the controller judged the request itself, so the answer is terminal (nothing to
 * retry elsewhere), not a refusal of the route.
 * @param {unknown} code
 * @returns {boolean}
 */
export function isValidationCode(code) {
	return typeof code === "string" && code.includes(".validation.");
}
