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
import { networkRefusal } from "../../../lib/applications.mjs";

/**
 * @fileoverview `dns.forward.list()` — the site's Forward Domain rules, the
 * per-domain forwarding the mode-1 plan applies (a domain and its subdomains
 * forwarded to one target server): `{ domain, target, id, enabled }`.
 *
 * The rules are records on the site's DNS store — `FORWARD_DOMAIN` policies on
 * the official path, `record_type: "forward"` rows on the legacy static-DNS
 * collection — so this leaf filters the record read, by the lane that
 * answered it (a refused official read that the legacy rows answered is
 * filtered as legacy). When the probe classified `dns.forward: "none"` there
 * is no forward store and the answer is `[]` (an absent store holds no rules).
 *
 * @returns {Promise<object[]>}
 */
export default async function list() {
	const caps = await self.capabilities();
	// One check before any lane is chosen (lib-unifi#58): on a Protect-only device the Network calls fail here, not with an empty list.
	const refusal = networkRefusal(caps, "dns.forward.list");
	if (refusal) throw refusal;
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
