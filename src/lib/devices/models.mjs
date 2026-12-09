/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/devices/models.mjs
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

/**
 * @fileoverview The device model table, as data: Ubiquiti product names (and,
 * where known, the short model codes a legacy controller reports) mapped onto
 * the kind of device they are. Generic catalogue only — product names and
 * codes as Ubiquiti publishes them; nothing here comes from any site.
 *
 * Kinds: `ap`, `switch`, `gateway`, `camera`, `nvr` (camera and NVR are
 * read-side only — the Protect actions stay deferred), and `other` for a
 * recognised product outside those five (a Cloud Key, say).
 *
 * `codes` are the short model codes the legacy `stat/device` rows carry in
 * `model`; the Integration API reports the product name instead. They were
 * cross-checked against a community model list (sgrodzicki's UniFi model gist,
 * which lists each code with its `type` and name) and are NOT verified against
 * a live controller, except on the entries marked `verified: true`, whose code
 * also appears in a published client library's fixtures (Kane610/aiounifi
 * `tests/network/v1/test_devices.py`: `U7PG2`, `UGW3`, `US16P150`). `UDR7` is
 * in neither source, so it is a name entry with no code; `UX`, `UAM6`, `UAPL6`
 * and `UDRULT` are in the gist only.
 *
 * The two lookups are separate maps because one string can be a legacy code
 * and a different product's name (`U7LR` is the UAP-AC-LR code and folds the
 * same as the WiFi 7 `U7-LR`; likewise `U7IW`). A legacy row's `model` is
 * expected to be a code and an official row's a product name, but neither
 * spelling is verified against a live controller, so each lane tries its own
 * map first and the other map second (a legacy row: codes, then names; an
 * official row: names, then codes; a row with no lane, such as a Protect row or
 * a hand-built one, as a legacy row). The lane's own map winning is what keeps
 * `U7LR` the AC-LR on a legacy row and the WiFi 7 `U7-LR` on an official one. A
 * model missing from the table is not an error: `classifyDevice` falls back to the row's `type`,
 * name-prefix patterns and the official `features`.
 */

/** Builds one table entry. */
const entry = (model, kind, codes = [], verified = false) => ({ model, kind, codes, verified });

