/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/dns/forward/set.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T04:56:03-08:00 (1795870563)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { self } from "@cldmv/slothlet/runtime";
import { CapabilityError, ValidationError } from "../../../lib/errors.mjs";
import { legacyRead, transports } from "../../../lib/crud.mjs";
import { officialForwardPolicyBody, legacyForwardBody, isDomainName, isIpLiteral } from "../../../lib/normalize/dns-record.mjs";

/**
 * @fileoverview `dns.forward.set({ domain, target }, options)` — the
 * normalised `dns.forward.set` write: one Forward Domain rule, forwarding
 * `domain` (and its subdomains) to the DNS server at `target`.
 *
 * The official path writes a `FORWARD_DOMAIN` policy on the site's
 * `/dns/policies` collection — creating the policy when none exists for the
 * domain, replacing it when one does. The legacy path writes a
 * `record_type: "forward"` row on the static-DNS collection the same way.
 *
 * Every write takes `{ dryRun: true }` and answers the change it would make;
 * dry-run answers never carry credentials.
 *
 * @param {{ domain: string, target: string, enabled?: boolean }} forward
 * @param {{ dryRun?: boolean }} [options]
 * @returns {Promise<object>} `{ ok, capability, domain, target, id, created }`,
 *   or the dry-run request description
 * @throws {CapabilityError} when the probed `dns.forward` capability is "none"
 * @throws {ValidationError} on a bad domain or target
 */
export default async function set(forward, options = {}) {
	const domain = typeof forward?.domain === "string" ? forward.domain.trim().replace(/\.$/, "").toLowerCase() : null;
	if (!domain || !isDomainName(domain)) {
		throw new ValidationError(
			"VALIDATION_DOMAIN",
			`dns.forward.set needs a base domain (Ubiquiti's guidance: enter the base domain only), got ${JSON.stringify(forward?.domain)}`
		);
	}
	const target = typeof forward?.target === "string" ? forward.target.trim() : null;
	if (!target || !isIpLiteral(target)) {
		throw new ValidationError(
			"VALIDATION_TARGET",
			`dns.forward.set needs the forwarding target as an IP literal, got ${JSON.stringify(forward?.target)}`
		);
	}

	const caps = await self.capabilities();
	if (caps.dns.forward === "none") {
		throw new CapabilityError(
			"CAPABILITY_UNAVAILABLE",
			"the probe found no Forward Domain capability: neither the official dns/policies collection nor a 9.x legacy static-DNS store answered",
			{
				capability: "dns.forward",
				hint: "the Forward Domain record type needs a 9.x (or later) Network application; the console update is a step for the operator"
			}
		);
	}

	// dryRun is snapshotted once (review S-2, same getter-flip class).
	const dryRun = options?.dryRun === true;
	if (caps.dns.forward === "official") {
		const body = officialForwardPolicyBody({ domain, target, enabled: forward.enabled });
		// Any policy for the domain counts — replacing a DISABLED rule must not
		// leave the disabled one behind and POST a duplicate.
		const existing = (await self.dns.forward.list()).find((rule) => rule.domain === domain);
		const route = existing ? "dns.forward.update" : "dns.forward.create";
		const plan = await transports().call(route, { id: existing?.id, body, table: "official", dryRun });
		if (dryRun) {
			return { ...plan, existing: existing?.id ?? null };
		}
		const response = plan;
		return { ok: true, capability: "official", domain, target, id: response?.id ?? existing?.id ?? null, created: !existing, response };
	}

	// Legacy: the static-DNS collection.
	const body = legacyForwardBody({ domain, target, enabled: forward.enabled });
	const rows = await legacyRead("dns.records.list");
	const existing = rows.find(
		(row) => typeof row?.key === "string" && row.key.replace(/\.$/, "").toLowerCase() === domain && row.record_type === "forward"
	);
	const route = existing ? "dns.forward.update" : "dns.forward.create";
	const response = await transports().call(route, { id: existing?._id, data: body, table: "legacy", dryRun });
	if (dryRun) {
		return { ...response, existing: existing?._id ?? null };
	}
	// The transport already threw on a non-2xx status, so only an explicit
	// `meta.rc` error in the envelope marks the write failed.
	const ok = response?.meta?.rc ? response.meta.rc === "ok" : true;
	return { ok, capability: "legacy", domain, target, id: existing?._id ?? response?._id ?? null, created: !existing, response };
}
