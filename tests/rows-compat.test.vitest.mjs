/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/rows-compat.test.vitest.mjs
 *	@Date: 2026-12-09T23:31:43-08:00 (1796887903)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T23:35:35-08:00 (1796888135)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { endpoints, ENDPOINT_TYPES, ENDPOINT_VERSIONS } from "../src/lib/endpoints.mjs";
import { ROWS } from "../src/lib/rows/table.mjs";
import { deriveCompat } from "../src/lib/rows/compat.mjs";

/** A literal copy of the endpoint table as it stood on origin/dev 03a0682, before the row table existed. Never regenerate it from the code under test. */
const SNAPSHOT_ENDPOINTS = {
	"network": {
		"unifi_os_v2": {
			"radius_list": "v2/api/site/{site}/radius/users",
			"radius_add": "v2/api/site/{site}/radius/users/batch_add",
			"radius_update": "v2/api/site/{site}/radius/users/batch_update",
			"radius_delete": "v2/api/site/{site}/radius/users/{id}",
			"admin_list": "v2/api/site/{site}/user",
			"admin_detail": "v2/api/site/{site}/user/{id}",
			"device_list_mini": "v2/api/site/{site}/device",
			"static_dns_list": "v2/api/site/{site}/static-dns",
			"static_dns_create": "v2/api/site/{site}/static-dns",
			"static_dns_update": "v2/api/site/{site}/static-dns/{id}",
			"static_dns_delete": "v2/api/site/{site}/static-dns/{id}"
		},
		"unifi_os_v1": {
			"radius_list": "api/s/{site}/rest/radiususer",
			"radius_add": "api/s/{site}/rest/radiususer",
			"radius_update": "api/s/{site}/rest/radiususer/{id}",
			"radius_delete": "api/s/{site}/rest/radiususer/{id}",
			"site_info": "api/s/{site}/stat/sysinfo",
			"static_dns_list": "api/s/{site}/rest/static-dns",
			"static_dns_create": "api/s/{site}/rest/static-dns",
			"static_dns_update": "api/s/{site}/rest/static-dns/{id}",
			"static_dns_delete": "api/s/{site}/rest/static-dns/{id}"
		},
		"legacy": {
			"radius_list": "api/s/{site}/rest/account",
			"radius_add": "api/s/{site}/rest/account",
			"radius_update": "api/s/{site}/rest/account/{id}",
			"radius_delete": "api/s/{site}/rest/account/{id}",
			"admin_list": "api/s/{site}/rest/admin",
			"sites_list": "api/stat/sites",
			"device_list": "api/s/{site}/stat/device",
			"device_detail": "api/s/{site}/stat/device/{id}",
			"device_stat": "api/s/{site}/stat/device",
			"client_list": "api/s/{site}/stat/sta",
			"client_detail": "api/s/{site}/stat/user/{id}",
			"client_update": "api/s/{site}/rest/user/{id}",
			"client_records": "api/s/{site}/rest/user",
			"device_update": "api/s/{site}/rest/device/{id}",
			"port_config": "api/s/{site}/rest/portconf",
			"network_config": "api/s/{site}/rest/networkconf",
			"network_config_update": "api/s/{site}/rest/networkconf/{id}",
			"static_dns_list": "api/s/{site}/rest/static-dns",
			"static_dns_create": "api/s/{site}/rest/static-dns",
			"static_dns_update": "api/s/{site}/rest/static-dns/{id}",
			"static_dns_delete": "api/s/{site}/rest/static-dns/{id}"
		}
	},
	"protect": {
		"unifi_protect_os_v2": {
			"site_info": "api/bootstrap",
			"site_info_v2": "v2/api/site/{site}/info",
			"camera_patch": "api/cameras/{id}",
			"camera_reboot": "api/cameras/{id}/reboot",
			"camera_resolution_scale_hd": "api/cameras/{id}/resolutionScale/HD",
			"camera_resolution_scale_2k": "api/cameras/{id}/resolutionScale/2K",
			"camera_resolution_scale_4k": "api/cameras/{id}/resolutionScale/4K"
		}
	}
};
const SNAPSHOT_TYPES = {
	"network": "network",
	"protect": "protect"
};
const SNAPSHOT_VERSIONS = {
	"network": ["unifi_os_v2", "unifi_os_v1", "legacy"],
	"protect": ["unifi_protect_os_v2"]
};

describe("the endpoint table is a view generated from the rows", () => {
	test("deriveCompat(ROWS) deep-equals today's endpoints, types and versions", () => {
		const view = deriveCompat(ROWS);
		expect(view.endpoints).toEqual(SNAPSHOT_ENDPOINTS);
		expect(view.ENDPOINT_TYPES).toEqual(SNAPSHOT_TYPES);
		expect(view.ENDPOINT_VERSIONS).toEqual(SNAPSHOT_VERSIONS);
	});

	test("src/lib/endpoints.mjs exports the derived view unchanged", () => {
		expect(endpoints).toEqual(SNAPSHOT_ENDPOINTS);
		expect(ENDPOINT_TYPES).toEqual(SNAPSHOT_TYPES);
		expect(ENDPOINT_VERSIONS).toEqual(SNAPSHOT_VERSIONS);
	});

	test("type, bucket and key order match the snapshot, so JSON.stringify and resolveEndpoint behave as they did", () => {
		expect(Object.keys(endpoints)).toEqual(Object.keys(SNAPSHOT_ENDPOINTS));
		for (const type of Object.keys(SNAPSHOT_ENDPOINTS)) {
			expect(Object.keys(endpoints[type])).toEqual(Object.keys(SNAPSHOT_ENDPOINTS[type]));
			for (const bucket of Object.keys(SNAPSHOT_ENDPOINTS[type])) {
				expect(Object.keys(endpoints[type][bucket]), `${type}/${bucket}`).toEqual(Object.keys(SNAPSHOT_ENDPOINTS[type][bucket]));
			}
		}
		expect(JSON.stringify(endpoints)).toBe(JSON.stringify(SNAPSHOT_ENDPOINTS));
		expect(JSON.stringify(deriveCompat(ROWS).endpoints)).toBe(JSON.stringify(SNAPSHOT_ENDPOINTS));
	});

	test("a compat key that is not in the bucket's key list throws instead of being added in table order", () => {
		const stray = { ...ROWS[0], compat: [{ type: "network", bucket: "legacy", key: "not_a_key" }] };
		expect(() => deriveCompat([stray])).toThrow(/not_a_key/);
		const badBucket = { ...ROWS[0], compat: [{ type: "network", bucket: "no_bucket", key: "radius_list" }] };
		expect(() => deriveCompat([badBucket])).toThrow(/no_bucket/);
	});

	test("every snapshot key maps to a row, and a key shared by two buckets is one row with two compat entries", () => {
		const seen = new Map();
		for (const row of ROWS) {
			for (const c of row.compat) {
				const k = `${c.type}/${c.bucket}/${c.key}`;
				expect(seen.has(k), `${k} is claimed by two rows`).toBe(false);
				seen.set(k, row.id);
			}
		}
		let expected = 0;
		for (const [type, buckets] of Object.entries(SNAPSHOT_ENDPOINTS)) {
			for (const [bucket, keys] of Object.entries(buckets)) {
				for (const key of Object.keys(keys)) {
					expected += 1;
					expect(seen.has(`${type}/${bucket}/${key}`), `${type}/${bucket}/${key} has no row`).toBe(true);
				}
			}
		}
		expect(seen.size).toBe(expected);
		expect(seen.get("network/unifi_os_v1/static_dns_list")).toBe(seen.get("network/legacy/static_dns_list"));
	});
});
