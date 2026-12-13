/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/network/controller/console-any.routes.mjs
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
 * @fileoverview The Network controller driver for the console routes without a known range: the v2 device and client lists and the
 * ones that are not ready. Their rows say `network: null` (unknown, never range-matched), so no version ever puts them first — they
 * are fallbacks behind the base rows, written after them on purpose (see the `fallback` rows below). The v2 device and client lists
 * are ready and serve reads on a console whose base route cannot answer; the rest are held back.
 */

import { PROBE_SCRIPT, RECORDED_NETWORK, UNIFIED, REC, answered, refused, compatOf, legacy, routes } from "../../row.mjs";

export default routes({ name: "console-any", app: "network", api: "controller", surface: "unifi-os", versions: null }, [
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
		// What the answer can't do without (lib-unifi#63 step 7a): the answer IS the list, with at least one row that has an `id` (stat/sta
		// has `_id`, the v2 rows have `id` and `user_id`).
		valid: { list: "$", row: { id: "string" } },
		fallback: true,
		confidence: "cli",
		sources: [`${PROBE_SCRIPT}:216-223 (probe script)`, `${REC} (the recorded shape)`],
		verified: true,
		evidence: [answered(null, RECORDED_NETWORK)]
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
		// What the answer can't do without (lib-unifi#63 step 7a): a list at `network_devices` with at least one row that has an `_id`.
		valid: { list: "network_devices", row: { _id: "string" } },
		fallback: true,
		confidence: "cli",
		sources: [`${UNIFIED}:43`, `${REC} (the recorded shape)`],
		verified: true,
		evidence: [answered(null, RECORDED_NETWORK)],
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
		evidence: [refused(404, null, RECORDED_NETWORK)],
		ready: false,
		blockedBy: "answered 404 in the recording; the singular v2-device row serves this read"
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
	})
]);
