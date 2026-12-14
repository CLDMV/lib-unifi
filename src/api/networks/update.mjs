/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/networks/update.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T18:30:09-08:00 (1797042609)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { self } from "@cldmv/slothlet/runtime";
import { ValidationError } from "../../lib/errors.mjs";
import { laneForId, noSurface, walkWrite } from "../../lib/crud.mjs";
import { hasLegacySession } from "../../lib/legacy-session.mjs";
import { canonicalIpv4, isIpv4 } from "../../lib/ipv4.mjs";
import { dropNetworks } from "../../lib/enrich/sources.mjs";

/**
 * @fileoverview `networks.update(id, patch, options)` — the normalised
 * `network.dns.set` write: the DHCP DNS servers and/or the search domain a
 * network hands out.
 *
 * `patch` is `{ dns?: string[]|null, domain?: string|null }`. An empty or null
 * `dns` stops the custom servers (the gateway hands out itself); a null
 * `domain` clears the search domain. The legacy API has four DHCP DNS slots, so
 * it refuses more than four servers; the official API takes the whole list.
 *
 * Every write takes `{ dryRun: true }` and answers the change it would make:
 * `{ dryRun: true, capability, request: { method, url, body } }`. Dry-run
 * answers never carry credentials — the request's headers are not included.
 *
 * @param {string} id the network id (`network.id` from `networks.list()`)
 * @param {{ dns?: string[]|null, domain?: string|null }} patch
 * @param {{ dryRun?: boolean }} [options]
 * @returns {Promise<object>} `{ ok: true, capability, id, changed, response }` — `response`
 *   is the console's own answer, on both paths — or the dry-run
 *   request description
 * @throws {CapabilityError} when neither path can serve the write
 * @throws {ValidationError} on a bad id or patch
 */
export default async function update(id, patch = {}, options = {}) {
	if (typeof id !== "string" || id.trim() === "") {
		throw new ValidationError("VALIDATION_ID_REQUIRED", "networks.update needs the network id");
	}
	const { dns, domain } = patch ?? {};
	if (dns !== undefined && dns !== null && !Array.isArray(dns)) {
		throw new ValidationError(
			"VALIDATION_DNS_LIST",
			"patch.dns must be an array of server IPs, or null to stop handing custom servers out"
		);
	}
	if (Array.isArray(dns)) {
		for (const server of dns) {
			if (typeof server !== "string" || !isIpv4(server)) {
				throw new ValidationError("VALIDATION_DNS_SERVER", `patch.dns entries must be IPv4 addresses, got ${JSON.stringify(server)}`);
			}
		}
	}
	if (domain !== undefined && domain !== null && (typeof domain !== "string" || domain.trim() === "")) {
		throw new ValidationError("VALIDATION_DOMAIN", "patch.domain must be a non-empty string, or null to clear it");
	}
	const changed = {};
	if (dns !== undefined) changed.dns = Array.isArray(dns) ? dns.map((server) => canonicalIpv4(server)) : dns;
	if (domain !== undefined) changed.domain = domain;

	// dryRun is snapshotted once (review S-2): a getter that flips between
	// reads must not answer real to the gate and dry to the send, or the
	// reverse.
	const dryRun = options?.dryRun === true;
	// A read-modify-write stays in the lane of the network read the id came from (the official body is built from the stored network,
	// the legacy one from the patch alone): a refusal there never moves the write to the other lane, which would be another store.
	const caps = await self.capabilities();
	const unavailable = () =>
		noSurface(
			"networks",
			"no networks write surface: neither the official Integration API nor the legacy controller API answered the probe"
		);
	const lane = await laneForId("networks.list", caps.networks, id, {
		// The id's form picks the API (design Q22 (a), r3): the form's lane needs the credentials' state, while the fallback's
		// `legacySession` stays false — the strict verdict gates that fallback, as the confined plan's lane always said.
		legacySession: false,
		legacyConfigured: hasLegacySession(caps, true),
		officialSession: caps.official === true
	});
	// The probe found no lane for the collection and no list read has answered: nothing is sent, as the probe's verdict always decided.
	if (lane === null) throw unavailable();
	// The legacy body has four dhcpd_dns_N slots; a fifth server would be dropped
	// silently. (The official body carries the whole array, so it is not capped.)
	if (lane === "legacy" && Array.isArray(dns) && dns.length > 4) {
		throw new ValidationError(
			"VALIDATION_DNS_LIST",
			`patch.dns takes at most 4 servers on the legacy API (four dhcpd_dns slots), got ${dns.length}`
		);
	}
	const done = await walkWrite(
		"networks.update",
		{
			vars: { id },
			input: { dns: changed.dns, domain },
			confine: { lane },
			unavailable
		},
		{ dryRun }
	);
	if (dryRun) return done;
	// A real write changes what clients are placed on: the cached networks are dropped.
	dropNetworks();
	// A failed write threw in the transport, so a returned one succeeded.
	const { row, attempts } = done;
	return lane === "official"
		? { ok: true, capability: "official", id, changed, response: done.response, row, attempts }
		: { ok: true, capability: "legacy", id, changed, response: done.response, row, attempts };
}
