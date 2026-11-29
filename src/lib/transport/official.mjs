/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/transport/official.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T06:10:32-08:00 (1795875032)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { context } from "@cldmv/slothlet/runtime";
import { ApiError } from "../errors.mjs";
import { parseOfficialError } from "../auth-client.mjs";
import { officialPages, transports } from "../crud.mjs";

export { parseOfficialError };

/**
 * @fileoverview The official UniFi Network Integration API window
 * (`/proxy/network/integration/v1`, `X-API-KEY` header, page envelopes,
 * ProblemDetails-style error bodies), r4 form: the request engine itself (the
 * API key header, the fetch, the site-id resolution, the error parsing, the
 * dry-run plans) lives in the per-instance auth closure
 * (src/lib/auth-client.mjs) and is reached through the module-private
 * `#registry` — nothing here can name a URL, a method or a scope; every call
 * names a route-table leaf and the closure decides the rest. This module
 * keeps the two helpers that are not route dispatches: the application-info
 * read and the site-reference resolution the probe reports, plus the
 * settings-based URL join the error tests pin.
 *
 * Shapes grounded in UniFi's published API reference and in independent
 * client implementations of the same surface (see each fixture's `_source`).
 */

/**
 * Joins an official API path with the configured base — the settings-only
 * part of a URL (the credentials never ride it; the closures build their own
 * request URLs from the route table).
 * @param {string} path path under the Integration API root, e.g. "/info"
 * @param {Record<string, string|number>} [query]
 * @returns {string}
 */
export function officialUrl(path, query) {
	const config = context.unifi;
	const base = `${config.baseUrl}${config.officialBase}`;
	const qs = query
		? Object.entries(query)
				.filter(([, v]) => v !== undefined && v !== null)
				.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
				.join("&")
		: "";
	return qs ? `${base}${path}?${qs}` : `${base}${path}`;
}

/**
 * Lists an official collection through its route-table name (all pages, the
 * trust-checked walker in src/lib/crud.mjs) — UNGATED: the probe and the
 * error tests walk routes before any capability report exists.
 * @param {string} leafName e.g. "sites.list"
 * @param {{ maxPages?: number, idOf?: (item: any) => string|null }} [options]
 * @returns {Promise<any[]>}
 */
export async function officialList(leafName, options = {}) {
	return officialPages(leafName, options);
}

/**
 * Reads the Integration API's application info (`GET /info`).
 * @returns {Promise<{ applicationVersion: string|null }>}
 */
export async function officialInfo() {
	const body = await transports().call("info", { table: "official" });
	return { applicationVersion: typeof body?.applicationVersion === "string" ? body.applicationVersion : null };
}

/**
 * Resolves the site reference (internalReference or id, case-insensitive) to
 * the site UUID the site-scoped official endpoints take — the same match the
 * auth closure makes internally; the probe reports the UUID.
 *
 * @param {string} [siteRef] defaults to the configured site
 * @returns {Promise<string>} the site UUID
 * @throws {ApiError} 404-shaped when no site matches
 */
export async function resolveOfficialSiteId(siteRef) {
	const config = context.unifi;
	const ref = siteRef || config.site;
	const sites = await officialPages("sites.list", { idOf: (s) => s?.id });
	const match = sites.find((s) => s?.id?.toLowerCase() === ref.toLowerCase() || s?.internalReference === ref);
	if (!match) {
		const available = sites
			.map((s) => s?.internalReference)
			.filter(Boolean)
			.join(", ");
		const error = new ApiError(404, null, `no site matching ${JSON.stringify(ref)} on the official API; have ${available || "(none)"}`);
		throw error;
	}
	return match.id;
}