/** @type {ReadonlyArray<{ model: string, kind: string, codes: string[], verified: boolean }>} */
export const MODEL_TABLE = Object.freeze(
	[
		// Access points
		entry("UAP", "ap", ["BZ2"]),
		entry("UAP-LR", "ap", ["BZ2LR"]),
		entry("UAP-Outdoor", "ap", ["U2O"]),
		entry("UAP-Outdoor+", "ap", ["U2HSR"]),
		entry("UAP-IW", "ap", ["U2IW"]),
		entry("UAP-AC-Lite", "ap", ["U7LT"]),
		entry("UAP-AC-LR", "ap", ["U7LR"]),
		entry("UAP-AC-Pro", "ap", ["U7PG2"], true),
		entry("UAP-AC-HD", "ap", ["U7HD"]),
		entry("UAP-AC-SHD", "ap", ["U7SHD"]),
		entry("UAP-AC-IW", "ap", ["U7IW"]),
		entry("UAP-AC-IW-Pro", "ap", ["U7IWP"]),
		entry("UAP-AC-M", "ap", ["U7MSH"]),
		entry("UAP-AC-M-Pro", "ap", ["U7MP"]),
		entry("UAP-nanoHD", "ap", ["U7NHD"]),
		entry("UAP-FlexHD", "ap", ["UFLHD"]),
		entry("UAP-IW-HD", "ap", ["UHDIW"]),
		entry("UAP-BeaconHD", "ap"),
		entry("UAP-XG", "ap"),
		entry("U6-Lite", "ap", ["UAL6"]),
		entry("U6-LR", "ap", ["UALR6"]),
		entry("U6-Pro", "ap", ["UAP6MP"]),
		entry("U6-Enterprise", "ap", ["U6ENT"]),
		entry("U6-Enterprise-IW", "ap"),
		entry("U6-IW", "ap", ["UAIW6"]),
		entry("U6-Mesh", "ap", ["UAM6"]),
		entry("U6-Extender", "ap", ["UAE6"]),
		entry("U6+", "ap", ["UAPL6"]),
		entry("U7-Pro", "ap"),
		entry("U7-Pro-Max", "ap"),
		entry("U7-Pro-XG", "ap"),
		entry("U7-Pro-XGS", "ap"),
		entry("U7-Pro-Wall", "ap"),
		entry("U7-Pro-Outdoor", "ap"),
		entry("U7-Lite", "ap"),
		entry("U7-LR", "ap"),
		entry("U7-Outdoor", "ap"),
		entry("U7-IW", "ap"),
		entry("U7-Enterprise", "ap"),
		entry("E7", "ap"),
		entry("E7-Campus", "ap"),
		entry("E7-Audience", "ap"),

		// Switches
		entry("US-8", "switch"),
		entry("US-8-60W", "switch", ["US8P60"]),
		entry("US-8-150W", "switch", ["US8P150"]),
		entry("US-16-150W", "switch", ["US16P150"], true),
		entry("US-24", "switch"),
		entry("US-24-250W", "switch", ["US24P250"]),
		entry("US-24-500W", "switch", ["US24P500"]),
		entry("US-48", "switch"),
		entry("US-48-500W", "switch", ["US48P500"]),
		entry("US-48-750W", "switch", ["US48P750"]),
		entry("USW-Flex-Mini", "switch", ["USMINI"]),
		entry("USW-Flex", "switch", ["USF5P"]),
		entry("USW-Flex-XG", "switch"),
		entry("USW-Flex-2.5G-5", "switch"),
		entry("USW-Flex-2.5G-8", "switch"),
		entry("USW-Flex-2.5G-8-PoE", "switch"),
		entry("USW-Lite-8-PoE", "switch", ["USL8LP"]),
		entry("USW-Lite-16-PoE", "switch", ["USL16LP"]),
		entry("USW-Ultra", "switch"),
		entry("USW-Ultra-60W", "switch"),
		entry("USW-Ultra-210W", "switch"),
		entry("USW-24", "switch"),
		entry("USW-24-PoE", "switch", ["USL24P"]),
		entry("USW-48", "switch"),
		entry("USW-48-PoE", "switch", ["USL48P"]),
		entry("USW-Pro-24", "switch"),
		entry("USW-Pro-24-PoE", "switch"),
		entry("USW-Pro-48", "switch"),
		entry("USW-Pro-48-PoE", "switch"),
		entry("USW-Pro-Max-16", "switch"),
		entry("USW-Pro-Max-16-PoE", "switch"),
		entry("USW-Pro-Max-24", "switch"),
		entry("USW-Pro-Max-24-PoE", "switch"),
		entry("USW-Pro-Max-48", "switch"),
		entry("USW-Pro-Max-48-PoE", "switch"),
		entry("USW-Pro-XG-8-PoE", "switch"),
		entry("USW-Pro-XG-10-PoE", "switch"),
		entry("USW-Pro-XG-24", "switch"),
		entry("USW-Pro-XG-24-PoE", "switch"),
		entry("USW-Pro-XG-48", "switch"),
		entry("USW-Pro-XG-48-PoE", "switch"),
		entry("USW-Aggregation", "switch"),
		entry("USW-Pro-Aggregation", "switch"),
		entry("USW-Enterprise-8-PoE", "switch", ["US68P"]),
		entry("USW-Enterprise-24-PoE", "switch", ["US624P"]),
		entry("USW-Enterprise-48-PoE", "switch", ["US648P"]),
		entry("USW-Industrial", "switch"),
		entry("USW-Leaf", "switch"),
		entry("ECS-24-PoE", "switch"),
		entry("ECS-48-PoE", "switch"),
		entry("ECS-Aggregation", "switch"),

		// Gateways
		entry("USG", "gateway", ["UGW3"], true),
		entry("USG-Pro-4", "gateway", ["UGW4"]),
		entry("USG-XG-8", "gateway", ["UGWXG"]),
		entry("UDM", "gateway", ["UDM"]),
		entry("UDM-Pro", "gateway", ["UDMPRO"]),
		entry("UDM-SE", "gateway", ["UDMPROSE"]),
		entry("UDM-Pro-Max", "gateway"),
		entry("UDR", "gateway", ["UDR"]),
		entry("UDW", "gateway"),
		entry("UX", "gateway", ["UX"]),
		entry("UDR7", "gateway"),
		entry("UXG-Lite", "gateway"),
		entry("UXG-Pro", "gateway", ["UXGPRO"]),
		entry("UXG-Max", "gateway"),
		entry("UXG-Enterprise", "gateway"),
		entry("UXG-Fiber", "gateway"),
		entry("UCG-Ultra", "gateway", ["UDRULT"]),
		entry("UCG-Max", "gateway"),
		entry("UCG-Fiber", "gateway"),
		entry("EFG", "gateway"),

		// Cameras (UniFi Protect) — read-side classification only
		entry("UVC-G3", "camera"),
		entry("UVC-G3-Flex", "camera"),
		entry("UVC-G3-Micro", "camera"),
		entry("UVC-G3-Dome", "camera"),
		entry("UVC-G3-Bullet", "camera"),
		entry("UVC-G3-Instant", "camera"),
		entry("UVC-G3-Pro", "camera"),
		entry("UVC-G4-Bullet", "camera"),
		entry("UVC-G4-Dome", "camera"),
		entry("UVC-G4-Pro", "camera"),
		entry("UVC-G4-PTZ", "camera"),
		entry("UVC-G4-Instant", "camera"),
		entry("UVC-G4-Doorbell", "camera"),
		entry("UVC-G4-Doorbell-Pro", "camera"),
		entry("G5-Bullet", "camera"),
		entry("G5-Dome", "camera"),
		entry("G5-Flex", "camera"),
		entry("G5-Pro", "camera"),
		entry("G5-PTZ", "camera"),
		entry("G5-Turret-Ultra", "camera"),
		entry("G6-Bullet", "camera"),
		entry("G6-Instant", "camera"),
		entry("UVC-AI-Theta", "camera"),
		entry("UVC-AI-360", "camera"),

		// NVRs (UniFi Protect) — read-side classification only
		entry("UVC-NVR", "nvr"),
		entry("UNVR", "nvr"),
		entry("UNVR-Pro", "nvr"),
		entry("UNVR-Instant", "nvr"),
		entry("ENVR", "nvr"),

		// Recognised, but none of the five kinds
		entry("UCK", "other"),
		entry("UCK-G2", "other"),
		entry("UCK-G2-Plus", "other")
	].map((row) => Object.freeze(row))
);

