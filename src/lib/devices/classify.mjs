/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/devices/classify.mjs
 *	@Date: 2026-12-09T09:20:00-08:00 (1796836800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T09:20:00-08:00 (1796836800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { lookupModel } from "./models.mjs";
import { readDevice } from "./row.mjs";

/**
 * @fileoverview Device classification: AP / switch / gateway / camera / NVR
 * from a row's `type`, its model and (official lane) its `features`.
 *
 * Order — the first rule that answers wins, and `source` says which:
 *
 *   1. `type` (legacy lane). The controller's own device type is authoritative:
 *      `uap` -> ap; `usw` -> switch; `ugw`, `udm`, `uxg`, `ucg` -> gateway. The
 *      type list is taken from Kane610/aiounifi's `DeviceType` enum (`uap`,
 *      `uas`, `ubb`, `ucg`, `uck`, `udm`, `ugw`, `uph`, `usp`, `usw`, `uxg`);
 *      `ubb` (a building-to-building bridge: a point-to-point link that serves
 *      no clients, so AP naming rules must not re-address it), `uck`, `uas`,
 *      `uph` and `usp` (Cloud Key, application server, phone, smart power) are
 *      `other`. The readable spellings unifi-cli accepted (`ap`, `switch`,
 *      `gateway`, `security_gateway`) and the Protect `camera` / `nvr` are
 *      accepted too.
 *   2. `modelKey` (Protect rows): `camera`, `nvr`.
 *   3. The model table (`models.mjs`), by lane: a legacy row's `model` is a
 *      short code, an official row's a product name.
 *   4. A name-prefix pattern on the model (and on `type`, which is where a
 *      Protect camera row carries its model string). NVR is tried before
 *      camera, and the patterns are anchored: unifi-cli matched `G3`/`G4`/`UAC`
 *      anywhere in the string, which made door-access readers (`UA-G3-...`) and
 *      accessories (`UACC-...`) cameras and `UVC-NVR` a camera.
 *   5. `features` (official lane): `gateway`, then `switching` alone (a
 *      switch), then `accessPoint` alone (an AP). The `gateway` key is
 *      UNVERIFIED: the Integration API reference documents `switching` and
 *      `accessPoint` only, and the repo's hand-written gateway fixture row
 *      carries `["gateway"]`; it is read, never relied on. A row with both
 *      `switching` and `accessPoint` and no `gateway` is left `unknown`. Features
 *      come after the patterns because a gateway with LAN ports (a new UCG or
 *      UXG not yet in the table) advertises `switching` and would otherwise be
 *      classified as a switch.
 *
 * Anything else is `unknown`. A row with no model, type, features or modelKey
 * (a client row, say) is `unknown`; this is a device classifier, not a
 * client-vs-device test.
 *
 * Which fields each lane supplies is in `row.mjs`.
 */

/** The legacy `type` -> kind map (unverified entries: see the docs). */
const TYPE_KIND = new Map([
	["uap", "ap"],
	["ubb", "other"],
	["ap", "ap"],
	["usw", "switch"],
	["switch", "switch"],
	["ugw", "gateway"],
	["udm", "gateway"],
	["uxg", "gateway"],
	["ucg", "gateway"],
	["gateway", "gateway"],
	["security_gateway", "gateway"],
	["camera", "camera"],
	["nvr", "nvr"],
	["uck", "other"],
	["uas", "other"],
	["uph", "other"],
	["usp", "other"]
]);

/** Anchored model-prefix patterns, in order (NVR before camera; door access and accessories are `other`). */
const PATTERNS = [
	["nvr", /^(UNVR|ENVR|UVC[\s-]?NVR|NVR\b|NETWORK VIDEO RECORDER)/i],
	["camera", /^(UVC|G[3-6]([\s-]|$)|AI[\s-]?(THETA|360|PRO|BULLET|DOME))/i],
	["other", /^(UA|UACC|UCK|UP|UNAS)[\s-]/i],
	["ap", /^(UAP|UWB|UBB|E7|U[2-9][A-Z0-9]*([\s-]|$))/i],
	["switch", /^(USW|US[\s-]|US\d|USL|USC\d|USPM|ECS|USAGG)/i],
	["gateway", /^(USG|UGW|UDM|UDR|UDW|UXG|UCG|EFG)/i]
];

/** Matches a model-like string against the patterns. */
function byPattern(value) {
	if (typeof value !== "string") return null;
	const candidate = value.trim();
	for (const [kind, pattern] of PATTERNS) {
		if (pattern.test(candidate)) return kind;
	}
	return null;
}

/**
 * Classifies one device row.
 * @param {object} row a device row (either lane)
 * @returns {{ kind: "ap"|"switch"|"gateway"|"camera"|"nvr"|"other"|"unknown", source: "type"|"model-key"|"model-table"|"model-pattern"|"features"|null, id: string|null, product: string|null, model: string|null, lane: "official"|"legacy"|"unknown", mac: string|null, ip: string|null, name: string|null }}
 */
export function classifyDevice(row) {
	const fields = readDevice(row);
	// Each model candidate is tried in turn, so a row.model that misses the table does not hide a ucore name that hits.
	let entry = null;
	for (const candidate of fields.models) {
		entry = lookupModel(candidate, fields.lane);
		if (entry) break;
	}
	const base = {
		id: fields.id,
		product: entry?.model ?? null,
		model: fields.model,
		lane: fields.lane,
		mac: fields.mac,
		ip: fields.ip,
		name: fields.name
	};
	const answer = (kind, source) => ({ kind, source, ...base });

	const typeKind = fields.type ? TYPE_KIND.get(fields.type) : undefined;
	if (typeKind) return answer(typeKind, "type");

	const keyKind = fields.modelKey ? TYPE_KIND.get(fields.modelKey) : undefined;
	if (keyKind === "camera" || keyKind === "nvr") return answer(keyKind, "model-key");

	if (entry) return answer(entry.kind, "model-table");

	// An unrecognised `type` is a Protect camera row's model string.
	let patterned = null;
	for (const candidate of [...fields.models, fields.type]) {
		patterned = byPattern(candidate);
		if (patterned) break;
	}
	if (patterned) return answer(patterned, "model-pattern");

	const has = (feature) => fields.features.includes(feature);
	if (has("gateway")) return answer("gateway", "features");
	if (has("switching") && !has("accessPoint")) return answer("switch", "features");
	if (has("accessPoint") && !has("switching")) return answer("ap", "features");

	return answer("unknown", null);
}
