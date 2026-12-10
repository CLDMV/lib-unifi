/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/dns/records/list.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-11-28T03:44:11-08:00 (1795866251)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { walkRead } from "../../../lib/crud.mjs";
import { recordsUnavailable } from "../../../lib/dns.mjs";

/**
 * @fileoverview `dns.records.list()` — every local DNS record the site
 * carries, normalized onto `record { id, type, enabled, domain, ttl, data, origin }`.
 *
 * The read goes through the shared refusal walk: the official `/dns/policies`
 * collection (all pages) first, then the static-DNS rows (`v2/api/site/{site}/
 * static-dns` on UniFi OS 8.2+, `api/s/{site}/rest/static-dns` otherwise,
 * newest by the controller's version first) when the official row refuses.
 * Forward Domain rules appear here as records too — `dns.forward.list()`
 * filters them. A walk in which every row refused is a
 * `CAPABILITY_UNAVAILABLE` naming each row's answer, never an empty list.
 *
 * @returns {Promise<object[]>}
 * @throws {CapabilityError} when no path can serve the read
 */
export default async function list() {
	const { data } = await walkRead("dns.records.list", { idOf: (policy) => policy?.id, unavailable: recordsUnavailable });
	return data;
}
