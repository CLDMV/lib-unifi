/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/helpers/scrub.mjs
 *	@Date: 2026-11-28T04:52:37-08:00 (1795870357)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T19:36:21-08:00 (1797046581)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The recorder's scrubber (PLAN §6.2, "Fixtures"), r4 form: an
 * ALLOW-LIST per recorder endpoint. Only the keys the endpoint's documented
 * answer shape carries (the hand-written fixtures' keys) survive; every other
 * key — at any depth — is DROPPED. The r3 shape-preserving deny-list was
 * reversed by the r3 review: it failed open on any unforeseen key, type or
 * format and never scrubbed keys; an allow-list fails closed. When a real
 * controller answer turns out to carry a key worth keeping, extend that
 * endpoint's set here — the recorded output is never committed, it exists so
 * the maintainer can eyeball real response shapes.
 *
 * The drop is unconditional (review M-3): every unknown key — at any depth,
 * numbers included — is gone. A number under an ALLOWED key that reads as a
 * secret (a voucher `code`, a numeric `secret`) is kept but replaced with a
 * documentation stand-in; controller telemetry like `count` and `portIdx`
 * lives in the allow-lists. Everything else unknown — strings, objects, keys
 * that are themselves data (a MAC or a hostname used as an object key,
 * `__proto__`) — is dropped whole.
 *
 * What survives an allowed key is still scrubbed: MACs (separated AND bare
 * 12-hex), IPv4s, IPv6 addresses AND prefixes, uuids and 24-hex ids, every
 * domain that is not an RFC 2606 reserved name, name-bearing string fields,
 * and token/secret values — under every value TYPE now (a numeric password, a
 * string voucher `code`), with camelCase key boundaries matching
 * (`voucherCode`, `apiKey`).
 *
 * The pattern passes run in an order that keeps the stand-ins out of each
 * other's way: uuids and 24-hex ids first (a uuid's last 12-hex segment must
 * not be read as a bare MAC), then separated and bare MACs, then IPv6 (a
 * token shaped like a MAC is left for the MAC pass's stand-ins, which are
 * themselves MAC-shaped and must survive), then IPv4, then domains.
 *
 * Replacement is consistent within one run — the same source value always maps
 * to the same stand-in, so a fixture keeps its internal references.
 *
 * The scrubber is a pure function with no I/O; tests/recorder.test.vitest.mjs
 * asserts its behaviour on synthetic input.
 */

/** Keys every endpoint's answer may carry: the read envelopes and provenance. */
const BASE_KEYS = ["_source", "data", "meta", "rc", "msg", "totalCount", "count", "offset", "limit"];

