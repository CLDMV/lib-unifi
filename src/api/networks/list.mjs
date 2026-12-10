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
 * @returns {Promise<object[]>}
 * @throws {CapabilityError} when neither path can serve the read
 */
export default async function list() {
	const unavailable = () =>
		noSurface("networks", "no networks surface: neither the official Integration API nor the legacy controller API answered the probe");
	const overview = await walkRead("networks.list", { unavailable });
	if (overview.lane === "legacy") return overview.data;
	const networks = [];
	for (const entry of overview.data) {
		const detail = await walkRead("networks.get", { vars: { id: entry.id }, confine: { lane: "official" }, unavailable });
		const normalized = officialNetworkFromDetail(detail.data);
		if (normalized) networks.push(normalized);
	}
	return networks;
}
