/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/dns/forward/list.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T20:06:31-08:00 (1797134791)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { self } from "@cldmv/slothlet/runtime";
import { FORWARD_DOMAIN_TYPE } from "../../../lib/drivers/official.mjs";
import { LEGACY_FORWARD_TYPE } from "../../../lib/drivers/controller.mjs";
import { walkRead } from "../../../lib/crud.mjs";
import { forwardListUnavailable, recordsUnavailable } from "../../../lib/dns.mjs";

/**
 * @fileoverview `dns.forward.list()` — the site's Forward Domain rules, the
 * per-domain forwarding the mode-1 plan applies (a domain and its subdomains
 * forwarded to one target server): `{ domain, target, id, enabled }`.
 *
 * The rules are records on the site's DNS store — `FORWARD_DOMAIN` policies on
 * the official path, `record_type: "forward"` rows on the legacy static-DNS
 * collection — so this leaf filters the record read, by the lane that
 * answered it (a refused official read that the legacy rows answered is
 * filtered as legacy). When the probe classified `dns.forward: "none"` the
 * probe could not read a forward store, so an empty list would say "there are
 * no rules", which nobody knows: the leaf refuses instead.
 *
 * @returns {Promise<object[]>}
 * @throws {CapabilityError} CAPABILITY_UNAVAILABLE with `capability: "dns.forward"` and `reason` saying why the probe could not read a
 *   Forward Domain store: `dns-unread` (the store could not be read), `version-unread` (no Network version was read) or `version-too-old`
 *   (a Network version below 9 was read, and Forward Domain needs 9 or later)
 */
export default async function list() {
	const caps = await self.capabilities();
	if (caps.dns.forward === "none") throw forwardListUnavailable(caps.dns.forwardReason);
	const { data, lane } = await walkRead("dns.records.list", { idOf: (policy) => policy?.id, unavailable: recordsUnavailable });
	return data
		.filter((record) => record.type === (lane === "official" ? FORWARD_DOMAIN_TYPE : LEGACY_FORWARD_TYPE))
		.map((record) => ({
			domain: record.domain,
			target: lane === "official" ? record.data.ipAddress : record.data.value,
			id: record.id,
			enabled: record.enabled
		}));
}
