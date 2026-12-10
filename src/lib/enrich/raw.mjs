/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/enrich/raw.mjs
 *	@Date: 2026-12-10T06:27:35-08:00 (1796912855)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T06:27:35-08:00 (1796912855)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The link from a normalised object back to the raw row it came from. The enrichment rules read raw fields the normalised
 * shape does not carry (a client's `name` and `is_wired`, a network's `dhcpd_enabled`); a `WeakMap` keeps the link without adding a key
 * to the output, so no `toEqual` sees it and it is dropped with the object.
 *
 * This module is imported through relative paths, so slothlet loads one copy per library instance.
 */

/** @type {WeakMap<object, object>} */
const raws = new WeakMap();

/**
 * Remembers the raw row a normalised object was made from.
 * @param {object|null} normalised
 * @param {object} raw
 * @returns {object|null} the normalised object, as given
 */
export function linkRaw(normalised, raw) {
	if (normalised !== null && typeof normalised === "object" && raw !== null && typeof raw === "object") raws.set(normalised, raw);
	return normalised;
}

/**
 * The raw row a normalised object was made from.
 * @param {object} normalised
 * @returns {object|undefined}
 */
export function rawOf(normalised) {
	return normalised !== null && typeof normalised === "object" ? raws.get(normalised) : undefined;
}
