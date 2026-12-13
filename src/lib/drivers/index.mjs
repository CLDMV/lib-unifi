/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/index.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T19:24:33-08:00 (1797132273)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The drivers' index: the explicit order of the route table, the assembly, and the route-to-driver map the generated
 * docs and the report read. No file order can rebuild today's list, so this file keeps one explicit list — the operations, and the
 * route ids of each, in walk order (newest first within an operation). Adding a route means touching the driver it belongs to and
 * this list. A route missing on either side — named here but held by no driver, or held by a driver but not named here — stops the
 * library from loading.
 *
 * The list is today's order exactly: for each operation, the official rows first (newest), then the legacy rows; operations appear
 * in first-seen order, the official-only operations follow in the Integration API's route order, and the closure rows (session,
 * detect, protect) come last.
 */

import baseRoutes from "./network/controller/base.routes.mjs";
import standaloneRoutes from "./network/controller/standalone.routes.mjs";
import consoleAnyRoutes from "./network/controller/console-any.routes.mjs";
import consolePre74Routes from "./network/controller/console-pre-7.4.routes.mjs";
import console74Routes from "./network/controller/console-7.4.routes.mjs";
import console82Routes from "./network/controller/console-8.2.routes.mjs";
import integration90Routes from "./network/integration/9.0.routes.mjs";
import unifiOsConsoleRoutes from "./unifi-os/console.routes.mjs";
import unifiOsStandaloneRoutes from "./unifi-os/standalone.routes.mjs";
import protectBaseRoutes from "./protect/base.routes.mjs";

/** Every driver's route data, in no particular order — the explicit list below decides the order. */
const DRIVERS = [
	baseRoutes,
	standaloneRoutes,
	consoleAnyRoutes,
	consolePre74Routes,
	console74Routes,
	console82Routes,
	integration90Routes,
	unifiOsConsoleRoutes,
	unifiOsStandaloneRoutes,
	protectBaseRoutes
];

/**
 * The operations, and the route ids of each, in table order (the walk order within an operation, newest first). One entry per
 * operation, even when it has a single row.
 * @type {[string, string[]][]}
 */
