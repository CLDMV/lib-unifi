/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/rows/table.mjs
 *	@Date: 2026-12-09T23:34:40-08:00 (1796888080)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T14:56:16-08:00 (1797116176)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The row table: every route lib-unifi can send, legacy and official, one row per operation, lane, surface and range.
 *
 * Rows are pure data: frozen, no functions. Builders and normalisers live elsewhere and are looked up by row id. Order within an
 * operation is the walk order, newest first. The old endpoint table (`ENDPOINT_VERSIONS`, the `unifi_os_v2` / `unifi_os_v1` / `legacy`
 * buckets and `endpoints`) is derived from the rows' `compat` field in `compat.mjs`.
 *
 * A range is a recorded fact about where a route is known to be served, never a guess made from a refusal. A refusal is kept as an
 * `evidence` entry on the row; a range changes only on a documented source or on a successful answer outside it.
 *
 * Confidence: rec = a recording, or an answer seen on a real console and cited on the row; doc = a release note or a community client documents it; cli = unifi-cli's own check; guess = unverified.
 *
 * @typedef {{ min: string|null, max: string|null }} Range inclusive min, exclusive max, dotted numeric; {min:null,max:null} = any version
 * @typedef {{ outcome: "answered"|"empty"|"refused"|"denied", status: number, surface: string, network: string, role?: string, ref: string }} Evidence
 * @typedef {object} Row
 * @property {string} id `<op>@<lane>:<slug>`
 * @property {string} op the route-table leaf name the row serves
 * @property {"legacy"|"official"} lane
 * @property {string} family rows that address the same collection share a family
 * @property {boolean} derived true = the row sends no request of its own (computed from another operation's rows) and has no path
 * @property {"read"|"read-command"|"create"|"update"|"delete"|"action"} kind
 * @property {"GET"|"POST"|"PUT"|"PATCH"|"DELETE"} method
 * @property {string|null} path template; null only while the row is not ready, or for a derived row
 * @property {"session"|"official-site"|"official-root"|"origin-root"} prefix
 * @property {"unifi-os"|"standalone"|"any"} surface
 * @property {Range|null} network null = unknown, never range-matched
 * @property {Range|null} os null = does not matter
 * @property {string[]} forms payload variant names in try order
 * @property {boolean} batch the builder may return more than one body
 * @property {"conclusive"|"inconclusive"} empty what an empty 2xx list means
 * @property {string} [listAt] present only on a row that says where its list is in the answer: `"$"` for the body itself (a bare array), else
 *   the key of an object body that holds it (`network_devices`). A body with no array there is no list read (the classifier counts it as
 *   empty and the walk moves on), while an empty array is an empty list
 * @property {boolean} [fallback] present (true) only on a row that is a fallback behind another row of the operation: the walk asks it only after the
 *   rows before it refused, and never remembers it as the row to start with, so the next call asks the main row first again
 * @property {boolean} ready false = held back, not sent yet
 * @property {string|null} blockedBy the issue that makes it ready
 * @property {"rec"|"doc"|"cli"|"guess"} confidence strongest source for the range
 * @property {string[]} sources citations
 * @property {boolean} verified true when a recording, or an answer seen on a real console and cited on the row, shows the row answering
 * @property {Evidence[]} evidence
 * @property {{ type: string, bucket: string, key: string }[]} compat where the row sat in the old endpoint table
 */

const ANY = { min: null, max: null };
const REC = "lib-unifi#1 recording";
/** The console the answers of lib-unifi#59 were seen on: a UniFi OS 6.0 console, every request without a login. */
const SEEN = "lib-unifi#59 (a UniFi OS 6.0 console, seen without a login)";

/** A recorded outcome on the #1 console (UniFi OS): the current recording is from Network 11.1.61 (a View Only account), the first ones were only checked as "10 or later", exact version unknown. */
const RECORDED_NETWORK = "11.1.61";
const OLDER_NETWORK = "unknown (10 or later)";
const ev = (outcome, status, role, network = RECORDED_NETWORK) => ({
	outcome,
	status,
	surface: "unifi-os",
	network,
	...(role ? { role } : {}),
	ref: REC
});
/** An outcome seen without a login on the UniFi OS 6.0 console of lib-unifi#59; the answers do not show a Network version. */
const seen = (outcome, status) => ({ outcome, status, surface: "unifi-os", network: "unknown", ref: SEEN });
const answered = (role, network) => ev("answered", 200, role, network);
const empty = (role, network) => ev("empty", 200, role, network);
const refused = (status, role, network) => ev("refused", status, role, network);
const denied = (status, role, network) => ev("denied", status, role, network);

const KIND_BY_METHOD = { GET: "read", POST: "create", PUT: "update", PATCH: "update", DELETE: "delete" };

const compatOf = (type, bucket, key) => ({ type, bucket, key });
const LEGACY = (bucket, key) => compatOf("network", bucket, key);

/**
 * Builds one legacy row from the fields that differ; the rest take the legacy defaults.
 * @param {Partial<Row> & { id: string, op: string, family: string, method: Row["method"], path: string|null, sources: string[], confidence: Row["confidence"] }} f
 * @returns {Row}
 */
function legacy(f) {
	return {
		lane: "legacy",
		kind: KIND_BY_METHOD[f.method],
		prefix: "session",
		surface: "any",
		network: ANY,
		os: null,
		forms: [],
		batch: false,
		empty: "conclusive",
		ready: true,
		blockedBy: null,
		derived: false,
		evidence: [],
		compat: [],
		...f
	};
}

/** The slug of an official path: slashes become dashes and slots lose their braces ("networks/{id}" -> "networks-id"). */
const slugOf = (relative) => relative.replaceAll("{", "").replaceAll("}", "").replaceAll("/", "-");

const OFFICIAL_SOURCE = "Integration API reference (specs 9.0.99-11.1.61)";

/** Recorded evidence on the official lane, by op (OS 11.1.61, View Only). */
const OFFICIAL_EVIDENCE = {
	"networks.list": [answered("view-only")],
	"networks.get": [answered("view-only")],
	"clients.list": [answered("view-only")],
	"clients.get": [answered("view-only")],
	"devices.list": [answered("view-only")],
	"devices.get": [answered("view-only")],
	"dns.records.list": [empty("view-only")],
	"sites.list": [answered("view-only")],
	info: [answered("view-only")],
	"devices.tags.list": [answered("view-only")],
	"devices.statistics.latest": [answered("view-only")],
	"dpi.applications.list": [answered("view-only")],
	"dpi.categories.list": [answered("view-only")],
	"firewall.zones.list": [answered("view-only")],
	"firewall.acl.ordering.get": [answered("view-only")],
	"radius.profiles.list": [answered("view-only")],
	"vpn.servers.list": [answered("view-only")],
	"wan.list": [answered("view-only")],
	"wlans.list": [answered("view-only")],
	"wlans.get": [answered("view-only")],
	"firewall.acl.list": [empty("view-only")],
	"hotspot.vouchers.list": [empty("view-only")],
	"devices.pending.list": [empty("view-only")],
	"switching.lags.list": [empty("view-only")],
	"switching.stacks.list": [empty("view-only")],
	"switching.mclag.list": [empty("view-only")],
	"firewall.matching.list": [empty("view-only")],
	"vpn.tunnels.list": [empty("view-only")],
	// Refused with the query on the 11.1.61 View Only recording too, so the 400 below is only known from the first recordings.
	"firewall.policies.ordering.get": [refused(400, "view-only", OLDER_NETWORK)]
};

/**
 * The official routes, mechanically from the old OFFICIAL_PLANS: [op, method, relative path, topLevel].
 * A trailing "/actions" POST is an action, a collection POST a create.
 * @type {[string, Row["method"], string, boolean][]}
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
 * @param {[string, Row["method"], string, boolean][]} routes
 * @returns {Row[]}
 */
function officialRows(routes) {
	return routes.map(([op, method, relative, topLevel]) => {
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

const OFFICIAL = officialRows(OFFICIAL_ROUTES);
const officialOf = (op) => OFFICIAL.filter((r) => r.op === op);

const UNIFIED = "unifi-cli lib/api/map/map.mjs";
const PROBE_SCRIPT = "unifi-cli scripts/testCameras.mjs";
const AOW = "Art-of-WiFi UniFi-API-client";

/** Legacy and closure-owned rows, in walk order within each op. Official rows are spliced in by `assemble` ahead of their op's legacy rows. */
const LEGACY_ROWS = [
	// networks
	legacy({
		id: "networks.list@legacy:rest-networkconf",
		op: "networks.list",
		family: "networkconf",
		method: "GET",
		path: "api/s/{site}/rest/networkconf",
		confidence: "cli",
		sources: [`${UNIFIED}:80`],
		verified: true,
		evidence: [answered()],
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
		confidence: "cli",
		sources: [`${UNIFIED}:75`],
		verified: true,
		evidence: [answered()],
		compat: [LEGACY("legacy", "client_list")]
	}),
	// A fallback behind stat/sta, written after it for the same reason as the v2 device row. It can list fewer clients than stat/sta (the
	// active clients the console's own page shows), and its rows have `id` and `user_id` where stat/sta has `_id`.
	legacy({
		id: "clients.list@legacy:v2-clients-active",
		op: "clients.list",
		family: "clients:v2",
		method: "GET",
		path: "v2/api/site/{site}/clients/active",
		surface: "unifi-os",
		network: null,
		listAt: "$",
		fallback: true,
		confidence: "cli",
		sources: [`${PROBE_SCRIPT}:216-223 (probe script)`, `${REC} (the recorded shape)`],
		verified: true,
		evidence: [answered()]
	}),
	legacy({
		id: "clients.records@legacy:v2-clients-history",
		op: "clients.records",
		family: "clients:v2",
		method: "GET",
		path: "v2/api/site/{site}/clients/history",
		surface: "unifi-os",
		network: null,
		confidence: "cli",
		sources: [`${PROBE_SCRIPT} (probe script)`],
		verified: false,
		ready: false,
		blockedBy: "needs a capture and a normaliser"
	}),
	legacy({
		id: "clients.records@legacy:rest-user",
		op: "clients.records",
		family: "clients:user",
		method: "GET",
		path: "api/s/{site}/rest/user",
		confidence: "cli",
		sources: [`${PROBE_SCRIPT} (probe script)`, "lib-unifi row"],
		verified: true,
		evidence: [answered()],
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
		sources: [`${PROBE_SCRIPT} (probe script)`],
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
		sources: [`${UNIFIED}:76`],
		verified: false,
		compat: [LEGACY("legacy", "client_detail")]
	}),
	legacy({
		id: "clients.fixed.ip.set@legacy:v2-client-patch",
		op: "clients.fixed.ip.set",
		family: "clients:v2",
		method: "PATCH",
		path: "v2/api/site/{site}/client/{id}",
		surface: "unifi-os",
		network: null,
		confidence: "cli",
		sources: [`${UNIFIED}:47 (commented out)`],
		verified: false,
		ready: false,
		blockedBy: "id semantics and body unknown (lib-unifi#33 Q3)"
	}),
	legacy({
		id: "clients.fixed.ip.set@legacy:rest-user-id",
		op: "clients.fixed.ip.set",
		family: "clients:user",
		method: "PUT",
		path: "api/s/{site}/rest/user/{id}",
		forms: ["with-network-id", "without-network-id"],
		confidence: "cli",
		sources: ["unifi-cli tasks/auto-ip.mjs:470-477", "go-unifi", `${AOW} (network_id)`],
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
		confidence: "cli",
		sources: [`${UNIFIED}:70`],
		verified: true,
		evidence: [answered()],
		compat: [LEGACY("legacy", "device_list")]
	}),
	// The v2 rows are fallbacks, written after stat/device on purpose: the walk takes the rows after its first one in table order, so this keeps
	// stat/device ahead of them whichever lane or row went first. Their rows lack most of what stat/device has (port_table, config_network),
	// and their unknown range means no version ever puts them first.
	legacy({
		id: "devices.list@legacy:v2-device",
		op: "devices.list",
		family: "devices:v2",
		method: "GET",
		path: "v2/api/site/{site}/device",
		surface: "unifi-os",
		network: null,
		listAt: "network_devices",
		fallback: true,
		confidence: "cli",
		sources: [`${UNIFIED}:43`, `${REC} (the recorded shape)`],
		verified: true,
		evidence: [answered()],
		compat: [compatOf("network", "unifi_os_v2", "device_list_mini")]
	}),
	legacy({
		id: "devices.list@legacy:v2-devices",
		op: "devices.list",
		family: "devices:v2",
		method: "GET",
		path: "v2/api/site/{site}/devices",
		surface: "unifi-os",
		network: null,
		confidence: "cli",
		sources: [`${PROBE_SCRIPT}:224 (probe script)`],
		verified: false,
		evidence: [refused(404)],
		ready: false,
		blockedBy: "answered 404 in the recording; the singular v2-device row serves this read"
	}),
	legacy({
		id: "devices.get@legacy:stat-device-mac",
		op: "devices.get",
		family: "devices:stat",
		method: "GET",
		path: "api/s/{site}/stat/device/{id}",
		confidence: "cli",
		sources: [UNIFIED],
		verified: true,
		evidence: [answered()],
		compat: [LEGACY("legacy", "device_detail")]
	}),
	legacy({
		id: "devices.statistics.list@legacy:stat-device",
		op: "devices.statistics.list",
		family: "devices:stat",
		method: "GET",
		path: "api/s/{site}/stat/device",
		confidence: "cli",
		sources: [`${UNIFIED}:72`],
		verified: true,
		evidence: [answered()],
		compat: [LEGACY("legacy", "device_stat")]
	}),
	legacy({
		id: "devices.config.update@legacy:rest-device-id",
		op: "devices.config.update",
		family: "devices:rest",
		method: "PUT",
		path: "api/s/{site}/rest/device/{id}",
		confidence: "doc",
		sources: [`${AOW} set_device_settings_base`, "go-unifi updateDevice"],
		verified: false,
		compat: [LEGACY("legacy", "device_update")]
	}),
	// dns
	legacy({
		id: "dns.records.list@legacy:v2-static-dns",
		op: "dns.records.list",
		family: "static-dns:v2",
		method: "GET",
		path: "v2/api/site/{site}/static-dns",
		surface: "unifi-os",
		network: { min: "8.2", max: null },
		confidence: "doc",
		sources: ["DNS records shipped in Network 8.2.93 (community reposts of the release notes; medium confidence)", "go-unifi"],
		verified: true,
		evidence: [empty("view-only"), empty("admin", OLDER_NETWORK)],
		compat: [compatOf("network", "unifi_os_v2", "static_dns_list")]
	}),
	legacy({
		id: "dns.records.list@legacy:rest-static-dns",
		op: "dns.records.list",
		family: "static-dns:rest",
		method: "GET",
		path: "api/s/{site}/rest/static-dns",
		confidence: "guess",
		sources: ["lib-unifi table only (no public source, lib-unifi#10)"],
		verified: false,
		evidence: [refused(400, "view-only"), refused(400, "admin", OLDER_NETWORK)],
		compat: [LEGACY("unifi_os_v1", "static_dns_list"), LEGACY("legacy", "static_dns_list")]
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
		sources: [`${UNIFIED}:68`],
		verified: true,
		evidence: [answered()],
		compat: [LEGACY("legacy", "sites_list")]
	}),
	legacy({
		id: "switching.ports.list@legacy:rest-portconf",
		op: "switching.ports.list",
		family: "portconf",
		method: "GET",
		path: "api/s/{site}/rest/portconf",
		confidence: "cli",
		sources: [`${UNIFIED}:79`],
		verified: true,
		evidence: [answered()],
		compat: [LEGACY("legacy", "port_config")]
	}),
	// radius users
	legacy({
		id: "radius.users.list@legacy:v2-radius-users",
		op: "radius.users.list",
		family: "radius:v2",
		method: "GET",
		path: "v2/api/site/{site}/radius/users",
		surface: "unifi-os",
		network: { min: "7.4", max: null },
		confidence: "cli",
		sources: [`${UNIFIED}:31 (the 7.4 split; no release note pins it)`],
		verified: true,
		evidence: [answered()],
		compat: [compatOf("network", "unifi_os_v2", "radius_list")]
	}),
	legacy({
		id: "radius.users.list@legacy:rest-radiususer",
		op: "radius.users.list",
		family: "radius:radiususer",
		method: "GET",
		path: "api/s/{site}/rest/radiususer",
		surface: "unifi-os",
		network: { min: null, max: "7.4" },
		confidence: "cli",
		sources: [`${UNIFIED}:53 (no public source documents rest/radiususer)`],
		verified: false,
		compat: [LEGACY("unifi_os_v1", "radius_list")]
	}),
	legacy({
		id: "radius.users.list@legacy:rest-account",
		op: "radius.users.list",
		family: "radius:account",
		method: "GET",
		path: "api/s/{site}/rest/account",
		surface: "standalone",
		confidence: "doc",
		sources: [`${UNIFIED}:63`, AOW],
		verified: false,
		compat: [LEGACY("legacy", "radius_list")]
	}),
	legacy({
		id: "radius.users.create@legacy:v2-batch-add",
		op: "radius.users.create",
		family: "radius:v2",
		method: "POST",
		path: "v2/api/site/{site}/radius/users/batch_add",
		surface: "unifi-os",
		network: { min: "7.4", max: null },
		confidence: "cli",
		sources: [UNIFIED],
		verified: false,
		compat: [compatOf("network", "unifi_os_v2", "radius_add")]
	}),
	legacy({
		id: "radius.users.create@legacy:rest-radiususer",
		op: "radius.users.create",
		family: "radius:radiususer",
		method: "POST",
		path: "api/s/{site}/rest/radiususer",
		surface: "unifi-os",
		network: { min: null, max: "7.4" },
		confidence: "cli",
		sources: [`${UNIFIED} (array body unverified)`],
		verified: false,
		compat: [LEGACY("unifi_os_v1", "radius_add")]
	}),
	legacy({
		id: "radius.users.create@legacy:rest-account",
		op: "radius.users.create",
		family: "radius:account",
		method: "POST",
		path: "api/s/{site}/rest/account",
		surface: "standalone",
		batch: true,
		confidence: "doc",
		sources: [`${AOW} create_radius_account (one object per request; unifi-cli sent an array)`],
		verified: false,
		compat: [LEGACY("legacy", "radius_add")]
	}),
	legacy({
		id: "radius.users.update@legacy:v2-batch-update",
		op: "radius.users.update",
		family: "radius:v2",
		method: "PUT",
		path: "v2/api/site/{site}/radius/users/batch_update",
		surface: "unifi-os",
		network: { min: "7.4", max: null },
		confidence: "cli",
		sources: [UNIFIED],
		verified: false,
		compat: [compatOf("network", "unifi_os_v2", "radius_update")]
	}),
	legacy({
		id: "radius.users.update@legacy:rest-radiususer-id",
		op: "radius.users.update",
		family: "radius:radiususer",
		method: "PUT",
		path: "api/s/{site}/rest/radiususer/{id}",
		surface: "unifi-os",
		network: { min: null, max: "7.4" },
		confidence: "cli",
		sources: [UNIFIED],
		verified: false,
		compat: [LEGACY("unifi_os_v1", "radius_update")]
	}),
	legacy({
		id: "radius.users.update@legacy:rest-account-id",
		op: "radius.users.update",
		family: "radius:account",
		method: "PUT",
		path: "api/s/{site}/rest/account/{id}",
		surface: "standalone",
		confidence: "doc",
		sources: [UNIFIED, AOW],
		verified: false,
		compat: [LEGACY("legacy", "radius_update")]
	}),
	legacy({
		id: "radius.users.delete@legacy:v2-radius-users-id",
		op: "radius.users.delete",
		family: "radius:v2",
		method: "DELETE",
		path: "v2/api/site/{site}/radius/users/{id}",
		surface: "unifi-os",
		network: { min: "7.4", max: null },
		confidence: "cli",
		sources: [UNIFIED],
		verified: false,
		compat: [compatOf("network", "unifi_os_v2", "radius_delete")]
	}),
	legacy({
		id: "radius.users.delete@legacy:rest-radiususer-id",
		op: "radius.users.delete",
		family: "radius:radiususer",
		method: "DELETE",
		path: "api/s/{site}/rest/radiususer/{id}",
		surface: "unifi-os",
		network: { min: null, max: "7.4" },
		confidence: "cli",
		sources: [UNIFIED],
		verified: false,
		compat: [LEGACY("unifi_os_v1", "radius_delete")]
	}),
	legacy({
		id: "radius.users.delete@legacy:rest-account-id",
		op: "radius.users.delete",
		family: "radius:account",
		method: "DELETE",
		path: "api/s/{site}/rest/account/{id}",
		surface: "standalone",
		confidence: "cli",
		sources: [UNIFIED],
		verified: false,
		compat: [LEGACY("legacy", "radius_delete")]
	}),
	// admins (empty answers are inconclusive: a recorded admin got an empty list from stat/admin, on 10 or later)
	legacy({
		id: "admins.list@legacy:v2-user",
		op: "admins.list",
		family: "admins:v2",
		method: "GET",
		path: "v2/api/site/{site}/user",
		surface: "unifi-os",
		network: { min: "7.4", max: null },
		empty: "inconclusive",
		confidence: "guess",
		sources: [`${UNIFIED}:39 (no task calls it; the 7.4 floor is unifi-cli's undocumented split)`],
		verified: false,
		evidence: [refused(404, "view-only"), refused(404, "admin", OLDER_NETWORK)],
		compat: [compatOf("network", "unifi_os_v2", "admin_list")]
	}),
	legacy({
		id: "admins.list@legacy:stat-admin",
		op: "admins.list",
		family: "admins:stat",
		method: "GET",
		path: "api/stat/admin",
		empty: "inconclusive",
		confidence: "doc",
		sources: [`${AOW} list_all_admins (lib-unifi#11)`],
		verified: true,
		evidence: [empty("admin", OLDER_NETWORK), denied(403, "view-only")]
	}),
	legacy({
		id: "admins.list@legacy:cmd-sitemgr",
		op: "admins.list",
		family: "admins:sitemgr",
		kind: "read-command",
		method: "POST",
		path: "api/s/{site}/cmd/sitemgr",
		empty: "inconclusive",
		confidence: "doc",
		sources: [`${AOW} list_admins (lib-unifi#11)`],
		verified: false
	}),
	legacy({
		id: "admins.list@legacy:rest-admin",
		op: "admins.list",
		family: "admins:rest",
		method: "GET",
		path: "api/s/{site}/rest/admin",
		surface: "standalone",
		empty: "inconclusive",
		confidence: "guess",
		sources: [`${UNIFIED}:69`],
		verified: false,
		evidence: [refused(404, "view-only"), refused(404, "admin", OLDER_NETWORK)],
		compat: [LEGACY("legacy", "admin_list")]
	}),
	legacy({
		id: "admins.list@legacy:console-users",
		op: "admins.list",
		family: "admins:console",
		method: "GET",
		path: null,
		surface: "unifi-os",
		network: null,
		empty: "inconclusive",
		confidence: "guess",
		sources: ["none found yet (lib-unifi#32): a UniFi OS console-level admin read outside /proxy/network"],
		verified: false,
		ready: false,
		blockedBy: "lib-unifi#32"
	}),
	legacy({
		id: "admins.get@legacy:v2-user-id",
		op: "admins.get",
		family: "admins:v2",
		method: "GET",
		path: "v2/api/site/{site}/user/{id}",
		surface: "unifi-os",
		network: { min: "7.4", max: null },
		confidence: "guess",
		sources: [`${UNIFIED}:40 (the list sibling was refused on 10 or later)`],
		verified: false,
		compat: [compatOf("network", "unifi_os_v2", "admin_detail")]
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
	})
];

/** Session, detection and out-of-scope rows: kept for provenance and the capabilities report; the generic walk never sends them. */
const CLOSURE_ROWS = [
	legacy({
		id: "session.login@legacy:unifi-os",
		op: "session.login",
		family: "session",
		kind: "action",
		method: "POST",
		path: "/api/auth/login",
		prefix: "origin-root",
		surface: "unifi-os",
		confidence: "rec",
		sources: [REC, "community clients"],
		verified: true,
		evidence: [answered()]
	}),
	legacy({
		id: "session.login@legacy:standalone",
		op: "session.login",
		family: "session",
		kind: "action",
		method: "POST",
		path: "/api/login",
		prefix: "origin-root",
		surface: "standalone",
		confidence: "doc",
		sources: ["unifi-cli lib/api/login.mjs:150-200", AOW],
		verified: false
	}),
	legacy({
		id: "session.login@legacy:body-token",
		op: "session.login",
		family: "session",
		kind: "action",
		method: "POST",
		path: "/api/auth/login",
		prefix: "origin-root",
		surface: "unifi-os",
		network: null,
		confidence: "cli",
		sources: [`${PROBE_SCRIPT}:181-182 (access_token in the login body as the TOKEN cookie)`],
		verified: false,
		ready: false,
		blockedBy: "lib-unifi#39"
	}),
	// `identifyController` runs before `createUnifi`, with no credential: the root and status routes below are for the record only,
	// nothing walks them. (The probe's own `/status` read, with the session, sends the `detect.status@legacy:status` row on a standalone
	// controller and the `detect.status@legacy:proxy-status` row below on a UniFi OS console.)
	legacy({
		id: "detect.root@legacy:origin-root",
		op: "detect.root",
		family: "detect",
		method: "GET",
		path: "/",
		prefix: "origin-root",
		confidence: "doc",
		sources: [
			"Kane610/aiounifi connectivity.py (check_unifi_os)",
			"unpoller/unifi unifi.go (checkNewStyleAPI)",
			`${AOW} Client.php (login)`
		],
		verified: false
	}),
	legacy({
		id: "detect.status@legacy:status",
		op: "detect.status",
		family: "detect",
		method: "GET",
		path: "/status",
		prefix: "origin-root",
		surface: "standalone",
		confidence: "doc",
		sources: ["unpoller/unifi types.go (APIStatusPath, ServerStatus)", `${AOW} Client.php (stat_status)`],
		verified: false
	}),
	// The probe's last Network version source, sent through the legacy closure once a session exists (`detect.status` is a reserved route:
	// the session's prefix picks this row's path or the one above).
	legacy({
		id: "detect.status@legacy:proxy-status",
		op: "detect.status",
		family: "detect",
		method: "GET",
		path: "/proxy/network/status",
		prefix: "origin-root",
		surface: "unifi-os",
		confidence: "doc",
		sources: ["unpoller/unifi types.go (APIStatusPath, ServerStatus)", `${AOW} Client.php (stat_status)`],
		verified: false
	}),
	legacy({
		id: "detect.sysinfo@legacy:stat-sysinfo",
		op: "detect.sysinfo",
		family: "detect",
		method: "GET",
		path: "api/s/{site}/stat/sysinfo",
		confidence: "cli",
		sources: ["unifi-cli", REC],
		verified: true,
		evidence: [answered()],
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
		evidence: [answered()]
	}),
	// What these two paths answer without a login (lib-unifi#59), in the table's own vocabulary: `denied` 401 with the JSON error object is
	// what an application the console answers `found` gives — the route is served and wants a login; `refused` 200 start page is what an
	// application the console answers `not-found` gives — the same as a made-up name, the route is not served for it. The old `Cannot GET /api`
	// 404 unifi-cli's check matches is its own signal, unchanged. Neither answer is a usable answer, so neither row is verified.
	legacy({
		id: "detect.host@legacy:proxy-network",
		op: "detect.host",
		family: "detect",
		method: "GET",
		path: "/proxy/network/api",
		prefix: "origin-root",
		surface: "unifi-os",
		confidence: "rec",
		sources: ["unifi-cli", SEEN],
		verified: false,
		evidence: [seen("denied", 401), seen("refused", 200)]
	}),
	legacy({
		id: "detect.host@legacy:proxy-protect",
		op: "detect.host",
		family: "detect",
		method: "GET",
		path: "/proxy/protect/api",
		prefix: "origin-root",
		surface: "unifi-os",
		confidence: "rec",
		sources: ["unifi-cli", SEEN],
		verified: false,
		evidence: [seen("denied", 401), seen("refused", 200)]
	}),
	// The console's system-info answer and the control (`identifyController`'s last request and the shared rules' control, lib-unifi#59 and
	// #61): read with no credential and no session, like `detect.root` above — for the record, nothing walks them.
	legacy({
		id: "detect.system@legacy:api-system",
		op: "detect.system",
		family: "detect",
		method: "GET",
		path: "/api/system",
		prefix: "origin-root",
		surface: "unifi-os",
		confidence: "rec",
		sources: [SEEN],
		verified: true,
		evidence: [seen("answered", 200)]
	}),
	// The start page is the answer the control wants, so it is `answered` here — while on the `detect.host` app rows the same page is the
	// not-found answer, recorded `refused` there.
	legacy({
		id: "detect.control@legacy:proxy-no-such-app",
		op: "detect.control",
		family: "detect",
		method: "GET",
		path: "/proxy/no-such-app/api",
		prefix: "origin-root",
		surface: "unifi-os",
		confidence: "rec",
		sources: [SEEN],
		verified: true,
		evidence: [seen("answered", 200)]
	}),
	legacy({
		id: "detect.info@legacy:proxy-api-info",
		op: "detect.info",
		family: "detect",
		method: "GET",
		path: "/proxy/network/api/info",
		prefix: "origin-root",
		surface: "unifi-os",
		network: null,
		confidence: "cli",
		sources: ["unifi-cli lib/api/controller.mjs:198-245 (dead code)"],
		verified: false,
		ready: false,
		blockedBy: "needs a standalone capture first"
	}),
	legacy({
		id: "detect.info@legacy:api-info",
		op: "detect.info",
		family: "detect",
		method: "GET",
		path: "/api/info",
		prefix: "origin-root",
		surface: "standalone",
		network: null,
		confidence: "cli",
		sources: ["unifi-cli lib/api/controller.mjs:198-245 (dead code)"],
		verified: false,
		ready: false,
		blockedBy: "needs a standalone capture first"
	}),
	// The Protect bootstrap check: a UniFi OS console serves Protect under its own prefix, a standalone controller at the plain path.
	legacy({
		id: "detect.bootstrap@legacy:protect-api-bootstrap",
		op: "detect.bootstrap",
		family: "detect",
		method: "GET",
		path: "/proxy/protect/api/bootstrap",
		prefix: "origin-root",
		surface: "unifi-os",
		confidence: "cli",
		sources: ["unifi-cli", "lib-unifi#57 (Protect is served under /proxy/protect/, not under the Network prefix)"],
		verified: false
	}),
	legacy({
		id: "detect.bootstrap@legacy:bootstrap",
		op: "detect.bootstrap",
		family: "detect",
		method: "GET",
		path: "api/bootstrap",
		surface: "standalone",
		confidence: "cli",
		sources: ["unifi-cli"],
		verified: false
	}),
	...[
		["protect.info@legacy:bootstrap", "protect.info", "GET", "api/bootstrap", "site_info", 19],
		["protect.info@legacy:v2-info", "protect.info", "GET", "v2/api/site/{site}/info", "site_info_v2", 20],
		["protect.camera.patch@legacy:cameras-id", "protect.camera.patch", "PATCH", "api/cameras/{id}", "camera_patch", 21],
		["protect.camera.reboot@legacy:cameras-id-reboot", "protect.camera.reboot", "POST", "api/cameras/{id}/reboot", "camera_reboot", 22],
		[
			"protect.camera.scale.hd@legacy:cameras-id-hd",
			"protect.camera.scale.hd",
			"POST",
			"api/cameras/{id}/resolutionScale/HD",
			"camera_resolution_scale_hd",
			23
		],
		[
			"protect.camera.scale.2k@legacy:cameras-id-2k",
			"protect.camera.scale.2k",
			"POST",
			"api/cameras/{id}/resolutionScale/2K",
			"camera_resolution_scale_2k",
			24
		],
		[
			"protect.camera.scale.4k@legacy:cameras-id-4k",
			"protect.camera.scale.4k",
			"POST",
			"api/cameras/{id}/resolutionScale/4K",
			"camera_resolution_scale_4k",
			25
		]
	].map(([id, op, method, path, key, line]) =>
		legacy({
			id,
			op,
			family: "protect",
			kind: method === "GET" ? "read" : method === "PATCH" ? "update" : "action",
			method,
			path,
			confidence: "cli",
			sources: [`${UNIFIED}:${line}`],
			verified: false,
			ready: false,
			// Protect is served under /proxy/protect/, not the Network session prefix this row defaults to.
			blockedBy:
				"out of scope (Protect, served under /proxy/protect/ rather than the session prefix); kept so a later version lifts the row",
			compat: [compatOf("protect", "unifi_protect_os_v2", key)]
		})
	)
];

/** Freezes a value and everything reachable from it. */
function deepFreeze(value) {
	if (value && typeof value === "object" && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const v of Object.values(value)) deepFreeze(v);
	}
	return value;
}

/**
 * Lays the table out: for each op, the official row(s) first (newest), then the op's legacy rows in the order written above;
 * ops appear in first-seen order. Official-only ops follow in OFFICIAL_ROUTES order. Closure rows come last.
 * @returns {Row[]}
 */
function assemble() {
	const out = [];
	const seenOps = new Set();
	for (const row of LEGACY_ROWS) {
		if (seenOps.has(row.op)) continue;
		seenOps.add(row.op);
		out.push(...officialOf(row.op));
		out.push(...LEGACY_ROWS.filter((r) => r.op === row.op));
	}
	for (const row of OFFICIAL) if (!seenOps.has(row.op)) out.push(row);
	out.push(...CLOSURE_ROWS);
	return out;
}

/** Every row, in table order. */
export const ROWS = deepFreeze(assemble());

/** Rows by id, null-prototype so a prototype name never resolves. */
export const ROWS_BY_ID = deepFreeze(Object.assign(Object.create(null), Object.fromEntries(ROWS.map((r) => [r.id, r]))));

/**
 * The rows of one operation, in walk order (newest first).
 * @param {string} op
 * @returns {Row[]}
 */
export function rowsForOp(op) {
	return ROWS.filter((r) => r.op === op);
}