/** The per-endpoint allow-list, derived from the hand-written fixtures' shapes. */
const ALLOWED_KEYS = {
	"legacy-sysinfo": [
		"autobackup",
		"build",
		"console_display_version",
		"hostname",
		"https_port",
		"inform_port",
		"name",
		"previous_version",
		"timezone",
		"ubnt_device_type",
		"udm_version",
		"update_available",
		"version"
	],
	// The legacy stat/sites row (unpoller/unifi site.go `Site`: _id, name, desc, attr_hidden_id, attr_no_delete, num_new_alarms, health[]),
	// plus device_count and role, which the maintainer's recorded run showed. Only the health row's counts and flags survive: no
	// gw_mac, lan_ip, wan_ip, nameservers or gateways.
	"legacy-sites": [
		"_id",
		"attr_hidden_id",
		"attr_no_delete",
		"desc",
		"device_count",
		"health",
		"name",
		"num_adopted",
		"num_ap",
		"num_disabled",
		"num_disconnected",
		"num_guest",
		"num_gw",
		"num_iot",
		"num_new_alarms",
		"num_pending",
		"num_sta",
		"num_sw",
		"num_user",
		"role",
		"status",
		"subsystem"
	],
	"legacy-devices": [
		"_id",
		"accessPoint",
		"adopted",
		"adoptedAt",
		"channel",
		"channelWidthMHz",
		"bonding_enabled",
		"config_network",
		"configurationId",
		"connector",
		"cpu",
		"deviceId",
		"dns1",
		"dns2",
		"dnssuffix",
		"enabled",
		"features",
		"firmwareUpdatable",
		"firmwareVersion",
		"frequencyGHz",
		"gateway",
		"id",
		"idx",
		"interfaces",
		"ip",
		"ipAddress",
		"last_uplink",
		"mac",
		"macAddress",
		"maxSpeedMbps",
		"mem",
		"model",
		"name",
		"netmask",
		"poe",
		"ports",
		"provisionedAt",
		"radios",
		"rx_bytes-r",
		"speedMbps",
		"standard",
		"state",
		"supported",
		"txPowerMode",
		"tx_bytes-r",
		"type",
		"uplink",
		"uplink_device_name",
		"uplink_mac",
		"uplink_remote_port",
		"uptime",
		"version",
		"wlanStandard"
	],
	// A single device (stat/device/{mac}): the list row's keys plus the per-port and per-radio tables the hand-written detail fixture carries.
	"legacy-device-detail": [],
	"legacy-clients": ["_id", "fixed_ip", "hostname", "ip", "mac", "network", "use_fixedip"],
	"legacy-user-records": ["_id", "fixed_ip", "hostname", "last_connection_network_name", "local_dns_record", "mac", "name", "use_fixedip"],
	"legacy-networkconf": [
		"_id",
		"dhcpd_dns_1",
		"dhcpd_dns_2",
		"dhcpd_dns_3",
		"dhcpd_dns_4",
		"dhcpd_dns_enabled",
		"dhcpd_enabled",
		"dhcpd_leasetime",
		"dhcpd_start",
		"dhcpd_stop",
		"domain_name",
		"dhcpd_gateway",
		"dhcpd_gateway_enabled",
		"enabled",
		"gateway_type",
		"igmp_snooping",
		"ip_subnet",
		"ipaddr",
		"ipaddr_subnet",
		"is_nat",
		"name",
		"networkgroup",
		"purpose",
		"vlan",
		"vlan_enabled",
		"wan_networkgroup",
		"wan_type"
	],
	"legacy-portconf": [
		"_id",
		"autoneg",
		"dot1x",
		"duplex",
		"isolation",
		"name",
		"poe_mode",
		"portconf_id",
		"purpose",
		"speed",
		"stormctrl_enabled",
		"stp_port_mode",
		"trafficshaping_enabled"
	],
	"legacy-static-dns": ["_id", "enabled", "key", "port", "priority", "record_type", "ttl", "value", "weight"],
	// The pre-v2 collection (api/s/{site}/rest/static-dns, #10): the same row shape, unverified.
	"legacy-static-dns-v1": [],
	"legacy-radius-users": ["_id", "name", "tunnel_medium_type", "tunnel_type", "vlan", "x_password"],
	"legacy-admins": [
		"_id",
		"disabled",
		"email",
		"email_alert_enabled",
		"is_admin",
		"is_super",
		"isOwner",
		"isSuper",
		"last_active",
		"name",
		"permissions",
		"push_alert_enabled",
		"readonly",
		"requires_new_password",
		"role",
		"site_role"
	],
	// The same row shapes through the other admin reads (#11): the v2 detail, rest/admin and the site-less stat/admin.
	"legacy-admin-detail": [],
	"legacy-admins-rest": [],
	"legacy-admins-stat": [],
	// The Protect bootstrap detection read: only the NVR object's version survives.
	"legacy-bootstrap": ["nvr", "version"],
	"official-info": ["applicationVersion"],
	"official-sites": ["id", "internalReference", "name"],
	"official-networks": [
		"autoScaleEnabled",
		"dhcpConfiguration",
		"dhcpEnabled",
		"dhcpGuarding",
		"dnsServerIpAddressesOverride",
		"domainName",
		"enabled",
		"hostIpAddress",
		"id",
		"ipv4Configuration",
		"leaseTimeSeconds",
		"management",
		"metadata",
		"mode",
		"name",
		"origin",
		"prefixLength",
		"vlanId"
	],
	"official-clients": [
		"access",
		"connectedAt",
		"hostname",
		"id",
		"ipAddress",
		"isWired",
		"macAddress",
		"name",
		"networkId",
		"online",
		"type"
	],
	"official-devices": [
		"accessPoint",
		"adoptedAt",
		"channel",
		"channelWidthMHz",
		"configurationId",
		"connector",
		"deviceId",
		"enabled",
		"features",
		"firmwareUpdatable",
		"firmwareVersion",
		"frequencyGHz",
		"id",
		"idx",
		"interfaces",
		"ipAddress",
		"macAddress",
		"maxSpeedMbps",
		"model",
		"name",
		"poe",
		"ports",
		"provisionedAt",
		"radios",
		"speedMbps",
		"standard",
		"state",
		"supported",
		"txPowerMode",
		"type",
		"uplink",
		"wlanStandard"
	],
	"official-device-tags": ["deviceIds", "id", "name"],
	"official-pending-devices": [
		"adoptionTargetSiteIds",
		"features",
		"firmwareUpdatable",
		"firmwareVersion",
		"ipAddress",
		"macAddress",
		"model",
		"state",
		"supported"
	],
	"official-dns-policies": ["domain", "enabled", "id", "ipAddress", "ipv4Address", "metadata", "origin", "text", "ttlSeconds", "type"],
	"official-firewall-policies": [
		"action",
		"afterSystemDefined",
		"allowReturnTraffic",
		"beforeSystemDefined",
		"connectionStateFilter",
		"description",
		"destination",
		"enabled",
		"id",
		"index",
		"ipAddresses",
		"ipProtocolScope",
		"ipsecFilter",
		"loggingEnabled",
		"name",
		"networkIds",
		"orderedFirewallPolicyIds",
		"preset",
		"reportFlowEnabled",
		"schedule",
		"source",
		"trafficFilter",
		"type",
		"zoneId"
	],
	"official-firewall-zones": ["id", "name", "networkIds"],
	"official-acl-rules": [
		"action",
		"description",
		"destinationFilter",
		"enabled",
		"enforcingDeviceFilter",
		"id",
		"index",
		"ipAddresses",
		"name",
		"orderedAclRuleIds",
		"sourceFilter",
		"subnets",
		"type"
	],
	"official-traffic-matching-lists": ["id", "name", "subnets", "type"],
	"official-wifi-broadcasts": [
		"2.4",
		"5",
		"basicDataRateKbpsByFrequencyGHz",
		"broadcastingDeviceFilter",
		"channel2gLockedTo6",
		"clientIsolationEnabled",
		"dtimPeriod2gLockedTo3",
		"enabled",
		"hideName",
		"id",
		"multicastToUnicastConversionEnabled",
		"name",
		"nativeNetworkId",
		"network",
		"passphrase",
		"securityConfiguration",
		"type",
		"uapsdEnabled"
	],
	"official-radius-profiles": ["id", "name"],
	"official-hotspot-vouchers": [
		"activatedAt",
		"authorizedGuestCount",
		"authorizedGuestLimit",
		"code",
		"createdAt",
		"dataUsageLimitMBytes",
		"expired",
		"expiresAt",
		"id",
		"name",
		"rxRateLimitKbps",
		"timeLimitMinutes",
		"txRateLimitKbps",
		"vouchers"
	],
	"official-switching-lags": ["deviceId", "id", "members", "metadata", "portIdxs", "type"],
	"official-switch-stacks": ["deviceId", "id", "lags", "macAddress", "name", "order", "role", "units"],
	"official-mc-lag-domains": ["deviceId", "id", "lags", "linkPortIdxs", "metadata", "name", "peers", "role"],
	"official-vpn-servers": ["enabled", "id", "name", "type"],
	"official-vpn-tunnels": ["id", "name", "type"],
	"official-wans": ["id", "name"],
	"official-dpi-applications": ["id", "name"],
	"official-dpi-categories": ["id", "name"],
	"official-countries": ["code", "name"],
	// Detail reads answer one row of the matching list: same shape, same allow-list (filled in below).
	"official-client-detail": [],
	"official-device-detail": [],
	"official-network-detail": [],
	"official-lag-detail": [],
	"official-switch-stack-detail": [],
	"official-mc-lag-detail": [],
	"official-wifi-broadcast-detail": [],
	"official-device-statistics": [
		"cpuUtilizationPct",
		"frequencyGHz",
		"interfaces",
		"lastHeartbeatAt",
		"loadAverage15Min",
		"loadAverage1Min",
		"loadAverage5Min",
		"memoryUtilizationPct",
		"nextHeartbeatAt",
		"radios",
		"rxRateBps",
		"txRateBps",
		"txRetriesPct",
		"uplink",
		"uptimeSec"
	],
	"official-firewall-policy-ordering": ["afterSystemDefined", "beforeSystemDefined", "orderedFirewallPolicyIds"],
	"official-acl-ordering": ["orderedAclRuleIds"]
};

