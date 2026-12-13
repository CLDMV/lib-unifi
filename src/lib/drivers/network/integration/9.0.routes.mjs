/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/network/integration/9.0.routes.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T19:24:34-08:00 (1797132274)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The Integration API driver, from Network 9.0: every official route the specs we have (9.0.99 to 11.1.61) carry,
 * mechanically from the old OFFICIAL_PLANS. One driver for now, because the specs haven't been compared per route; splitting it by
 * version where they differ is DESIGN-63 step 10. A trailing "/actions" POST is an action, a collection POST a create.
 */

import { RECORDED_NETWORK, answered, empty, refused, OLDER_NETWORK, KIND_BY_METHOD, slugOf, routes } from "../../row.mjs";

export const OFFICIAL_SOURCE = "Integration API reference (specs 9.0.99-11.1.61)";

/** Recorded evidence on the official lane, by op (OS 11.1.61, View Only). */
const OFFICIAL_EVIDENCE = {
	"networks.list": [answered("view-only", RECORDED_NETWORK)],
	"networks.get": [answered("view-only", RECORDED_NETWORK)],
	"clients.list": [answered("view-only", RECORDED_NETWORK)],
	"clients.get": [answered("view-only", RECORDED_NETWORK)],
	"devices.list": [answered("view-only", RECORDED_NETWORK)],
	"devices.get": [answered("view-only", RECORDED_NETWORK)],
	"dns.records.list": [empty("view-only", RECORDED_NETWORK)],
	"sites.list": [answered("view-only", RECORDED_NETWORK)],
	info: [answered("view-only", RECORDED_NETWORK)],
	"devices.tags.list": [answered("view-only", RECORDED_NETWORK)],
	"devices.statistics.latest": [answered("view-only", RECORDED_NETWORK)],
	"dpi.applications.list": [answered("view-only", RECORDED_NETWORK)],
	"dpi.categories.list": [answered("view-only", RECORDED_NETWORK)],
	"firewall.zones.list": [answered("view-only", RECORDED_NETWORK)],
	"firewall.acl.ordering.get": [answered("view-only", RECORDED_NETWORK)],
	"radius.profiles.list": [answered("view-only", RECORDED_NETWORK)],
	"vpn.servers.list": [answered("view-only", RECORDED_NETWORK)],
	"wan.list": [answered("view-only", RECORDED_NETWORK)],
	"wlans.list": [answered("view-only", RECORDED_NETWORK)],
	"wlans.get": [answered("view-only", RECORDED_NETWORK)],
	"firewall.acl.list": [empty("view-only", RECORDED_NETWORK)],
	"hotspot.vouchers.list": [empty("view-only", RECORDED_NETWORK)],
	"devices.pending.list": [empty("view-only", RECORDED_NETWORK)],
	"switching.lags.list": [empty("view-only", RECORDED_NETWORK)],
	"switching.stacks.list": [empty("view-only", RECORDED_NETWORK)],
	"switching.mclag.list": [empty("view-only", RECORDED_NETWORK)],
	"firewall.matching.list": [empty("view-only", RECORDED_NETWORK)],
	"vpn.tunnels.list": [empty("view-only", RECORDED_NETWORK)],
	// The 11.1.61 recording asked with the query and doesn't show this 400; it is known only from the first recordings.
	"firewall.policies.ordering.get": [refused(400, "view-only", OLDER_NETWORK)]
};

/**
 * The official routes, mechanically from the old OFFICIAL_PLANS: [op, method, relative path, topLevel].
 * A trailing "/actions" POST is an action, a collection POST a create.
 * @type {[string, import("../../row.mjs").Row["method"], string, boolean][]}
 */