const OPERATIONS = [
	["networks.list", ["networks.list@official:networks", "networks.list@legacy:rest-networkconf"]],
	["networks.get", ["networks.get@official:networks-id", "networks.get@legacy:rest-networkconf-id"]],
	["networks.update", ["networks.update@official:networks-id", "networks.update@legacy:rest-networkconf-id"]],
	["clients.list", ["clients.list@official:clients", "clients.list@legacy:stat-sta", "clients.list@legacy:v2-clients-active"]],
	[
		"clients.records",
		["clients.records@legacy:v2-clients-history", "clients.records@legacy:rest-user", "clients.records@legacy:stat-alluser"]
	],
	["clients.get", ["clients.get@official:clients-id", "clients.get@legacy:stat-user-mac"]],
	["clients.fixed.ip.set", ["clients.fixed.ip.set@legacy:v2-client-patch", "clients.fixed.ip.set@legacy:rest-user-id"]],
	[
		"devices.list",
		["devices.list@official:devices", "devices.list@legacy:stat-device", "devices.list@legacy:v2-device", "devices.list@legacy:v2-devices"]
	],
	["devices.get", ["devices.get@official:devices-id", "devices.get@legacy:stat-device-mac"]],
	["devices.statistics.list", ["devices.statistics.list@legacy:stat-device"]],
	["devices.config.update", ["devices.config.update@legacy:rest-device-id"]],
	[
		"dns.records.list",
		["dns.records.list@official:dns-policies", "dns.records.list@legacy:v2-static-dns", "dns.records.list@legacy:rest-static-dns"]
	],
	[
		"dns.forward.create",
		["dns.forward.create@official:dns-policies", "dns.forward.create@legacy:v2-static-dns", "dns.forward.create@legacy:rest-static-dns"]
	],
	[
		"dns.forward.update",
		[
			"dns.forward.update@official:dns-policies-id",
			"dns.forward.update@legacy:v2-static-dns-id",
			"dns.forward.update@legacy:rest-static-dns-id"
		]
	],
	[
		"dns.records.delete",
		[
			"dns.records.delete@official:dns-policies-id",
			"dns.records.delete@legacy:v2-static-dns-id",
			"dns.records.delete@legacy:rest-static-dns-id"
		]
	],
	["sites.list", ["sites.list@official:sites", "sites.list@legacy:stat-sites"]],
	["switching.ports.list", ["switching.ports.list@legacy:rest-portconf"]],
	[
		"radius.users.list",
		["radius.users.list@legacy:v2-radius-users", "radius.users.list@legacy:rest-radiususer", "radius.users.list@legacy:rest-account"]
	],
	[
		"radius.users.create",
		["radius.users.create@legacy:v2-batch-add", "radius.users.create@legacy:rest-radiususer", "radius.users.create@legacy:rest-account"]
	],
	[
		"radius.users.update",
		[
			"radius.users.update@legacy:v2-batch-update",
			"radius.users.update@legacy:rest-radiususer-id",
			"radius.users.update@legacy:rest-account-id"
		]
	],
	[
		"radius.users.delete",
		[
			"radius.users.delete@legacy:v2-radius-users-id",
			"radius.users.delete@legacy:rest-radiususer-id",
			"radius.users.delete@legacy:rest-account-id"
		]
	],
	[
		"admins.list",
		[
			"admins.list@legacy:v2-user",
			"admins.list@legacy:stat-admin",
			"admins.list@legacy:cmd-sitemgr",
			"admins.list@legacy:rest-admin",
			"admins.list@legacy:console-users"
		]
	],
	["admins.get", ["admins.get@legacy:v2-user-id", "admins.get@legacy:from-list"]],
	["info", ["info@official:info"]],
	["networks.create", ["networks.create@official:networks"]],
	["networks.delete", ["networks.delete@official:networks-id"]],
	["clients.guest.authorize", ["clients.guest.authorize@official:clients-id-actions"]],
	["clients.guest.unauthorize", ["clients.guest.unauthorize@official:clients-id-actions"]],
	["devices.adopt", ["devices.adopt@official:devices"]],
	["devices.forget", ["devices.forget@official:devices-id"]],
	["devices.action", ["devices.action@official:devices-id-actions"]],
	["devices.port.action", ["devices.port.action@official:devices-id-interfaces-ports-portIdx-actions"]],
	["devices.tags.list", ["devices.tags.list@official:device-tags"]],
	["devices.pending.list", ["devices.pending.list@official:pending-devices"]],
	["devices.statistics.latest", ["devices.statistics.latest@official:devices-id-statistics-latest"]],
	["dns.records.create", ["dns.records.create@official:dns-policies"]],
	["dns.records.get", ["dns.records.get@official:dns-policies-id"]],
	["dns.records.update", ["dns.records.update@official:dns-policies-id"]],
	["dns.forward.list", ["dns.forward.list@official:dns-policies"]],
	["firewall.policies.list", ["firewall.policies.list@official:firewall-policies"]],
	["firewall.policies.create", ["firewall.policies.create@official:firewall-policies"]],
	["firewall.policies.get", ["firewall.policies.get@official:firewall-policies-id"]],
	["firewall.policies.update", ["firewall.policies.update@official:firewall-policies-id"]],
	["firewall.policies.patch", ["firewall.policies.patch@official:firewall-policies-id"]],
	["firewall.policies.delete", ["firewall.policies.delete@official:firewall-policies-id"]],
	["firewall.policies.ordering.get", ["firewall.policies.ordering.get@official:firewall-policies-ordering"]],
	["firewall.policies.ordering.set", ["firewall.policies.ordering.set@official:firewall-policies-ordering"]],
	["firewall.zones.list", ["firewall.zones.list@official:firewall-zones"]],
	["firewall.zones.create", ["firewall.zones.create@official:firewall-zones"]],
	["firewall.zones.get", ["firewall.zones.get@official:firewall-zones-id"]],
	["firewall.zones.update", ["firewall.zones.update@official:firewall-zones-id"]],
	["firewall.zones.delete", ["firewall.zones.delete@official:firewall-zones-id"]],
	["firewall.acl.list", ["firewall.acl.list@official:acl-rules"]],
	["firewall.acl.create", ["firewall.acl.create@official:acl-rules"]],
	["firewall.acl.get", ["firewall.acl.get@official:acl-rules-id"]],
	["firewall.acl.update", ["firewall.acl.update@official:acl-rules-id"]],
	["firewall.acl.delete", ["firewall.acl.delete@official:acl-rules-id"]],
	["firewall.acl.ordering.get", ["firewall.acl.ordering.get@official:acl-rules-ordering"]],
	["firewall.acl.ordering.set", ["firewall.acl.ordering.set@official:acl-rules-ordering"]],
	["firewall.matching.list", ["firewall.matching.list@official:traffic-matching-lists"]],
	["firewall.matching.create", ["firewall.matching.create@official:traffic-matching-lists"]],
	["firewall.matching.get", ["firewall.matching.get@official:traffic-matching-lists-id"]],
	["firewall.matching.update", ["firewall.matching.update@official:traffic-matching-lists-id"]],
	["firewall.matching.delete", ["firewall.matching.delete@official:traffic-matching-lists-id"]],
	["wlans.list", ["wlans.list@official:wifi-broadcasts"]],
	["wlans.create", ["wlans.create@official:wifi-broadcasts"]],
	["wlans.get", ["wlans.get@official:wifi-broadcasts-id"]],
	["wlans.update", ["wlans.update@official:wifi-broadcasts-id"]],
	["wlans.delete", ["wlans.delete@official:wifi-broadcasts-id"]],
	["hotspot.vouchers.list", ["hotspot.vouchers.list@official:hotspot-vouchers"]],
	["hotspot.vouchers.create", ["hotspot.vouchers.create@official:hotspot-vouchers"]],
	["hotspot.vouchers.get", ["hotspot.vouchers.get@official:hotspot-vouchers-id"]],
	["hotspot.vouchers.delete", ["hotspot.vouchers.delete@official:hotspot-vouchers-id"]],
	["hotspot.vouchers.purge", ["hotspot.vouchers.purge@official:hotspot-vouchers"]],
	["radius.profiles.list", ["radius.profiles.list@official:radius-profiles"]],
	["switching.lags.list", ["switching.lags.list@official:switching-lags"]],
	["switching.lags.get", ["switching.lags.get@official:switching-lags-id"]],
	["switching.stacks.list", ["switching.stacks.list@official:switching-switch-stacks"]],
	["switching.stacks.get", ["switching.stacks.get@official:switching-switch-stacks-id"]],
	["switching.mclag.list", ["switching.mclag.list@official:switching-mc-lag-domains"]],
	["switching.mclag.get", ["switching.mclag.get@official:switching-mc-lag-domains-id"]],
	["vpn.servers.list", ["vpn.servers.list@official:vpn-servers"]],
	["vpn.tunnels.list", ["vpn.tunnels.list@official:vpn-site-to-site-tunnels"]],
	["wan.list", ["wan.list@official:wans"]],
	["dpi.applications.list", ["dpi.applications.list@official:dpi-applications"]],
	["dpi.categories.list", ["dpi.categories.list@official:dpi-categories"]],
	["countries.list", ["countries.list@official:countries"]],
	["session.login", ["session.login@legacy:unifi-os", "session.login@legacy:standalone", "session.login@legacy:body-token"]],
	["detect.root", ["detect.root@legacy:origin-root"]],
	["detect.status", ["detect.status@legacy:status", "detect.status@legacy:proxy-status"]],
	["detect.sysinfo", ["detect.sysinfo@legacy:stat-sysinfo"]],
	["detect.sites", ["detect.sites@legacy:stat-sites"]],
	["detect.host", ["detect.host@legacy:proxy-network", "detect.host@legacy:proxy-protect"]],
	["detect.system", ["detect.system@legacy:api-system"]],
	["detect.control", ["detect.control@legacy:proxy-no-such-app"]],
	["detect.info", ["detect.info@legacy:proxy-api-info", "detect.info@legacy:api-info"]],
	["detect.bootstrap", ["detect.bootstrap@legacy:protect-api-bootstrap", "detect.bootstrap@legacy:bootstrap"]],
	["protect.info", ["protect.info@legacy:bootstrap", "protect.info@legacy:v2-info"]],
	["protect.camera.patch", ["protect.camera.patch@legacy:cameras-id"]],
	["protect.camera.reboot", ["protect.camera.reboot@legacy:cameras-id-reboot"]],
	["protect.camera.scale.hd", ["protect.camera.scale.hd@legacy:cameras-id-hd"]],
	["protect.camera.scale.2k", ["protect.camera.scale.2k@legacy:cameras-id-2k"]],
	["protect.camera.scale.4k", ["protect.camera.scale.4k@legacy:cameras-id-4k"]]
];