/**
 * Field discovery: keys added so the next recorded run shows the controller's real field names. Every value is scrubbed as
 * usual (addresses, names and ids by the passes below; secrets by key); these only stop the allow-list from dropping them.
 * Sources: networkconf and portconf from go-unifi `unifi/network.generated.go` and `unifi/port_profile.generated.go` (the
 * generated field lists of the Network application, filipowm/go-unifi); device `system-stats`, `sys_stats` and `uplink`
 * sub-keys from unpoller/unifi `usg.go` (`SystemStats`, `SysStats`, `Uplink`) and `usw.go` (the `system-stats` / `sys_stats` /
 * `uplink` tags).
 */
const DISCOVERED_KEYS = {
	"legacy-networkconf": [
		"dhcp_relay_enabled",
		"dhcpd_boot_enabled",
		"dhcpd_conflict_checking",
		"dhcpd_gateway",
		"dhcpd_gateway_enabled",
		"dhcpd_ntp_1",
		"dhcpd_ntp_2",
		"dhcpd_ntp_enabled",
		"dhcpd_time_offset_enabled",
		"dhcpd_wins_enabled",
		"dhcpdv6_allow_slaac",
		"dhcpdv6_dns_1",
		"dhcpdv6_dns_2",
		"dhcpdv6_dns_3",
		"dhcpdv6_dns_4",
		"dhcpdv6_dns_auto",
		"dhcpdv6_enabled",
		"dhcpdv6_leasetime",
		"dhcpdv6_start",
		"dhcpdv6_stop",
		"dhcpguard_enabled",
		"exposed_to_site_vpn",
		"interface_mtu",
		"interface_mtu_enabled",
		"internet_access_enabled",
		"ipv6_client_address_assignment",
		"ipv6_interface_type",
		"ipv6_ra_enabled",
		"ipv6_setting_preference",
		"ipv6_subnet",
		"mdns_enabled",
		"network_isolation_enabled",
		"setting_preference",
		"upnp_lan_enabled"
	],
	"legacy-devices": [
		"bytes-r",
		"drops",
		"enable",
		"full_duplex",
		"latency",
		"loadavg_1",
		"loadavg_15",
		"loadavg_5",
		"max_speed",
		"media",
		"mem_buffer",
		"mem_total",
		"mem_used",
		"nameservers",
		"num_port",
		"port_idx",
		"rx_bytes",
		"rx_dropped",
		"rx_errors",
		"rx_multicast",
		"rx_packets",
		"rx_rate",
		"speed",
		"speedtest_lastrun",
		"speedtest_ping",
		"speedtest_status",
		"sys_stats",
		"system-stats",
		"tx_bytes",
		"tx_dropped",
		"tx_errors",
		"tx_packets",
		"tx_rate",
		"up",
		"xput_down",
		"xput_up"
	],
	"legacy-portconf": [
		"attr_no_delete",
		"attr_no_edit",
		"dot1x_ctrl",
		"dot1x_idle_timeout",
		"egress_rate_limit_kbps",
		"egress_rate_limit_kbps_enabled",
		"excluded_networkconf_ids",
		"fec_mode",
		"forward",
		"full_duplex",
		"lldpmed_enabled",
		"lldpmed_notify_enabled",
		"multicast_router_networkconf_ids",
		"native_networkconf_id",
		"op_mode",
		"port_keepalive_enabled",
		"port_security_enabled",
		"port_security_mac_address",
		"priority_queue1_level",
		"priority_queue2_level",
		"priority_queue3_level",
		"priority_queue4_level",
		"setting_preference",
		"stormctrl_bcast_enabled",
		"stormctrl_bcast_level",
		"stormctrl_bcast_rate",
		"stormctrl_mcast_enabled",
		"stormctrl_mcast_level",
		"stormctrl_mcast_rate",
		"stormctrl_type",
		"stormctrl_ucast_enabled",
		"stormctrl_ucast_level",
		"stormctrl_ucast_rate",
		"tagged_vlan_mgmt",
		"voice_networkconf_id"
	]
};
for (const [endpoint, keys] of Object.entries(DISCOVERED_KEYS)) ALLOWED_KEYS[endpoint] = [...ALLOWED_KEYS[endpoint], ...keys];

