/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/rows/compat.mjs
 *	@Date: 2026-12-09T23:35:03-08:00 (1796888103)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T23:35:28-08:00 (1796888128)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The derived compatibility view: `ENDPOINT_TYPES`, `ENDPOINT_VERSIONS` and `endpoints`, rebuilt from the rows' `compat`
 * field. The view is byte-for-byte the object the endpoint table was before the row table existed, so nothing that reads it changes.
 */

/** The old buckets under each type, in the order `resolveEndpoint` falls back through them. */
const BUCKET_ORDER = {
	network: ["unifi_os_v2", "unifi_os_v1", "legacy"],
	protect: ["unifi_protect_os_v2"]
};

/**
 * Derives the old endpoint table from a list of rows.
 * @param {ReadonlyArray<import("./table.mjs").Row>} rows
 * @returns {{ ENDPOINT_TYPES: Record<string, string>, ENDPOINT_VERSIONS: Record<string, string[]>, endpoints: Record<string, Record<string, Record<string, string>>> }}
 */
export function deriveCompat(rows) {
	const ENDPOINT_TYPES = {};
	const ENDPOINT_VERSIONS = {};
	const endpoints = {};
	for (const [type, buckets] of Object.entries(BUCKET_ORDER)) {
		ENDPOINT_TYPES[type] = type;
		ENDPOINT_VERSIONS[type] = [...buckets];
		endpoints[type] = Object.fromEntries(buckets.map((bucket) => [bucket, {}]));
	}
	for (const row of rows) {
		for (const { type, bucket, key } of row.compat) {
			endpoints[type][bucket][key] = row.path;
		}
	}
	return { ENDPOINT_TYPES, ENDPOINT_VERSIONS, endpoints };
}
