/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/lanes.mjs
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
 * @fileoverview Which lanes an operation may use on this instance, from the probed report. The probe records a verdict per collection
 * (`networks`, `clients`, `devices`: "official", "legacy" or "none"), and that verdict is what the leaves always followed: a collection
 * the probe found unusable on the official lane is read from the legacy lane, and one it found unusable on both is refused without a
 * request. The walk keeps that, and adds its own per-call rule on top for the lane the probe called usable (an official row that refuses at
 * call time hands a list read to the legacy rows).
 *
 * - `strict` operations (the networks operations, `clients.list`) need the verdict to name a lane: "none" closes both lanes, "legacy"
 *   closes the official one, "official" leaves both open (the walk may fall back to legacy at call time).
 * - the DNS operations are strict too, on `dns.records` (the list) and `dns.forward` (the forward writes): `dns.records.create`, `update`
 *   and `delete` have no legacy row, so they follow the instance alone and their leaves confine them to the official lane.
 * - the others (`devices.*`, `clients.get`) never needed a legacy verdict, only a legacy login: "none" closes the official lane only.
 * - an operation with no collection verdict (sites, the legacy-only reads) follows the instance: the official surface answered, a legacy
 *   login worked.
 */

import { hasLegacySession } from "./legacy-session.mjs";

/** @type {Readonly<Record<string, { cap: string, strict: boolean }>>} `cap` is a dotted path into the report: "networks", "dns.records" */
const VERDICTS = Object.freeze(
	Object.assign(Object.create(null), {
		"networks.list": { cap: "networks", strict: true },
		"networks.get": { cap: "networks", strict: true },
		"networks.update": { cap: "networks", strict: true },
		"clients.list": { cap: "clients", strict: true },
		"clients.get": { cap: "clients", strict: false },
		"devices.list": { cap: "devices", strict: false },
		"devices.get": { cap: "devices", strict: false },
		"dns.records.list": { cap: "dns.records", strict: true },
		"dns.forward.create": { cap: "dns.forward", strict: true },
		"dns.forward.update": { cap: "dns.forward", strict: true }
	})
);

/**
 * The lanes an operation may use.
 * @param {{ official?: boolean, legacyLogin?: boolean, endpointVersion?: string|null, networks?: string, clients?: string, devices?: string, dns?: { records?: string, forward?: string } }} report the probed report
 * @param {string} op the route-table leaf name
 * @returns {{ official: boolean, legacy: boolean }}
 */
export function lanesForOp(report, op) {
	const session = hasLegacySession(report);
	const official = report?.official === true;
	const rule = VERDICTS[op];
	if (!rule) return { official, legacy: session };
	const verdict = rule.cap.split(".").reduce((node, key) => node?.[key], report);
	return { official: official && verdict === "official", legacy: session && (!rule.strict || verdict !== "none") };
}

/**
 * Whether the operation's collection verdict gates both lanes strictly (the networks operations and `clients.list`): on these, a
 * `"none"` verdict closes the legacy lane and anything but `"official"` closes the official route — the probe certainly saw the
 * route refused there (a 401, a 403, a 404 or a 405). The other collections only ever needed a legacy login, so their legacy lane
 * is closed by the session alone and their official lane by a `"none"`.
 * @param {string} op the route-table leaf name
 * @returns {boolean}
 */
export function verdictGatesLanes(op) {
	return VERDICTS[op]?.strict === true;
}
