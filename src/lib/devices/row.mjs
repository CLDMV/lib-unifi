/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/devices/row.mjs
 *	@Date: 2026-12-09T09:20:00-08:00 (1796836800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T18:30:11-08:00 (1797042611)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { repairedIpv4 } from "../ipv4.mjs";
import { normalizeMac } from "../normalize/client.mjs";

/**
 * @fileoverview Reads the fields classification and the naming rules need out
 * of a device row from either API lane.
 *
 * The two lanes name things differently, and the rows are not normalized onto
 * each other elsewhere in the library, so this reader is the one place that
 * knows both:
 *
 * | field    | official (Integration API)                   | legacy (`stat/device`)                         |
 * | -------- | -------------------------------------------- | ---------------------------------------------- |
 * | id       | `id` (UUID)                                  | `_id` (24-hex)                                 |
 * | mac      | `macAddress`                                 | `mac`                                          |
 * | ip       | `ipAddress`                                  | `ip`                                           |
 * | name     | `name`                                       | `name` (then `hostname`)                       |
 * | model    | `model` (the product name)                   | `model` (the short code, e.g. `U7PG2`)         |
 * | type     | none                                         | `type` (`uap`, `usw`, `ugw`, `udm`, `uxg`, ...) |
 * | features | `features` (object keyed `switching`, `accessPoint`) | none                                   |
 *
 * A row from a UniFi Protect surface may carry `modelKey` (`camera`, `nvr`);
 * that, and the `unifi_device_info_from_ucore` block unifi-cli reads off some
 * rows, are read when present. Neither is documented by the Network API, so
 * both are best-effort (marked unverified in the docs).
 */

/** Trims a value to a non-empty string, or null. */
function text(value) {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** The first non-empty string among the candidates, or null. */
function firstText(...values) {
	for (const value of values) {
		const found = text(value);
		if (found) return found;
	}
	return null;
}

/**
 * Reads one device row.
 * @param {object} row a device row from `devices.list()` / `devices.get()` (either lane), or an equivalent hand-built one
 * @returns {{ lane: "official"|"legacy"|"unknown", id: string|null, mac: string|null, ip: string|null, name: string|null, model: string|null, models: string[], type: string|null, modelKey: string|null, features: string[] }}
 */
export function readDevice(row) {
	const ucore = row.unifi_device_info_from_ucore;
	const info = ucore && typeof ucore === "object" ? ucore : {};
	const official = "macAddress" in row || "ipAddress" in row || "firmwareVersion" in row;
	const legacy = "mac" in row || "_id" in row || "adopted" in row;
	const ip = firstText(row.ipAddress, row.ip);
	let features = [];
	if (Array.isArray(row.features)) features = row.features.filter((entry) => typeof entry === "string");
	else if (row.features && typeof row.features === "object") features = Object.keys(row.features);
	// A legacy row's own `model` is the short code the table keys on, so it comes before the ucore strings.
	const candidates = official
		? [info.product_shortname, info.product_model, info.computed_model, row.model, row.product_model]
		: [row.model, info.product_shortname, info.product_model, info.computed_model, row.product_model];
	const models = [...new Set(candidates.map(text).filter(Boolean))];
	return {
		lane: official ? "official" : legacy ? "legacy" : "unknown",
		id: firstText(row.id, row._id),
		mac: normalizeMac(firstText(row.macAddress, row.mac, info.mac) ?? ""),
		ip: repairedIpv4(ip),
		name: firstText(row.name, info.name, row.hostname, row.displayName),
		model: models[0] ?? null,
		models,
		type: firstText(row.type)?.toLowerCase() ?? null,
		modelKey: firstText(row.modelKey)?.toLowerCase() ?? null,
		features
	};
}
