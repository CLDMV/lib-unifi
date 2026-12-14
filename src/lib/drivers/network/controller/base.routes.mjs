/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/network/controller/base.routes.mjs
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
 * @fileoverview The Network controller base driver: the legacy routes every controller answers, on any surface and any version.
 * Holds what does not differ — the rows the older drivers fall back to. `detect.sysinfo` and `detect.sites` belong here (they are
 * Network routes, not UniFi OS ones). One row overrides the driver's range: `clients.records@legacy:stat-alluser` has no known
 * range (`network: null`, never range-matched) while the driver's default is any version.
 */

import { RECORDED_NETWORK, answered, empty, refused, denied, LEGACY, legacy, routes } from "../../row.mjs";

export default routes({ name: "base", app: "network", api: "controller", surface: "any", versions: { min: null, max: null } }, [
	// networks
	legacy({
		id: "networks.list@legacy:rest-networkconf",
		op: "networks.list",
		family: "networkconf",
		method: "GET",
		path: "api/s/{site}/rest/networkconf",
		confidence: "cli",
		sources: ["unifi-cli lib/api/map/map.mjs:80"],
		verified: true,
		evidence: [answered(null, RECORDED_NETWORK)],
		compat: [LEGACY("legacy", "network_config")]
	}),
	legacy({
		id: "networks.get@legacy:rest-networkconf-id",
		op: "networks.get",
		family: "networkconf",
		method: "GET",
		path: "api/s/{site}/rest/networkconf/{id}",
		confidence: "doc",
		sources: ["lib-unifi docs/api-coverage.md row (not in unifi-cli)"],
		verified: false
	}),
	legacy({
		id: "networks.update@legacy:rest-networkconf-id",
		op: "networks.update",
		family: "networkconf",
		method: "PUT",
		path: "api/s/{site}/rest/networkconf/{id}",
		confidence: "doc",
		sources: ["lib-unifi docs/api-coverage.md row"],
		verified: false,
		compat: [LEGACY("legacy", "network_config_update")]
	}),
	// clients
	legacy({
		id: "clients.list@legacy:stat-sta",
		op: "clients.list",
		family: "clients:stat",
		method: "GET",
		path: "api/s/{site}/stat/sta",
		// What the answer can't do without (lib-unifi#63 step 7a): a list at `data` with at least one row that has a MAC.
		valid: { list: "data", row: { mac: "mac" } },
		confidence: "cli",
		sources: ["unifi-cli lib/api/map/map.mjs:75"],
		verified: true,
		evidence: [answered(null, RECORDED_NETWORK)],
		compat: [LEGACY("legacy", "client_list")]
	}),
	legacy({
		id: "clients.records@legacy:rest-user",
		op: "clients.records",
		family: "clients:user",
		method: "GET",
		path: "api/s/{site}/rest/user",
		// What the answer can't do without (lib-unifi#63 step 7a): a list at `data` with at least one row that has a MAC.
		valid: { list: "data", row: { mac: "mac" } },
		confidence: "cli",
		sources: ["unifi-cli scripts/testCameras.mjs (probe script)", "lib-unifi row"],
		verified: true,
		evidence: [answered(null, RECORDED_NETWORK)],
		compat: [LEGACY("legacy", "client_records")]
	}),
	legacy({
		id: "clients.records@legacy:stat-alluser",
		op: "clients.records",
		family: "clients:stat",
		method: "GET",
		path: "api/s/{site}/stat/alluser",
		network: null,
		confidence: "cli",
		sources: ["unifi-cli scripts/testCameras.mjs (probe script)"],
		verified: false,
		ready: false,
		blockedBy: "needs a capture and a normaliser"
	}),
	legacy({
		id: "clients.get@legacy:stat-user-mac",
		op: "clients.get",
		family: "clients:stat",
		method: "GET",
		path: "api/s/{site}/stat/user/{id}",
		confidence: "cli",
		sources: ["unifi-cli lib/api/map/map.mjs:76"],
		verified: false,
		compat: [LEGACY("legacy", "client_detail")]
	}),
	legacy({
		id: "clients.fixed.ip.set@legacy:rest-user-id",
		op: "clients.fixed.ip.set",
		family: "clients:user",
		method: "PUT",
		path: "api/s/{site}/rest/user/{id}",
		forms: ["with-network-id", "without-network-id"],
		confidence: "cli",
		sources: ["unifi-cli tasks/auto-ip.mjs:470-477", "go-unifi", "Art-of-WiFi UniFi-API-client (network_id)"],
		verified: false,
		compat: [LEGACY("legacy", "client_update")]
	}),
	// devices
	legacy({
		id: "devices.list@legacy:stat-device",
		op: "devices.list",
		family: "devices:stat",
		method: "GET",
		path: "api/s/{site}/stat/device",
		// What the answer can't do without (lib-unifi#63 step 7a): a list at `data` with at least one row that has a MAC. The device
		// row's own shape (r4 L1): the device reader reads `macAddress`, then `mac`, then the ucore row's `info.mac`.
		valid: { list: "data", row: { mac: "device-mac" } },
		confidence: "cli",
		sources: ["unifi-cli lib/api/map/map.mjs:70"],
		verified: true,
		evidence: [answered(null, RECORDED_NETWORK)],
		compat: [LEGACY("legacy", "device_list")]
	}),
	legacy({
		id: "devices.get@legacy:stat-device-mac",
		op: "devices.get",
		family: "devices:stat",
		method: "GET",
		path: "api/s/{site}/stat/device/{id}",
		confidence: "cli",
		sources: ["unifi-cli lib/api/map/map.mjs"],
		verified: true,
		evidence: [answered(null, RECORDED_NETWORK)],
		compat: [LEGACY("legacy", "device_detail")]
	}),
	legacy({
		id: "devices.statistics.list@legacy:stat-device",
		op: "devices.statistics.list",
		family: "devices:stat",
		method: "GET",
		path: "api/s/{site}/stat/device",
		confidence: "cli",
		sources: ["unifi-cli lib/api/map/map.mjs:72"],
		verified: true,
		evidence: [answered(null, RECORDED_NETWORK)],
		compat: [LEGACY("legacy", "device_stat")]
	}),
	legacy({
		id: "devices.config.update@legacy:rest-device-id",
		op: "devices.config.update",
		family: "devices:rest",
		method: "PUT",
		path: "api/s/{site}/rest/device/{id}",
		confidence: "doc",
		sources: ["Art-of-WiFi UniFi-API-client set_device_settings_base", "go-unifi updateDevice"],
		verified: false,
		compat: [LEGACY("legacy", "device_update")]
	}),
	// dns
	legacy({
		id: "dns.records.list@legacy:rest-static-dns",
		op: "dns.records.list",
		family: "static-dns:rest",
		method: "GET",
		path: "api/s/{site}/rest/static-dns",
		// What the answer can't do without (lib-unifi#63 step 7a): a list at `data` with at least one row that has an `_id`.
		valid: { list: "data", row: { _id: "string" } },
		confidence: "guess",
		sources: ["lib-unifi table only (no public source, lib-unifi#10)"],
		verified: false,
		evidence: [refused(400, "view-only", RECORDED_NETWORK), refused(400, "admin", "unknown (10 or later)")],
		compat: [LEGACY("unifi_os_v1", "static_dns_list"), LEGACY("legacy", "static_dns_list")]
	}),
	legacy({
		id: "dns.forward.create@legacy:rest-static-dns",
		op: "dns.forward.create",
		family: "static-dns:rest",
		method: "POST",
		path: "api/s/{site}/rest/static-dns",
		confidence: "guess",
		sources: ["lib-unifi table only (no public source, lib-unifi#10)"],
		verified: false,
		compat: [LEGACY("unifi_os_v1", "static_dns_create"), LEGACY("legacy", "static_dns_create")]
	}),
	legacy({
		id: "dns.forward.update@legacy:rest-static-dns-id",
		op: "dns.forward.update",
		family: "static-dns:rest",
		method: "PUT",
		path: "api/s/{site}/rest/static-dns/{id}",
		confidence: "guess",
		sources: ["lib-unifi table only (no public source, lib-unifi#10)"],
		verified: false,
		compat: [LEGACY("unifi_os_v1", "static_dns_update"), LEGACY("legacy", "static_dns_update")]
	}),
	legacy({
		id: "dns.records.delete@legacy:rest-static-dns-id",
		op: "dns.records.delete",
		family: "static-dns:rest",
		method: "DELETE",
		path: "api/s/{site}/rest/static-dns/{id}",
		confidence: "guess",
		sources: ["lib-unifi table only (no public source, lib-unifi#10)"],
		verified: false,
		compat: [LEGACY("unifi_os_v1", "static_dns_delete"), LEGACY("legacy", "static_dns_delete")]
	}),
	// sites, switching
	legacy({
		id: "sites.list@legacy:stat-sites",
		op: "sites.list",
		family: "sites:stat",
		method: "GET",
		path: "api/stat/sites",
		confidence: "cli",
		sources: ["unifi-cli lib/api/map/map.mjs:68"],
		verified: true,
		evidence: [answered(null, RECORDED_NETWORK)],
		compat: [LEGACY("legacy", "sites_list")]
	}),
	legacy({
		id: "switching.ports.list@legacy:rest-portconf",
		op: "switching.ports.list",
		family: "portconf",
		method: "GET",
		path: "api/s/{site}/rest/portconf",
		confidence: "cli",
		sources: ["unifi-cli lib/api/map/map.mjs:79"],
		verified: true,
		evidence: [answered(null, RECORDED_NETWORK)],
		compat: [LEGACY("legacy", "port_config")]
	}),
	// admins (empty answers are inconclusive: a recorded admin got an empty list from stat/admin, on 10 or later)
	legacy({
		id: "admins.list@legacy:stat-admin",
		op: "admins.list",
		family: "admins:stat",
		method: "GET",
		path: "api/stat/admin",
		// What the answer can't do without (lib-unifi#63 step 7a): a list at `data` with at least one row that has an `_id`. An empty list
		// is not wrong — `empty: "inconclusive"` stays the word for it (a complete admin list contains at least the caller, but a recorded
		// admin got an empty one here).
		valid: { list: "data", row: { _id: "string" } },
		empty: "inconclusive",
		confidence: "doc",
		sources: ["Art-of-WiFi UniFi-API-client list_all_admins (lib-unifi#11)"],
		verified: true,
		evidence: [empty("admin", "unknown (10 or later)"), denied(403, "view-only", RECORDED_NETWORK)]
	}),
	legacy({
		id: "admins.list@legacy:cmd-sitemgr",
		op: "admins.list",
		family: "admins:sitemgr",
		kind: "read-command",
		method: "POST",
		path: "api/s/{site}/cmd/sitemgr",
		// What the answer can't do without (lib-unifi#63 step 7a): a list at `data` with at least one row that has an `_id`. An empty list
		// stays `empty: "inconclusive"` (see stat-admin).
		valid: { list: "data", row: { _id: "string" } },
		empty: "inconclusive",
		confidence: "doc",
		sources: ["Art-of-WiFi UniFi-API-client list_admins (lib-unifi#11)"],
		verified: false
	}),
	legacy({
		id: "admins.get@legacy:from-list",
		op: "admins.get",
		family: "admins:derived",
		method: "GET",
		// Derived: walks admins.list and picks the row whose _id matches; no request of its own, so no path.
		path: null,
		derived: true,
		confidence: "guess",
		sources: ["derived from admins.list (no source of its own)"],
		verified: false
	}),
	// detection
	legacy({
		id: "detect.sysinfo@legacy:stat-sysinfo",
		op: "detect.sysinfo",
		family: "detect",
		method: "GET",
		path: "api/s/{site}/stat/sysinfo",
		confidence: "cli",
		sources: ["unifi-cli", "lib-unifi#1 recording"],
		verified: true,
		evidence: [answered(null, RECORDED_NETWORK)],
		compat: [LEGACY("unifi_os_v1", "site_info")]
	}),
	legacy({
		id: "detect.sites@legacy:stat-sites",
		op: "detect.sites",
		family: "detect",
		method: "GET",
		path: "api/stat/sites",
		confidence: "cli",
		sources: ["unifi-cli"],
		verified: true,
		evidence: [answered(null, RECORDED_NETWORK)]
	})
]);