/**
 * Assembles the route table from the drivers and the explicit list, checking both sides: every id the list names must be held by
 * exactly one driver (under the operation the list says), and every row a driver holds must be named in the list. Either way
 * missing, the library fails to load.
 * @param {[string, string[]][]} [operations] the explicit list; overridable so the check itself is testable
 * @param {Array<import("./row.mjs").Row[]>|typeof DRIVERS} [drivers] the drivers' route bundles; overridable the same way
 * @returns {{ rows: import("./row.mjs").Row[], driverOf: ReadonlyMap<string, string> }}
 */
export function assembleRows(operations = OPERATIONS, drivers = DRIVERS) {
	const byId = new Map();
	for (const driver of drivers) {
		if (!driver?.name || !Array.isArray(driver?.rows)) throw new Error("a driver needs a name and its rows");
		for (const row of driver.rows) {
			if (byId.has(row.id)) throw new Error(`route ${row.id} is held by two drivers: ${byId.get(row.id).driver} and ${driver.name}`);
			byId.set(row.id, { row, driver: driver.name });
		}
	}
	const listed = new Set();
	const rows = [];
	for (const [op, ids] of operations) {
		for (const id of ids) {
			const hit = byId.get(id);
			if (!hit) throw new Error(`the operations list names ${id}, which no driver holds`);
			if (hit.row.op !== op) throw new Error(`${id} is listed under ${op} but its operation is ${hit.row.op}`);
			if (listed.has(id)) throw new Error(`${id} is listed twice`);
			listed.add(id);
			rows.push(hit.row);
		}
	}
	for (const [id, hit] of byId) {
		if (!listed.has(id)) throw new Error(`driver ${hit.driver} holds ${id}, which the operations list does not name`);
	}
	const driverOf = new Map([...byId].map(([id, hit]) => [id, hit.driver]));
	return { rows, driverOf };
}

const assembled = assembleRows();

/** The assembled table, in the explicit order. */
export const DRIVER_ROWS = assembled.rows;

/** Each route's driver, by id, for the docs and the report. Null-prototype, like `ROWS_BY_ID`, so a prototype name never resolves. */
export const DRIVER_OF = Object.freeze(Object.assign(Object.create(null), Object.fromEntries(assembled.driverOf)));