const OFFICIAL_ROUTES = [
	["info", "GET", "info", true],
	["sites.list", "GET", "sites", true],
	["networks.list", "GET", "networks", false],
	["networks.create", "POST", "networks", false],
	["networks.get", "GET", "networks/{id}", false],
	["networks.update", "PUT", "networks/{id}", false],
	["networks.delete", "DELETE", "networks/{id}", false],
	["clients.list", "GET", "clients", false],
	["clients.get", "GET", "clients/{id}", false],
	["clients.guest.authorize", "POST", "clients/{id}/actions", false],
	["clients.guest.unauthorize", "POST", "clients/{id}/actions", false],
	["devices.list", "GET", "devices", false],
	["devices.get", "GET", "devices/{id}", false],
	["devices.adopt", "POST", "devices", false],
	["devices.forget", "DELETE", "devices/{id}", false],
	["devices.action", "POST", "devices/{id}/actions", false],
	["devices.port.action", "POST", "devices/{id}/interfaces/ports/{portIdx}/actions", false],
	["devices.tags.list", "GET", "device-tags", false],
	["devices.pending.list", "GET", "pending-devices", true],
	["devices.statistics.latest", "GET", "devices/{id}/statistics/latest", false],
	["dns.records.list", "GET", "dns/policies", false],
	["dns.records.create", "POST", "dns/policies", false],
	["dns.records.get", "GET", "dns/policies/{id}", false],
	["dns.records.update", "PUT", "dns/policies/{id}", false],
	["dns.records.delete", "DELETE", "dns/policies/{id}", false],
	["dns.forward.create", "POST", "dns/policies", false],
	["dns.forward.list", "GET", "dns/policies", false],
	["dns.forward.update", "PUT", "dns/policies/{id}", false],
	["firewall.policies.list", "GET", "firewall/policies", false],
	["firewall.policies.create", "POST", "firewall/policies", false],
	["firewall.policies.get", "GET", "firewall/policies/{id}", false],
	["firewall.policies.update", "PUT", "firewall/policies/{id}", false],
	["firewall.policies.patch", "PATCH", "firewall/policies/{id}", false],
	["firewall.policies.delete", "DELETE", "firewall/policies/{id}", false],
	["firewall.policies.ordering.get", "GET", "firewall/policies/ordering", false],
	["firewall.policies.ordering.set", "PUT", "firewall/policies/ordering", false],
	["firewall.zones.list", "GET", "firewall/zones", false],
	["firewall.zones.create", "POST", "firewall/zones", false],
	["firewall.zones.get", "GET", "firewall/zones/{id}", false],
	["firewall.zones.update", "PUT", "firewall/zones/{id}", false],
	["firewall.zones.delete", "DELETE", "firewall/zones/{id}", false],
	["firewall.acl.list", "GET", "acl-rules", false],
	["firewall.acl.create", "POST", "acl-rules", false],
	["firewall.acl.get", "GET", "acl-rules/{id}", false],
	["firewall.acl.update", "PUT", "acl-rules/{id}", false],
	["firewall.acl.delete", "DELETE", "acl-rules/{id}", false],
	["firewall.acl.ordering.get", "GET", "acl-rules/ordering", false],
	["firewall.acl.ordering.set", "PUT", "acl-rules/ordering", false],
	["firewall.matching.list", "GET", "traffic-matching-lists", false],
	["firewall.matching.create", "POST", "traffic-matching-lists", false],
	["firewall.matching.get", "GET", "traffic-matching-lists/{id}", false],
	["firewall.matching.update", "PUT", "traffic-matching-lists/{id}", false],
	["firewall.matching.delete", "DELETE", "traffic-matching-lists/{id}", false],
	["wlans.list", "GET", "wifi/broadcasts", false],
	["wlans.create", "POST", "wifi/broadcasts", false],
	["wlans.get", "GET", "wifi/broadcasts/{id}", false],
	["wlans.update", "PUT", "wifi/broadcasts/{id}", false],
	["wlans.delete", "DELETE", "wifi/broadcasts/{id}", false],
	["hotspot.vouchers.list", "GET", "hotspot/vouchers", false],
	["hotspot.vouchers.create", "POST", "hotspot/vouchers", false],
	["hotspot.vouchers.get", "GET", "hotspot/vouchers/{id}", false],
	["hotspot.vouchers.delete", "DELETE", "hotspot/vouchers/{id}", false],
	["hotspot.vouchers.purge", "DELETE", "hotspot/vouchers", false],
	["radius.profiles.list", "GET", "radius/profiles", false],
	["switching.lags.list", "GET", "switching/lags", false],
	["switching.lags.get", "GET", "switching/lags/{id}", false],
	["switching.stacks.list", "GET", "switching/switch-stacks", false],
	["switching.stacks.get", "GET", "switching/switch-stacks/{id}", false],
	["switching.mclag.list", "GET", "switching/mc-lag-domains", false],
	["switching.mclag.get", "GET", "switching/mc-lag-domains/{id}", false],
	["vpn.servers.list", "GET", "vpn/servers", false],
	["vpn.tunnels.list", "GET", "vpn/site-to-site-tunnels", false],
	["wan.list", "GET", "wans", false],
	["dpi.applications.list", "GET", "dpi/applications", true],
	["dpi.categories.list", "GET", "dpi/categories", true],
	["countries.list", "GET", "countries", true]
];

/**
 * @param {[string, import("../../row.mjs").Row["method"], string, boolean][]} routesList
 * @returns {import("../../row.mjs").Row[]}
 */
function officialRows(routesList) {
	return routesList.map(([op, method, relative, topLevel]) => {
		const evidence = OFFICIAL_EVIDENCE[op] ?? [];
		return {
			id: `${op}@official:${slugOf(relative)}`,
			op,
			lane: "official",
			// Coarse on purpose: the first path segment only ("firewall:official" spans policies, zones, acl). Stage 4 must not use an
			// official row's family for family-affinity or confinement; only the legacy families are meant for that.
			family: `${relative.split("/")[0]}:official`,
			kind: method === "POST" && relative.endsWith("/actions") ? "action" : KIND_BY_METHOD[method],
			method,
			path: relative,
			prefix: topLevel ? "official-root" : "official-site",
			surface: "any",
			network: { min: "9.0", max: null },
			os: null,
			forms: [],
			batch: false,
			empty: "conclusive",
			ready: true,
			blockedBy: null,
			derived: false,
			confidence: "doc",
			sources: [OFFICIAL_SOURCE],
			verified: evidence.some((e) => e.outcome === "answered" || e.outcome === "empty"),
			evidence,
			compat: []
		};
	});
}

export default routes(
	{ name: "9.0", app: "network", api: "integration", surface: "any", versions: { min: "9.0", max: null } },
	officialRows(OFFICIAL_ROUTES)
);
