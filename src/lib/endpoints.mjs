/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/endpoints.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T23:35:28-08:00 (1796888128)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { ValidationError } from "./errors.mjs";
import { ROWS } from "./rows/table.mjs";
import { deriveCompat } from "./rows/compat.mjs";

/**
 * @fileoverview The legacy endpoint template table, merged from unifi-cli's
 * two copies (`lib/api/map/map.mjs` and the older standalone
 * `lib/endpointMap.mjs`) — lib-unifi keeps one. Every row unifi-cli carries
 * stays as written, apart from the one correction below: the device/client
 * rows, `networkconf`, `stat/sites`, `portconf`, the RADIUS user rows (all
 * three versions) and the admin rows, plus the Protect `camera_*` rows — the
 * leaves the full-scope build exposes lift them (Protect itself stays out of
 * scope; its rows stay in the table so a later version lifts them without
 * re-porting, per PLAN §6.2).
 *
 * One correction against unifi-cli's tables: `stat/sysinfo` (`site_info`)
 * belongs to the `unifi_os_v1` table, not `legacy` — the plan's port table
 * says so explicitly, and the probe reads it from the version table it
 * classified.
 *
 * Paths are relative to the site's `host_url + apiPrefix` and carry `{site}` /
 * `{id}` substitution, exactly like unifi-cli's `get()` — except that every
 * substituted value is URL-encoded (a ":" stays as written) and an empty, `.`
 * or `..` value is refused (review S-B): an unencoded id could carry `../`
 * traversal or a query string onto a neighbouring path.
 */

const view = deriveCompat(ROWS);

/** Endpoint types, as unifi-cli's detection names them (derived from the row table). */
export const ENDPOINT_TYPES = view.ENDPOINT_TYPES;

/** Endpoint versions under each type (derived from the row table). */
export const ENDPOINT_VERSIONS = view.ENDPOINT_VERSIONS;

/**
 * The endpoint templates under each type and version. Generated from the rows in `rows/table.mjs`, which are the source of truth;
 * this object is the compatibility view the closures and `resolveEndpoint` still read.
 */
export const endpoints = view.endpoints;

/**
 * Resolves an endpoint key to its template, falling back to the other versions
 * under the requested type when the key is not in the requested one (the
 * fallback order from unifi-cli's `get()`), then to other types.
 *
 * @param {string} apiEndPointType e.g. "network"
 * @param {string} apiEndPointVersion e.g. "unifi_os_v2"
 * @param {string} key e.g. "client_update"
 * @param {Record<string, string>} vars `{ site, id, ... }` substituted into `{name}` slots
 * @returns {string} the resolved path
 * @throws {Error} when no version under any type carries the key
 */
export function resolveEndpoint(apiEndPointType, apiEndPointVersion, key, vars = {}) {
	let template;
	const typeTable = endpoints[apiEndPointType];
	if (typeTable && typeof typeTable === "object") {
		if (typeTable[apiEndPointVersion]?.[key]) {
			template = typeTable[apiEndPointVersion][key];
		} else {
			for (const version of Object.keys(typeTable)) {
				if (typeTable[version]?.[key]) {
					template = typeTable[version][key];
					break;
				}
			}
		}
	}
	if (!template) {
		throw new Error(
			`Endpoint not found for type (${apiEndPointType}) on any version (${Object.keys(typeTable ?? {}).join(", ")}) for key "${key}"`
		);
	}
	return fillTemplate(template, vars);
}

/**
 * Fills a path template's `{name}` slots: an absent slot stays in place, an explicitly empty, `.` or `..` value is refused, and every value
 * is percent-encoded (a `:` stays as written) so it stays inside the one path segment it was given for. Shared by `resolveEndpoint` and the
 * closures' row dispatch, so both encode and refuse the same way.
 *
 * @param {string} template e.g. "api/s/{site}/stat/user/{id}"
 * @param {Record<string, string>} vars `{ site, id, ... }`
 * @returns {string}
 * @throws {ValidationError} VALIDATION_ID_REQUIRED on an empty, `.` or `..` value
 */
export function fillTemplate(template, vars = {}) {
	return template.replace(/\{(\w+)\}/g, (_, name) => {
		const value = vars[name];
		// An absent slot stays in place (the resolver's documented behaviour);
		// an EXPLICITLY empty, `.` or `..` value is refused (review S-B).
		if (value === undefined) return `{${name}}`;
		if (value === null || String(value).trim() === "" || String(value) === "." || String(value) === "..") {
			throw new ValidationError("VALIDATION_ID_REQUIRED", `the {${name}} path segment refuses ${JSON.stringify(String(value))}`);
		}
		// Encoded, so a traversal ("../..") or a query injection ("abc?x=1#") stays
		// inside the one path segment it was given for. ":" is a legal path character
		// that cannot traverse, and community clients send MACs with raw colons, so it
		// stays as written.
		return encodeURIComponent(String(value)).replace(/%3A/gi, ":");
	});
}
