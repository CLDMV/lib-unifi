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
 * - the others (`devices.*`, `clients.get`) never needed a legacy verdict, only a legacy login: "none" closes the official lane only.
 * - an operation with no collection verdict (sites, the legacy-only reads) follows the instance: the official surface answered, a legacy
 *   login worked.
 */

/** @type {Readonly<Record<string, { cap: "networks"|"clients"|"devices", strict: boolean }>>} */
const VERDICTS = Object.freeze(
	Object.assign(Object.create(null), {
		"networks.list": { cap: "networks", strict: true },
		"networks.get": { cap: "networks", strict: true },
		"networks.update": { cap: "networks", strict: true },
		"clients.list": { cap: "clients", strict: true },
		"clients.get": { cap: "clients", strict: false },
		"devices.list": { cap: "devices", strict: false },
		"devices.get": { cap: "devices", strict: false }
	})
);

/**
 * The lanes an operation may use.
 * @param {{ official?: boolean, endpointVersion?: string|null, networks?: string, clients?: string, devices?: string }} report the probed report
 * @param {string} op the route-table leaf name
 * @returns {{ official: boolean, legacy: boolean }}
 */
export function lanesForOp(report, op) {
	const session = report?.endpointVersion !== null && report?.endpointVersion !== undefined;
	const official = report?.official === true;
	const rule = VERDICTS[op];
	if (!rule) return { official, legacy: session };
	const verdict = report?.[rule.cap];
	return { official: official && verdict === "official", legacy: session && (!rule.strict || verdict !== "none") };
}
