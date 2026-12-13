/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/network/controller/console-8.2.routes.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T20:45:33-08:00 (1797137133)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The Network controller driver from Network 8.2: the static-DNS v2 routes, which shipped in Network 8.2.93
 * (community reposts of the release notes; medium confidence). The rest/static-dns rows behind them stay in the base driver —
 * their 400s are recorded refusals, never a narrowed range.
 */

import { RECORDED_NETWORK, compatOf, empty, legacy, routes } from "../../row.mjs";

export default routes(
	{ name: "console-8.2", app: "network", api: "controller", surface: "unifi-os", versions: { min: "8.2", max: null } },
	[
		legacy({
			id: "dns.records.list@legacy:v2-static-dns",
			op: "dns.records.list",
			family: "static-dns:v2",
			method: "GET",
			path: "v2/api/site/{site}/static-dns",
			surface: "unifi-os",
			network: { min: "8.2", max: null },
			// What the answer can't do without (lib-unifi#63 step 7a): a list at `data` with at least one row that has an `_id`.
			valid: { list: "data", row: { _id: "string" } },
			confidence: "doc",
			sources: ["DNS records shipped in Network 8.2.93 (community reposts of the release notes; medium confidence)", "go-unifi"],
			verified: true,
			evidence: [empty("view-only", RECORDED_NETWORK), empty("admin", "unknown (10 or later)")],
			compat: [compatOf("network", "unifi_os_v2", "static_dns_list")]
		}),
		legacy({
			id: "dns.forward.create@legacy:v2-static-dns",
			op: "dns.forward.create",
			family: "static-dns:v2",
			method: "POST",
			path: "v2/api/site/{site}/static-dns",
			surface: "unifi-os",
			network: { min: "8.2", max: null },
			confidence: "doc",
			sources: ["DNS records shipped in Network 8.2.93 (medium confidence)", "go-unifi"],
			verified: false,
			compat: [compatOf("network", "unifi_os_v2", "static_dns_create")]
		}),
		legacy({
			id: "dns.forward.update@legacy:v2-static-dns-id",
			op: "dns.forward.update",
			family: "static-dns:v2",
			method: "PUT",
			path: "v2/api/site/{site}/static-dns/{id}",
			surface: "unifi-os",
			network: { min: "8.2", max: null },
			confidence: "doc",
			sources: ["DNS records shipped in Network 8.2.93 (medium confidence)", "go-unifi"],
			verified: false,
			compat: [compatOf("network", "unifi_os_v2", "static_dns_update")]
		}),
		legacy({
			id: "dns.records.delete@legacy:v2-static-dns-id",
			op: "dns.records.delete",
			family: "static-dns:v2",
			method: "DELETE",
			path: "v2/api/site/{site}/static-dns/{id}",
			surface: "unifi-os",
			network: { min: "8.2", max: null },
			confidence: "doc",
			sources: ["DNS records shipped in Network 8.2.93 (medium confidence)", "go-unifi"],
			verified: false,
			compat: [compatOf("network", "unifi_os_v2", "static_dns_delete")]
		})
	]
);
