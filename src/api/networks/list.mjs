/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/networks/list.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T09:01:57-08:00 (1796835717)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { noSurface, walkRead } from "../../lib/crud.mjs";
import { officialNetworkFromDetail } from "../../lib/normalize/network.mjs";
import { enrichEnabled, enrichNetworks } from "../../lib/enrich/index.mjs";
import { networksGeneration, rememberNetworks } from "../../lib/enrich/sources.mjs";

/**
 * @fileoverview `networks.list()` — every network/VLAN the controller serves,
 * normalized onto
 * `network { id, name, vlan, cidr, gateway, dhcp { range, leaseSec }, dns { servers[], domain }, kind }`.
 *
 * The official Integration API row is tried first; the legacy `rest/networkconf` row
 * answers when it refuses. When the official row answers, the leaf reads the networks
 * overview page and then each network's details (the DHCP DNS override lives only in the
 * details), so a small network's handful of networks cost one request each beyond the
 * list; the detail reads stay in the official lane.
 *
 * `dhcp.mode` is the official network's own `dhcpConfiguration.mode` (`SERVER`, `RELAY`, ...; null on an official row that has none). It is official-lane only: a legacy row has no `mode` key.
 * Enrichment (on unless `enrich: false` here or on createUnifi) adds `dhcp.enabled`: the legacy `dhcpd_enabled` flag, or on the official
 * lane `true` for mode `SERVER` and `false` for `RELAY` (the `RELAY` mapping is unverified). Any other mode, or a flag that is not a
 * boolean, leaves `enabled` out. The networks read here are also what a `clients.list` right after places clients on, so it needs no
 * network read of its own.
 *
 * @param {{ enrich?: boolean }} [options]
 * @returns {Promise<object[]>}
 * @throws {ValidationError} VALIDATION_ENRICH_INVALID when `enrich` is not a boolean
 * @throws {CapabilityError} when neither path can serve the read
 */
export default async function list(options = {}) {
	const enrich = enrichEnabled(options);
	// Taken before the read: a network write that lands while it is out must not be overwritten by what it stores.
	const generation = networksGeneration();
	const unavailable = () =>
		noSurface("networks", "no networks surface: neither the official Integration API nor the legacy controller API answered the probe");
	const overview = await walkRead("networks.list", { unavailable });
	const lane = overview.lane;
	let networks = overview.data;
	if (lane === "official") {
		networks = [];
		for (const entry of overview.data) {
			const detail = await walkRead("networks.get", { vars: { id: entry.id }, confine: { lane: "official" }, unavailable });
			const normalized = officialNetworkFromDetail(detail.data);
			if (normalized) networks.push(normalized);
		}
	}
	await rememberNetworks(lane, networks, generation);
	return enrich ? enrichNetworks(networks, { lane }) : networks;
}