/** Endpoints that answer the same shape as another one share its allow-list (a detail read is one row of its list). */
const SHARES = {
	"legacy-static-dns-v1": "legacy-static-dns",
	"legacy-admin-detail": "legacy-admins",
	"legacy-admins-rest": "legacy-admins",
	"legacy-admins-stat": "legacy-admins",
	"official-client-detail": "official-clients",
	"official-device-detail": "official-devices",
	"official-network-detail": "official-networks",
	"official-lag-detail": "official-switching-lags",
	"official-switch-stack-detail": "official-switch-stacks",
	"official-mc-lag-detail": "official-mc-lag-domains",
	"official-wifi-broadcast-detail": "official-wifi-broadcasts"
};
for (const [endpoint, source] of Object.entries(SHARES)) ALLOWED_KEYS[endpoint] = [...ALLOWED_KEYS[endpoint], ...ALLOWED_KEYS[source]];
// stat/device/{mac}: the list row's keys plus the per-port and per-radio tables.
ALLOWED_KEYS["legacy-device-detail"] = [
	...ALLOWED_KEYS["legacy-devices"],
	"max_txpower",
	"min_txpower",
	"poe_enabled",
	"poe_mode",
	"port_idx",
	"port_table",
	"radio_table"
];

// The not-ready v2 reads (lib-unifi#49). A client row (v2 clients/active, clients/history, legacy stat/alluser) shares one list:
// the identifying fields (mac, ip, hostname, names, oui, essid, notes, DNS record) are scrubbed by the passes and name rules
// below, and the fingerprint's numeric ids stay so the shape can be read.
const V2_CLIENT_KEYS = [
	"_id",
	"ap_mac",
	"blocked",
	"bssid",
	"channel",
	"display_name",
	"essid",
	"first_seen",
	"fingerprint",
	"fixed_ip",
	"hostname",
	"id",
	"ip",
	"is_guest",
	"is_wired",
	"last_connection_network_id",
	"last_connection_network_name",
	"last_ip",
	"last_seen",
	"last_uplink_mac",
	"last_uplink_name",
	"local_dns_record",
	"local_dns_record_enabled",
	"mac",
	"name",
	"network",
	"network_id",
	"network_name",
	"note",
	"noted",
	"oui",
	"site_id",
	"status",
	"sw_mac",
	"sw_port",
	"type",
	"uptime",
	"use_fixedip",
	"user_id",
	"usergroup_id",
	"computed_engine",
	"confidence",
	"dev_cat",
	"dev_family",
	"dev_id",
	"dev_vendor",
	"os_name"
];
ALLOWED_KEYS["legacy-v2-clients-active"] = V2_CLIENT_KEYS;
ALLOWED_KEYS["legacy-v2-clients-history"] = V2_CLIENT_KEYS;
ALLOWED_KEYS["legacy-clients-alluser"] = V2_CLIENT_KEYS;
// v2 devices: the stat/device row's keys plus the names the v2 list is known to add.
ALLOWED_KEYS["legacy-v2-devices"] = [
	...ALLOWED_KEYS["legacy-devices"],
	...V2_CLIENT_KEYS,
	"connection_network_id",
	"connection_network_name",
	"displayable_version",
	"state",
	"unifi_device",
	"version"
];
// The singular `device` read (lib-unifi#56) is scrubbed exactly as the plural one.
ALLOWED_KEYS["legacy-v2-device"] = ALLOWED_KEYS["legacy-v2-devices"];

// The version question (lib-unifi#54): the proxied /status document (`meta.up`, `meta.server_version`, `meta.uuid`) and the
// version fields a stat/sites row may carry. Names, descriptions, host names, uuids and anonymous ids are scrubbed by the
// passes and name rules below.
ALLOWED_KEYS["legacy-status"] = ["anonymous_id", "hostname", "name", "server_version", "up", "uuid", "version"];
ALLOWED_KEYS["legacy-sites"] = [...ALLOWED_KEYS["legacy-sites"], "anonymous_id", "hostname", "server_version", "uuid", "version"];

/**
 * Endpoints whose kept keys are also checked for the SHAPE their value should have (lib-unifi#49): a value that is not of that shape
 * is replaced by a stand-in instead of passing through, so a free-form string under an enum, flag, number, id or address key cannot
 * carry an identifier out.
 */
const SHAPE_CHECKED = new Set([
	"legacy-devices",
	"legacy-device-detail",
	"official-devices",
	"official-device-detail",
	"legacy-v2-devices",
	"legacy-v2-device",
	"legacy-v2-clients-active",
	"legacy-v2-clients-history",
	"legacy-clients-alluser",
	"legacy-status",
	"legacy-sites"
]);
/** The captures whose answer may group devices or clients under top-level keys (`network_devices`, `protect_devices`, and so on). */
const GROUPED = new Set(["legacy-v2-devices", "legacy-v2-device", "legacy-v2-clients-active", "legacy-v2-clients-history"]);
/**
 * The only top-level names a grouped answer may keep as a key: the key is written to the file, so it must not be able to carry an
 * identifier. Every other group is renamed `group_1`, `group_2`, ... in answer order and its contents are captured as usual.
 */
