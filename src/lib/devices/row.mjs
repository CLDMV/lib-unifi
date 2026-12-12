/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/devices/row.mjs
 *	@Date: 2026-12-09T09:20:00-08:00 (1796836800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T22:43:12-08:00 (1797057792)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { canonicalIpv4, repairedIpv4 } from "../ipv4.mjs";
import { normalizeMac } from "../normalize/client.mjs";
import { firstOf } from "../normalize/fields.mjs";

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
 *
 * Later fallbacks (CLDMV/lib-unifi#37), read only with `{ fallbacks: true }` and only when the fields above give nothing, all unverified
 * (unifi-cli read them; no recording has shown them yet): the MAC from `mac_address`, `system_mac`, then `client_mac`; the IP from `host`
 * when it is an IPv4 address (a hostname there is never an IP); and the ucore `product_line`. `serial` is the row's own (`serial`, then the
 * ucore `serial`); the MAC is never reported as a serial. `macFrom` says where the MAC came from. The device IP plan and apply never ask for
 * the fallbacks: a MAC or an address that is not in today's fields could belong to another row (`client_mac` and `host` often name another
 * device or the console), and a write would go to the wrong record. `readIdentities` adds the rule for a set of rows: a fallback MAC that
 * any other row also has is dropped, so a fallback can never make one row take over or hide another.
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

/** A MAC field of the row, normalized; null when it is missing or not a MAC (a value that is not a MAC is skipped, never returned). */
const macField = (value) => normalizeMac(text(value) ?? "");

/**
 * The later fallbacks for a device's MAC, in order, read only when `macAddress`, `mac` and the ucore `mac` give no valid MAC.
 * UNVERIFIED: unifi-cli reads these; no recording has shown them. A recording would confirm each one.
 * @type {import("../normalize/fields.mjs").FieldReader[]}
 */
const MAC_FALLBACKS = [
	{ from: "mac_address", read: (row) => macField(row.mac_address) },
	{ from: "system_mac", read: (row) => macField(row.system_mac) },
	{ from: "client_mac", read: (row) => macField(row.client_mac) }
];

/**
 * Reads one device row.
 * @param {object} row a device row from `devices.list()` / `devices.get()` (either lane), or an equivalent hand-built one
 * @param {{ fallbacks?: boolean }} [options] `fallbacks: true` also reads the later, unverified MAC and IP fields (default false: today's fields only)
 * @returns {{ lane: "official"|"legacy"|"unknown", id: string|null, mac: string|null, macFrom: "fields"|"fallback"|null, ip: string|null, name: string|null, serial: string|null, model: string|null, models: string[], type: string|null, modelKey: string|null, productLine: string|null, features: string[] }}
 */
export function readDevice(row, { fallbacks = false } = {}) {
	const ucore = row.unifi_device_info_from_ucore;
	const info = ucore && typeof ucore === "object" ? ucore : {};
	const official = "macAddress" in row || "ipAddress" in row || "firmwareVersion" in row;
	const legacy = "mac" in row || "_id" in row || "adopted" in row;
	// Today's fields first: a row that gives a MAC or an IP from them reads exactly as before. The fallbacks run only when those give nothing.
	let mac = normalizeMac(firstText(row.macAddress, row.mac, info.mac) ?? "");
	let macFrom = mac ? "fields" : null;
	if (!mac && fallbacks) {
		mac = firstOf(row, MAC_FALLBACKS).value;
		if (mac) macFrom = "fallback";
	}
	// UNVERIFIED (unifi-cli; no recording yet): `host`, taken only when it is an IPv4 address, so a hostname there never becomes the ip.
	const ip = firstText(row.ipAddress, row.ip) ?? (fallbacks ? canonicalIpv4(row.host) : null);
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
		mac,
		macFrom,
		ip: repairedIpv4(ip),
		name: firstText(row.name, info.name, row.hostname, row.displayName),
		// UNVERIFIED (unifi-cli; no recording yet): the row's own `serial`, then the ucore `serial`; never the MAC.
		serial: firstText(row.serial, info.serial),
		model: models[0] ?? null,
		models,
		type: firstText(row.type)?.toLowerCase() ?? null,
		modelKey: firstText(row.modelKey)?.toLowerCase() ?? null,
		// UNVERIFIED (unifi-cli; no recording yet): the ucore block's product line, which unifi-cli used to spot Protect gear.
		productLine: firstText(info.product_line),
		features
	};
}

/**
 * Reads a set of rows with the fallbacks, so that no fallback MAC takes another row's identity: a MAC read from a fallback field that any
 * other row in the set also has (from today's fields or from a fallback) is treated as null for every row that has it. The rows stay in
 * the set and no other row is changed, whatever order they come in.
 * @param {object[]} rows every row that is looked at together (devices and clients)
 * @returns {Map<object, ReturnType<typeof readDevice>>} each row's fields (rows must be objects)
 */
export function readIdentities(rows) {
	const read = new Map();
	const counts = new Map();
	for (const row of rows) {
		const fields = readDevice(row, { fallbacks: true });
		read.set(row, fields);
		if (fields.mac) counts.set(fields.mac, (counts.get(fields.mac) ?? 0) + 1);
	}
	for (const [row, fields] of read) {
		if (fields.macFrom === "fallback" && counts.get(fields.mac) > 1) read.set(row, { ...fields, mac: null, macFrom: null });
	}
	return read;
}
