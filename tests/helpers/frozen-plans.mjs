/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/helpers/frozen-plans.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:00:00-08:00 (1796889600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A frozen copy of the two route plans the closures answered before they were generated from the row table
 * (`LEGACY_PLANS` and `OFFICIAL_PLANS` in `src/lib/auth-client.mjs` at lib-unifi#33 stage 10). The tests compare what is generated now
 * against it, so a change to the table that moves a route the closures reach fails here first.
 */

/** The legacy plans: the endpoint key in the compat view, the method and the id slot. */
export const FROZEN_LEGACY_PLANS = Object.freeze({
	"networks.list": { endpoint: "network_config", method: "GET" },
	"networks.get": { endpoint: "network_config_update", method: "GET", needsId: "id" },
	"networks.update": { endpoint: "network_config_update", method: "PUT", needsId: "id" },
	"clients.list": { endpoint: "client_list", method: "GET" },
	"clients.records": { endpoint: "client_records", method: "GET" },
	"clients.get": { endpoint: "client_detail", method: "GET", needsId: "id" },
	"clients.fixed.ip.set": { endpoint: "client_update", method: "PUT", needsId: "id" },
	"devices.list": { endpoint: "device_list", method: "GET" },
	"devices.get": { endpoint: "device_detail", method: "GET", needsId: "id" },
	"devices.statistics.list": { endpoint: "device_stat", method: "GET" },
	"devices.config.update": { endpoint: "device_update", method: "PUT", needsId: "id" },
	"admins.list": { endpoint: "admin_list", method: "GET" },
	"admins.get": { endpoint: "admin_detail", method: "GET", needsId: "id" },
	"radius.users.list": { endpoint: "radius_list", method: "GET" },
	"radius.users.create": { endpoint: "radius_add", method: "POST" },
	"radius.users.update": { endpoint: "radius_update", method: "PUT", needsId: "id" },
	"radius.users.delete": { endpoint: "radius_delete", method: "DELETE", needsId: "id" },
	"dns.records.list": { endpoint: "static_dns_list", method: "GET" },
	"dns.forward.create": { endpoint: "static_dns_create", method: "POST" },
	"dns.forward.update": { endpoint: "static_dns_update", method: "PUT", needsId: "id" },
	"sites.list": { endpoint: "sites_list", method: "GET" },
	"switching.ports.list": { endpoint: "port_config", method: "GET" }
});

/** The official plans: the path under the site (or the API root with `topLevel`), the method and the slots. */
export const FROZEN_OFFICIAL_PLANS = Object.freeze({
	info: { relative: "info", method: "GET", topLevel: true },
	"sites.list": { relative: "sites", method: "GET", topLevel: true },
	"networks.list": { relative: "networks", method: "GET" },
	"networks.create": { relative: "networks", method: "POST" },
	"networks.get": { relative: "networks/{id}", method: "GET", needsId: true },
	"networks.update": { relative: "networks/{id}", method: "PUT", needsId: true },
	"networks.delete": { relative: "networks/{id}", method: "DELETE", needsId: true },
	"clients.list": { relative: "clients", method: "GET" },
	"clients.get": { relative: "clients/{id}", method: "GET", needsId: true },
	"clients.guest.authorize": { relative: "clients/{id}/actions", method: "POST", needsId: true },
	"clients.guest.unauthorize": { relative: "clients/{id}/actions", method: "POST", needsId: true },
	"devices.list": { relative: "devices", method: "GET" },
	"devices.get": { relative: "devices/{id}", method: "GET", needsId: true },
	"devices.adopt": { relative: "devices", method: "POST" },
	"devices.forget": { relative: "devices/{id}", method: "DELETE", needsId: true },
	"devices.action": { relative: "devices/{id}/actions", method: "POST", needsId: true },
	"devices.port.action": { relative: "devices/{id}/interfaces/ports/{portIdx}/actions", method: "POST", needsId: true, needsPort: true },
	"devices.tags.list": { relative: "device-tags", method: "GET" },
	"devices.pending.list": { relative: "pending-devices", method: "GET", topLevel: true },
	"devices.statistics.latest": { relative: "devices/{id}/statistics/latest", method: "GET", needsId: true },
	"dns.records.list": { relative: "dns/policies", method: "GET" },
	"dns.records.create": { relative: "dns/policies", method: "POST" },
	"dns.records.get": { relative: "dns/policies/{id}", method: "GET", needsId: true },
	"dns.records.update": { relative: "dns/policies/{id}", method: "PUT", needsId: true },
	"dns.records.delete": { relative: "dns/policies/{id}", method: "DELETE", needsId: true },
	"dns.forward.create": { relative: "dns/policies", method: "POST" },
	"dns.forward.list": { relative: "dns/policies", method: "GET" },
	"dns.forward.update": { relative: "dns/policies/{id}", method: "PUT", needsId: true },
	"firewall.policies.list": { relative: "firewall/policies", method: "GET" },
	"firewall.policies.create": { relative: "firewall/policies", method: "POST" },
	"firewall.policies.get": { relative: "firewall/policies/{id}", method: "GET", needsId: true },
	"firewall.policies.update": { relative: "firewall/policies/{id}", method: "PUT", needsId: true },
	"firewall.policies.patch": { relative: "firewall/policies/{id}", method: "PATCH", needsId: true },
	"firewall.policies.delete": { relative: "firewall/policies/{id}", method: "DELETE", needsId: true },
	"firewall.policies.ordering.get": { relative: "firewall/policies/ordering", method: "GET" },
	"firewall.policies.ordering.set": { relative: "firewall/policies/ordering", method: "PUT" },
	"firewall.zones.list": { relative: "firewall/zones", method: "GET" },
	"firewall.zones.create": { relative: "firewall/zones", method: "POST" },
	"firewall.zones.get": { relative: "firewall/zones/{id}", method: "GET", needsId: true },
	"firewall.zones.update": { relative: "firewall/zones/{id}", method: "PUT", needsId: true },
	"firewall.zones.delete": { relative: "firewall/zones/{id}", method: "DELETE", needsId: true },
	"firewall.acl.list": { relative: "acl-rules", method: "GET" },
	"firewall.acl.create": { relative: "acl-rules", method: "POST" },
	"firewall.acl.get": { relative: "acl-rules/{id}", method: "GET", needsId: true },
	"firewall.acl.update": { relative: "acl-rules/{id}", method: "PUT", needsId: true },
	"firewall.acl.delete": { relative: "acl-rules/{id}", method: "DELETE", needsId: true },
	"firewall.acl.ordering.get": { relative: "acl-rules/ordering", method: "GET" },
	"firewall.acl.ordering.set": { relative: "acl-rules/ordering", method: "PUT" },
	"firewall.matching.list": { relative: "traffic-matching-lists", method: "GET" },
	"firewall.matching.create": { relative: "traffic-matching-lists", method: "POST" },
	"firewall.matching.get": { relative: "traffic-matching-lists/{id}", method: "GET", needsId: true },
	"firewall.matching.update": { relative: "traffic-matching-lists/{id}", method: "PUT", needsId: true },
	"firewall.matching.delete": { relative: "traffic-matching-lists/{id}", method: "DELETE", needsId: true },
	"wlans.list": { relative: "wifi/broadcasts", method: "GET" },
	"wlans.create": { relative: "wifi/broadcasts", method: "POST" },
	"wlans.get": { relative: "wifi/broadcasts/{id}", method: "GET", needsId: true },
	"wlans.update": { relative: "wifi/broadcasts/{id}", method: "PUT", needsId: true },
	"wlans.delete": { relative: "wifi/broadcasts/{id}", method: "DELETE", needsId: true },
	"hotspot.vouchers.list": { relative: "hotspot/vouchers", method: "GET" },
	"hotspot.vouchers.create": { relative: "hotspot/vouchers", method: "POST" },
	"hotspot.vouchers.get": { relative: "hotspot/vouchers/{id}", method: "GET", needsId: true },
	"hotspot.vouchers.delete": { relative: "hotspot/vouchers/{id}", method: "DELETE", needsId: true },
	"hotspot.vouchers.purge": { relative: "hotspot/vouchers", method: "DELETE" },
	"radius.profiles.list": { relative: "radius/profiles", method: "GET" },
	"switching.lags.list": { relative: "switching/lags", method: "GET" },
	"switching.lags.get": { relative: "switching/lags/{id}", method: "GET", needsId: true },
	"switching.stacks.list": { relative: "switching/switch-stacks", method: "GET" },
	"switching.stacks.get": { relative: "switching/switch-stacks/{id}", method: "GET", needsId: true },
	"switching.mclag.list": { relative: "switching/mc-lag-domains", method: "GET" },
	"switching.mclag.get": { relative: "switching/mc-lag-domains/{id}", method: "GET", needsId: true },
	"vpn.servers.list": { relative: "vpn/servers", method: "GET" },
	"vpn.tunnels.list": { relative: "vpn/site-to-site-tunnels", method: "GET" },
	"wan.list": { relative: "wans", method: "GET" },
	"dpi.applications.list": { relative: "dpi/applications", method: "GET", topLevel: true },
	"dpi.categories.list": { relative: "dpi/categories", method: "GET", topLevel: true },
	"countries.list": { relative: "countries", method: "GET", topLevel: true }
});