const KNOWN_GROUPS = new Set([
	"network_devices",
	"protect_devices",
	"access_devices",
	"talk_devices",
	"connect_devices",
	"devices",
	"clients"
]);
/** The device captures whose kept keys with no rule of their own get the default shape (a number, a flag, one word or an address). */
const DEFAULT_SHAPE = new Set([
	"legacy-devices",
	"legacy-device-detail",
	"official-devices",
	"official-device-detail",
	"legacy-v2-devices",
	"legacy-v2-device"
]);
/** Keys whose value is one catalogue or enum word (WIRED, ONLINE, 802.11ax): one token, no spaces. */
const ENUM_KEYS = new Set(["type", "status", "state", "standard", "txPowerMode", "wlanStandard"]);
/** Keys whose value is a hardware model code (U7PG2, USW-Pro-24-PoE): one token. */
const MODEL_KEYS = new Set(["model"]);
/** Keys whose value is a feature or connector word (accessPoint, RJ45, SFP+). */
const FEATURE_KEYS = new Set(["features", "connector"]);
/** Keys whose value is an opaque configuration id of the console: always replaced. */
const REPLACE_KEYS = new Set(["configurationId"]);
/** Keys whose value is a time: epoch digits or an ISO timestamp. */
const TIME_KEYS = new Set(["last_seen", "adoptedAt", "provisionedAt"]);
/** Keys whose value is a version: digits first, then dots and version characters. */
const VERSION_KEYS = new Set(["version", "displayable_version", "server_version", "firmwareVersion"]);
/** Keys whose value is a number (or a string of digits). */
const COUNT_KEYS = new Set([
	"channel",
	"sw_port",
	"uptime",
	"first_seen",
	"idx",
	"channelWidthMHz",
	"maxSpeedMbps",
	"speedMbps",
	"frequencyGHz"
]);
/** Keys whose value is a flag. */
const FLAG_KEYS = new Set([
	"blocked",
	"is_guest",
	"is_wired",
	"noted",
	"use_fixedip",
	"local_dns_record_enabled",
	"unifi_device",
	"up",
	"adopted",
	"enabled",
	"firmwareUpdatable",
	"bonding_enabled"
]);
/** Keys whose value is an id: a uuid or a 24-hex id (the pattern pass swaps those), anything else is replaced. */
const ID_KEYS = new Set([
	"_id",
	"id",
	"site_id",
	"network_id",
	"user_id",
	"usergroup_id",
	"last_connection_network_id",
	"connection_network_id",
	"deviceId"
]);
/** Keys whose value is an IP address. */
const IP_KEYS = new Set(["ip", "last_ip", "fixed_ip", "ipAddress", "gateway", "dns1", "dns2"]);
/** Keys whose value is a MAC address. */
const MAC_KEYS = new Set(["mac", "ap_mac", "sw_mac", "last_uplink_mac", "bssid", "macAddress", "uplink_mac"]);
/** The fingerprint object's own keys: a string under any of them is a name; the numbers are catalogue ids. */
const FINGERPRINT_KEYS = /^(?:fingerprint|dev_[a-z_]+|computed_[a-z_]+|os_[a-z_]+)$/;
/** Keys whose value, of any type, is an identifier of the console or the install and is always replaced. */
const INSTALL_ID_KEYS = new Set(["uuid", "anonymous_id"]);

/**
 * The replacement for a string whose shape does not fit its key, or undefined when it fits (or the key has no shape).
 * @param {string} key
 * @param {string} value
 * @param {ReturnType<typeof createScrubber>} scrubber
 * @returns {string|undefined}
 */
function shapeReplacement(key, value, scrubber, endpoint) {
	const bad = () => scrubber.name(key, value);
	if (value.trim() === "") return undefined;
	if (REPLACE_KEYS.has(key)) return bad();
	if (MODEL_KEYS.has(key)) return /^[A-Za-z0-9][A-Za-z0-9._+/-]{0,31}$/.test(value) ? undefined : bad();
	if (FEATURE_KEYS.has(key)) return /^[A-Za-z0-9][A-Za-z0-9_.+-]{0,31}$/.test(value) ? undefined : bad();
	if (ENUM_KEYS.has(key)) return /^[A-Za-z0-9][A-Za-z0-9_.+-]{0,23}$/.test(value) ? undefined : bad();
	if (VERSION_KEYS.has(key)) return /^\d[0-9A-Za-z.+_-]{0,40}$/.test(value) ? undefined : bad();
	if (COUNT_KEYS.has(key)) return /^\d{1,15}(?:\.\d+)?$/.test(value) ? undefined : bad();
	if (TIME_KEYS.has(key))
		return /^\d{1,15}$/.test(value) || toUtcIso(value) || /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value) ? undefined : bad();
	if (FLAG_KEYS.has(key)) return /^(?:true|false)$/i.test(value) ? undefined : bad();
	if (ID_KEYS.has(key)) {
		const plain = /^[0-9a-f]{24}$/i.test(value) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
		return plain ? undefined : bad();
	}
	if (IP_KEYS.has(key)) return isBareIp(value) ? undefined : bad();
	if (MAC_KEYS.has(key)) return /^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(value) || /^[0-9a-f]{12}$/i.test(value) ? undefined : bad();
	if (FINGERPRINT_KEYS.test(key)) return bad();
	// A kept device key with no rule of its own: only a number, a flag, one enum-like word, an address or a timestamp passes. Keys the
	// scrubber already treats as names, secrets, hosts or envelope fields are left to those rules.
	if (DEFAULT_SHAPE.has(endpoint) && !BASE_KEYS.includes(key) && !isSecretKey(key) && !isNameLikeKey(key) && !HOST_OR_IP_KEYS.test(key)) {
		const fits =
			/^-?\d+(?:\.\d+)?$/.test(value) ||
			/^(?:true|false)$/i.test(value) ||
			/^[A-Za-z0-9][A-Za-z0-9_.+-]{0,23}$/.test(value) ||
			isBareIp(value) ||
			/^\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2}$/.test(value) ||
			Boolean(toUtcIso(value)) ||
			/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value);
		return fits ? undefined : bad();
	}
	return undefined;
}

/** The allow-list per endpoint, with the envelope keys merged in, as Sets. */
const ALLOWED = new Map(Object.entries(ALLOWED_KEYS).map(([endpoint, keys]) => [endpoint, new Set([...BASE_KEYS, ...keys])]));

/*
 * Version strings (sysinfo `version`, `previous_version`, `console_display_version`, `udm_version`, `build`; official
 * `applicationVersion`) get no special handling: the ordinary scrub below leaves version text alone, and anything identifier-shaped
 * in those fields is scrubbed like anywhere else. A four-part numeric version such as `7.5.187.0` is an IPv4-shaped value and is
 * scrubbed as an IP address, as is a `build` that is bare hex: an accepted trade-off (#33 Q10).
 */

