/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/rows/compat.mjs
 *	@Date: 2026-12-09T23:35:03-08:00 (1796888103)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T23:46:06-08:00 (1796888766)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The derived compatibility view: `ENDPOINT_TYPES`, `ENDPOINT_VERSIONS` and `endpoints`, rebuilt from the rows' `compat`
 * field. The view is deep-equal to the object the endpoint table was before the row table existed, and its types, buckets and keys come
 * out in the original order, so `JSON.stringify` of it matches too and nothing that reads it changes.
 */

/** The old buckets under each type, each with its keys in the order the old table listed them. A compat key outside this list is refused. */
const KEY_ORDER = {
	network: {
		unifi_os_v2: [
			"radius_list",
			"radius_add",
			"radius_update",
			"radius_delete",
			"admin_list",
			"admin_detail",
			"device_list_mini",
			"static_dns_list",
			"static_dns_create",
			"static_dns_update",
			"static_dns_delete"
		],
		unifi_os_v1: [
			"radius_list",
			"radius_add",
			"radius_update",
			"radius_delete",
			"site_info",
			"static_dns_list",
			"static_dns_create",
			"static_dns_update",
			"static_dns_delete"
		],
		legacy: [
			"radius_list",
			"radius_add",
			"radius_update",
			"radius_delete",
			"admin_list",
			"sites_list",
			"device_list",
			"device_detail",
			"device_stat",
			"client_list",
			"client_detail",
			"client_update",
			"client_records",
			"device_update",
			"port_config",
			"network_config",
			"network_config_update",
			"static_dns_list",
			"static_dns_create",
			"static_dns_update",
			"static_dns_delete"
		]
	},
	protect: {
		unifi_protect_os_v2: [
			"site_info",
			"site_info_v2",
			"camera_patch",
			"camera_reboot",
			"camera_resolution_scale_hd",
			"camera_resolution_scale_2k",
			"camera_resolution_scale_4k"
		]
	}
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
	const found = {};
	for (const row of rows) {
		for (const { type, bucket, key } of row.compat) {
			if (!KEY_ORDER[type]?.[bucket]?.includes(key))
				throw new Error(`compat entry ${type}/${bucket}/${key} (row ${row.id}) is not in the endpoint table's key list`);
			(found[type] ??= {})[bucket] ??= {};
			found[type][bucket][key] = row.path;
		}
	}
	for (const [type, buckets] of Object.entries(KEY_ORDER)) {
		ENDPOINT_TYPES[type] = type;
		ENDPOINT_VERSIONS[type] = Object.keys(buckets);
		endpoints[type] = {};
		for (const [bucket, keys] of Object.entries(buckets)) {
			endpoints[type][bucket] = {};
			for (const key of keys) {
				if (found[type]?.[bucket]?.[key] !== undefined) endpoints[type][bucket][key] = found[type][bucket][key];
			}
		}
	}
	return { ENDPOINT_TYPES, ENDPOINT_VERSIONS, endpoints };
}