/**
 * Folds a model string to its lookup key: uppercased, every non-alphanumeric
 * dropped except `+` (which tells `U6+` from `U6`), so `U7-Pro`, `U7 Pro` and
 * `u7pro` are one key.
 * @param {string} model
 * @returns {string}
 */
export function modelKey(model) {
	return String(model)
		.toUpperCase()
		.replace(/[^A-Z0-9+]/g, "");
}

const BY_NAME = new Map();
const BY_CODE = new Map();
for (const row of MODEL_TABLE) {
	BY_NAME.set(modelKey(row.model), row);
	for (const code of row.codes) BY_CODE.set(modelKey(code), row);
}

/**
 * Looks a model up by product name or short model code, by lane (see the file overview).
 * @param {unknown} model the `model` a row carries (either lane)
 * @param {"legacy"|"official"|"unknown"} [lane] `official`: product names, then codes; `legacy` and `unknown` (default): codes, then names
 * @returns {{ model: string, kind: string, codes: string[], verified: boolean }|null} the table entry, or null
 */
export function lookupModel(model, lane = "unknown") {
	if (typeof model !== "string" || model.trim() === "") return null;
	const key = modelKey(model);
	if (lane === "official") return BY_NAME.get(key) ?? BY_CODE.get(key) ?? null;
	return BY_CODE.get(key) ?? BY_NAME.get(key) ?? null;
}
