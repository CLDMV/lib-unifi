/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/dns/forward/set.mjs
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
import { ValidationError } from "../../../lib/errors.mjs";
import { walkRead, walkWrite } from "../../../lib/crud.mjs";
import { canonicalIpv4 } from "../../../lib/ipv4.mjs";
import { forwardUnavailable } from "../../../lib/dns.mjs";
import { isDomainName, isIpLiteral } from "../../../lib/normalize/dns-record.mjs";
import { FORWARD_DOMAIN_TYPE } from "../../../lib/drivers/official.mjs";
import { LEGACY_FORWARD_TYPE } from "../../../lib/drivers/controller.mjs";
import { networkRefusal } from "../../../lib/applications.mjs";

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
 * It is a read-modify-write, so it stays in one lane: the probe's lane for
 * `dns.forward`, and nothing else picks it (an earlier list read, a transient
 * refusal or a re-login never moves it). The read and the write each walk that
 * lane's rows (the v2 and rest static-DNS families, newest by version first)
 * and never the other lane: a refusal on the official lane is not answered by
 * writing to the static-DNS collection, which would be another store. A 5xx or
 * a timeout on the write gives `writeState: "unknown"` and is not retried.
 *
 * Every write takes `{ dryRun: true }` and answers the change it would make;
 * dry-run answers never carry credentials.
 *
 * @param {{ domain: string, target: string, enabled?: boolean }} forward
 * @param {{ dryRun?: boolean }} [options]
 * @returns {Promise<object>} `{ ok: true, capability, domain, target, id, created, response, row, attempts }`,
 *   or the dry-run request description (with `existing`, `row` and `candidates`)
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
	const typed = typeof forward?.target === "string" ? forward.target.trim() : null;
	if (!typed || !isIpLiteral(typed)) {
		throw new ValidationError(
			"VALIDATION_TARGET",
			`dns.forward.set needs the forwarding target as an IP literal, got ${JSON.stringify(forward?.target)}`
		);
	}
	// An IPv4 target is sent in canonical form (no leading zeros); an IPv6 literal is sent as given.
	const target = canonicalIpv4(typed) ?? typed;

	const caps = await self.capabilities();
	// One check before any lane is chosen (lib-unifi#58): on a Protect-only device the Network calls fail here.
	const refusal = networkRefusal(caps, "dns.forward.set");
	if (refusal) throw refusal;
	if (caps.dns.forward === "none") throw forwardUnavailable();

	// dryRun is snapshotted once (review S-2, same getter-flip class).
	const dryRun = options?.dryRun === true;
	// The probe verdict alone names the lane, never an earlier list read or a transient refusal: the read and the write both stay in it
	// and walk its families, so a refusal there fails closed instead of writing to the other store.
	const lane = caps.dns.forward;
	try {
		const { data: records } = await walkRead("dns.records.list", {
			idOf: (policy) => policy?.id,
			confine: { lane },
			unavailable: forwardUnavailable
		});
		// Any record for the domain counts, enabled or not: replacing a DISABLED rule must not leave it behind and POST a duplicate.
		const existing =
			lane === "official"
				? records.find((record) => record.type === FORWARD_DOMAIN_TYPE && record.domain === domain)
				: records.find(
						(record) =>
							record.type === LEGACY_FORWARD_TYPE &&
							typeof record.domain === "string" &&
							record.domain.replace(/\.$/, "").toLowerCase() === domain
					);
		const done = await walkWrite(
			existing ? "dns.forward.update" : "dns.forward.create",
			{
				vars: { id: existing?.id },
				input: { domain, target, enabled: forward.enabled },
				confine: { lane },
				unavailable: forwardUnavailable
			},
			{ dryRun }
		);
		if (dryRun) return { ...done, existing: existing?.id ?? null };
		// A failed write threw in the transport, so a returned one succeeded.
		const { response, row, attempts } = done;
		const id = lane === "official" ? (response?.id ?? existing?.id ?? null) : (existing?.id ?? response?._id ?? null);
		return { ok: true, capability: lane, domain, target, id, created: !existing, response, row, attempts };
	} catch (error) {
		// An exhausted walk names this leaf, not the record read or the write it was made of.
		if (error?.name === "CapabilityError" && error?.code === "CAPABILITY_UNAVAILABLE") {
			error.capability = "dns.forward";
			error.operation = "dns.forward.set";
		}
		throw error;
	}
}