/** Keys whose string values carry names/labels worth scrubbing (substring match). */
const NAME_KEYS = /(name|hostname|user|email|comment|note|ssid|location|desc|domain|key)/i;

/**
 * Keys whose values are tokens or secrets in any spelling, camelCase included
 * (`apiKey`, `voucherCode`, `csrfToken`, `x_shadow`, `x_password`).
 */
const SECRET_KEYS = /(token|cookie|csrf|secret|password|passwd|passphrase|psk|shadow|voucher|api.?key|authorization|session|credential)/i;

/**
 * Keys whose values are secret-ish only as whole words — voucher `code`,
 * `pin`, `serial` — in every value type now (the r3 review: a string voucher
 * code, a numeric password, a numeric psk). The key is camelCase-split before
 * the word test, so `wpsPin`, `pinCode` and `serialNumber` match a real
 * camelCase boundary, while `portIdx`, `count` and `origin` do not
 * (review M-3).
 */
const SECRET_WORD_KEYS = /(?:^|[^a-z])(?:code|pin|serial)(?:[^a-z]|$)/i;

/** Splits a camelCase key into words so the word-key regexes see boundaries. */
const splitCamelCase = (key) => String(key).replace(/([a-z0-9])([A-Z])/g, "$1 $2");

/**
 * Keys whose NUMERIC values were always scrubbed (voucher codes, numeric ids,
 * numeric secrets) — still scrubbed as numbers; their STRING values keep the
 * pattern pass (uuid and 24-hex id stand-ins), which is what an `id` field
 * actually carries.
 */
const NUMERIC_SECRET_KEYS = /(?:^|[^a-z])(?:code|id|secret)(?:[^a-z]|$)/i;

/**
 * A netmask value is structural (255.255.255.0 says how a network is cut, not who owns it), so a `netmask` key keeps a valid
 * contiguous mask as written instead of rewriting it into a documentation address.
 * @param {string} value
 * @returns {boolean}
 */
function isNetmask(value) {
	const octets = value.split(".");
	if (octets.length !== 4 || !octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255)) return false;
	const bits = octets.map((octet) => Number(octet).toString(2).padStart(8, "0")).join("");
	return /^1*0*$/.test(bits);
}

/**
 * Keys whose string value is an address or a host name / free text, never a plain label: a static-dns `value`, the DNS suffix, NTP and
 * boot/TFTP/controller servers, a client's local DNS record and a resolver list.
 */
const HOST_OR_IP_KEYS = /^(?:value|dnssuffix|dhcpd_ntp_\d|dhcpd_.*_server|dhcpd_unifi_controller|local_dns_record|nameservers?)$/;

/** True when the value is entirely one IPv4 or IPv6 address (not a MAC-shaped token). */
function isBareIp(value) {
	return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value) || (isIpv6(value) && !MAC_SHAPED.test(value));
}

/** A numeric value under a name-bearing key (a name that is a number) is scrubbed too; counts such as `num_user` are not names. */
function isNameLikeKey(key) {
	return ((NAME_KEYS.test(key) && !/^num_/.test(key)) || key === "network" || key === "text") && !/^nameservers?$/.test(key);
}

/**
 * An ISO timestamp that carries a UTC offset, rewritten to the same instant in UTC (`Z`), so the console's zone does not show.
 * @param {string} value
 * @returns {string|null} the rewritten timestamp, or null when the value is not an ISO timestamp with an offset
 */
function toUtcIso(value) {
	const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(\.\d+)?)?)([+-])(\d{2}):?(\d{2})$/.exec(value);
	if (!match) return null;
	const time = Date.parse(`${match[1]}${match[3]}${match[4]}:${match[5]}`);
	if (Number.isNaN(time)) return null;
	const iso = new Date(time).toISOString();
	return match[2] ? iso : iso.replace(".000Z", "Z");
}

/** Documentation MAC prefix (00:00:5e:00:53:xx — RFC 7042's documentation range). */
const DOC_MAC_PREFIX = "00:00:5e:00:53:";

/** The RFC 5737 documentation IPv4 blocks, cycled through as sources run out. */
const DOC_IP_BLOCKS = [
	[192, 0, 2],
	[198, 51, 100],
	[203, 0, 113]
];

/** The documentation IPv6 prefix (2001:db8::/32 — RFC 3849). */
const DOC_IPV6_PREFIX = "2001:db8:";

const MAC_PATTERN = /\b([0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi;
/**
 * Bare MACs too — 12 hex digits with no separators (the r3 review's case).
 * The run must not sit inside a longer hex-or-dash run: a uuid's trailing
 * 12-hex segment is preceded by a dash and must reach the uuid pass intact.
 */
const BARE_MAC_PATTERN = /(^|[^0-9a-f-])([0-9a-f]{12})(?![0-9a-f-])/gi;
const IPV4_PATTERN = /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g;
const UUID_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const HEX24_PATTERN = /\b[0-9a-f]{24}\b/gi;
/** A candidate IPv6-ish token (hex groups and colons, "::" included). */
const IPV6_TOKEN = /[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){1,7}/gi;
/** A MAC-shaped token — six 2-hex groups; the MAC pass owns these. */
const MAC_SHAPED = /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i;
/** A domain-ish label run; the RFC 2606 allow-list decides what survives. */
const DOMAIN_PATTERN = /\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}\b/gi;
/** RFC 2606's reserved names — the only domains a fixture may keep. */
const RFC2606 = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*(?:example\.(?:com|net|org)|test|example|invalid|localhost)$/i;

/**
 * True when a candidate token is an IPv6 address or prefix: 8 hex groups, one
 * "::" with up to 7 groups around it, or a 4–7 group prefix with no "::"
 * (the r3 review's case — `2001:db8:abcd:1234` used to survive). MACs (6
 * two-digit groups) and clock times (hh:mm:ss) do not qualify.
 * @param {string} token
 * @returns {boolean}
 */
export function isIpv6(token) {
	if (!token.includes(":")) return false;
	const sides = token.split("::");
	if (sides.length > 2) return false;
	const group = (side) => (side === "" ? [] : side.split(":"));
	if (sides.length === 2) {
		const groups = [...group(sides[0]), ...group(sides[1])];
		return groups.length <= 7 && groups.every((part) => /^[0-9a-f]{1,4}$/i.test(part));
	}
	const groups = group(token);
	return groups.length >= 4 && groups.length <= 8 && groups.every((part) => /^[0-9a-f]{1,4}$/i.test(part));
}

/**
 * True when a key's value is a token or secret in any value type (whole-value
 * replace).
 * @param {string} key
 * @returns {boolean}
 */
function isSecretKey(key) {
	return SECRET_KEYS.test(key) || SECRET_WORD_KEYS.test(splitCamelCase(key));
}

/**
 * Builds one scrubbing run's replacement tables. The tables map each source
 * value to its stand-in so the same value scrubs the same way everywhere.
 * @returns {internal scrub state}
 */
export function createScrubber() {
	const macs = new Map();
	const ips = new Map();
	const ipv6s = new Map();
	const uuids = new Map();
	const hexIds = new Map();
	const domains = new Map();
	const numbers = new Map();
	const names = new Map();
	const nameCounts = new Map();
	let macIndex = 0;
	let ipIndex = 0;
	let ipv6Index = 0;
	let uuidIndex = 0;
	let hexIndex = 0;
	let domainIndex = 0;
	let numberIndex = 0;

	const docMac = () => `${DOC_MAC_PREFIX}${(macIndex++ % 100).toString(16).padStart(2, "0")}`;
	const docIp = () => {
		const [a, b, c] = DOC_IP_BLOCKS[Math.floor(ipIndex / 254) % DOC_IP_BLOCKS.length];
		const host = (ipIndex++ % 254) + 1;
		return `${a}.${b}.${c}.${host}`;
	};
	const docIpv6 = () => `${DOC_IPV6_PREFIX}${(ipv6Index++).toString(16)}::1`;
	const docUuid = () => {
		// Patterned, not random: fixed documentation nibbles with the run's index
		// in the final group — uuid-shaped (the r4 battery asserts the pattern).
		const hex = (uuidIndex++).toString(16).padStart(8, "0");
		return `1a2b3c4d-e5f6-4a7b-8c9d-${hex}0000`;
	};
	const docHex24 = () => `1a2b3c4d5e6f7a8b${(hexIndex++).toString(16).padStart(8, "0")}`.slice(0, 24);
	const docDomain = () => `record-${domainIndex++}.example.com`;
	const docNumber = () => 100000 + numberIndex++;

	return {
		mac(value) {
			if (!macs.has(value)) macs.set(value, docMac());
			return macs.get(value);
		},
		ip(value) {
			if (!ips.has(value)) ips.set(value, docIp());
			return ips.get(value);
		},
		ipv6(value) {
			if (!ipv6s.has(value)) ipv6s.set(value, docIpv6());
			return ipv6s.get(value);
		},
		uuid(value) {
			if (!uuids.has(value)) uuids.set(value, docUuid());
			return uuids.get(value);
		},
		hexId(value) {
			if (!hexIds.has(value)) hexIds.set(value, docHex24());
			return hexIds.get(value);
		},
		domain(value) {
			if (!domains.has(value)) domains.set(value, docDomain());
			return domains.get(value);
		},
		/** A scrubbed stand-in for a numeric secret (voucher code, numeric id). */
		number(value) {
			if (!numbers.has(value)) numbers.set(value, docNumber());
			return numbers.get(value);
		},
		/** A scrubbed stand-in for a token/secret value. */
		secret(key) {
			return `doc-${String(key)
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, "-")}`;
		},
		/**
		 * A scrubbed stand-in for a name-bearing value. The same source value always maps to the same stand-in, whatever
		 * key it sits under (a network's name in networkconf and in a client row's `network` agree); the first distinct
		 * value seen under a key gets `<key>-example`, later ones `<key>-example-<n>`.
		 */
		name(key, value = "") {
			const source = String(value);
			if (!names.has(source)) {
				const base = `${String(key)
					.toLowerCase()
					.replace(/[^a-z0-9]+/g, "-")}-example`;
				const count = (nameCounts.get(base) ?? 0) + 1;
				nameCounts.set(base, count);
				names.set(source, count === 1 ? base : `${base}-${count}`);
			}
			return names.get(source);
		}
	};
}

/**
 * Scrubs one recorded answer: keys not in the endpoint's allow-list are
 * dropped at every depth, numbers included (review M-3). Allowed keys keep
 * their values, pattern-scrubbed (MACs bare and separated, IPv4s, IPv6
 * addresses and prefixes, uuids, 24-hex ids, non-RFC-2606 domains),
 * name-bearing strings replaced, token/secret values replaced in every value
 * type.
 *
 * @param {any} value the recorded answer
 * @param {ReturnType<typeof createScrubber>} [scrubber] a shared run (same source value → same stand-in)
 * @param {string} endpoint the recorder endpoint the answer came from (selects the allow-list)
 * @param {{ droppedTopLevelKeys?: number }|null} [stats] receives the number of top-level keys of an object answer that were dropped
 *   (a count only, never a name or a value)
 * @returns {any} the scrubbed value
 * @throws {Error} when the endpoint is not one the recorder knows — an
 *   unlisted endpoint must fail loudly, not fall back to an open scrub
 */
export function scrub(value, scrubber = createScrubber(), endpoint = "", stats = null) {
	const allowed = ALLOWED.get(endpoint);
	if (!allowed) {
		throw new Error(`scrub() needs a recorder endpoint the allow-list knows, got ${JSON.stringify(endpoint)}`);
	}
	const shaped = SHAPE_CHECKED.has(endpoint);
	const walk = (node, key) => {
		// The console's and the install's own ids, whatever their shape or type (a 32-hex value, free text, a number).
		if (INSTALL_ID_KEYS.has(key) && (typeof node === "string" || typeof node === "number") && String(node).trim() !== "") {
			return scrubber.name(key, String(node));
		}
		// A vendor (oui) string or number identifies the device's make: replaced in any type, the key stays.
		if (shaped && key === "oui" && typeof node === "number") return scrubber.name(key, String(node));
		if (shaped && typeof node === "string") {
			const replaced = shapeReplacement(key, node, scrubber, endpoint);
			if (replaced !== undefined) return replaced;
		}
		if (typeof node === "string") {
			let out = node;
			if (isSecretKey(key)) return scrubber.number(out);
			// Fields that hold an address OR a host name (a static-dns `value` is an IP for A/AAAA/forward rows and a name or free
			// text for CNAME/MX/NS/SRV/TXT): a bare IPv4/IPv6 keeps its shape through the pattern pass below, anything else is a name.
			const hostLike = HOST_OR_IP_KEYS.test(key);
			if (hostLike && out.trim() !== "" && !isBareIp(out)) return scrubber.name(key, out);
			if (key === "attr_hidden_id" && out !== "default" && out.trim() !== "") return scrubber.name(key, out);
			if (key === "msg") return /^api\.err\.[A-Za-z.]+$/.test(out) ? out : scrubber.name(key, out);
			const utc = toUtcIso(out);
			if (utc) return utc;
			if (!hostLike && NAME_KEYS.test(key) && out.trim() !== "") return scrubber.name(key, out);
			if (/(?:^|_)netmask$/.test(key) && isNetmask(out)) return out;
			// A bare `network` string (stat/sta rows) is the network's NAME and a TXT record's `text` is free text.
			// `networkId`-style keys are ids and keep the pattern pass.
			if ((key === "network" || key === "text" || key === "oui") && out.trim() !== "") return scrubber.name(key, out);
			// The console's IANA zone says where it is; a fixed stand-in keeps the field's presence.
			if (key === "timezone") return "Etc/UTC";
			out = out.replace(UUID_PATTERN, (uuid) => scrubber.uuid(uuid));
			out = out.replace(HEX24_PATTERN, (hex) => scrubber.hexId(hex));
			out = out.replace(MAC_PATTERN, (mac) => scrubber.mac(mac));
			out = out.replace(BARE_MAC_PATTERN, (_match, before, mac) => `${before}${scrubber.mac(mac)}`);
			// The isIpv6 gate keeps clock times out; a MAC-shaped token is left
			// alone — the separated-MAC pass already rewrote the real ones and the
			// documentation MACs it produced are MAC-shaped themselves and must
			// survive this pass unchanged.
			out = out.replace(IPV6_TOKEN, (token) => (!isIpv6(token) || MAC_SHAPED.test(token) ? token : scrubber.ipv6(token)));
			out = out.replace(UUID_PATTERN, (uuid) => scrubber.uuid(uuid));
			out = out.replace(HEX24_PATTERN, (hex) => scrubber.hexId(hex));
			out = out.replace(IPV4_PATTERN, (ip) => scrubber.ip(ip));
			out = out.replace(DOMAIN_PATTERN, (domain) => (RFC2606.test(domain) ? domain : scrubber.domain(domain)));
			return out;
		}
		if (
			typeof node === "number" &&
			Number.isFinite(node) &&
			(isSecretKey(key) || NUMERIC_SECRET_KEYS.test(key) || isNameLikeKey(key) || HOST_OR_IP_KEYS.test(key))
		) {
			return scrubber.number(node);
		}
		if (Array.isArray(node)) return node.map((entry) => walk(entry, key));
		if (node !== null && typeof node === "object") {
			const out = {};
			for (const [childKey, childValue] of Object.entries(node)) {
				// The allow-list decides, unconditionally (review M-3): a key the
				// endpoint's shape does not carry is dropped — MACs, hostnames,
				// `__proto__` used as a key, and finite NUMBERS included. (The r4
				// form kept a number under a non-secret-word key — `wpsPin`,
				// `serialNumber`, `ip_int` all survived it.) A number under an
				// ALLOWED key is still scrubbed when the key reads as a secret
				// (a voucher `code`); controller telemetry like `count` and
				// `portIdx` lives in the allow-lists.
				if (!allowed.has(childKey)) continue;
				out[childKey] = walk(childValue, childKey);
			}
			return out;
		}
		return node;
	};
	// The top level of an object answer is walked here so the dropped keys can be counted. A key the allow-list does not carry still
	// passes as a group (the devices and the v2 clients captures) when its value is an array of objects; the key is written
	// only when it is a known group name, any other becomes group_N: the objects inside go through the same allow-list and shape checks, so nothing unknown gets through.
	if (value !== null && typeof value === "object" && !Array.isArray(value)) {
		const out = {};
		let dropped = 0;
		let renamed = 0;
		for (const [topKey, topValue] of Object.entries(value)) {
			const group =
				GROUPED.has(endpoint) &&
				Array.isArray(topValue) &&
				topValue.every((entry) => entry !== null && typeof entry === "object" && !Array.isArray(entry));
			if (allowed.has(topKey)) out[topKey] = walk(topValue, topKey);
			else if (group) {
				const name = KNOWN_GROUPS.has(topKey) ? topKey : `group_${++renamed}`;
				out[name] = walk(topValue, name);
			} else dropped++;
		}
		if (stats) stats.droppedTopLevelKeys = dropped;
		return out;
	}
	if (stats) stats.droppedTopLevelKeys = 0;
	return walk(value, "");
}

// Approved by the user, relayed 2026-12-13 (SIGNOFF-70): the capture tool unions these into its known words.
export const SCRUB_KEYS = Object.freeze([...new Set([...BASE_KEYS, ...Object.values(ALLOWED_KEYS).flat()])]);
