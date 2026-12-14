/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/devices/get.mjs
 *	@Date: 2026-11-28T04:46:07-08:00 (1795869967)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T04:56:02-08:00 (1795870562)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { self } from "@cldmv/slothlet/runtime";
import { ValidationError } from "../../lib/errors.mjs";
import { laneForId, noSurface, walkRead } from "../../lib/crud.mjs";
import { normalizeMac } from "../../lib/normalize/client.mjs";
import { hasLegacySession } from "../../lib/legacy-session.mjs";

/**
 * @fileoverview `devices.get(id)` — one device's full row: the Integration
 * API's adopted-device detail (interfaces, ports with PoE state, radios,
 * uplink) on the official path, the legacy `stat/device/{mac}` row on the
 * legacy path. The legacy read is addressed by the device's lowercased,
 * trimmed MAC (the Art-of-WiFi client's addressing; no source addresses it by
 * `_id`): pass the MAC, or a 24-hex `_id` from a `devices.list()` row, which is
 * resolved to its MAC through the list rows (any other string is sent as given,
 * like `clients.get`). The official path takes the Integration API's UUID. The detail
 * shapes differ the same way `devices.list`'s rows do (review S-C): neither
 * path's row is normalized onto the other's.
 *
 * @param {string} id the device id (the UUID on the official path; the MAC or a list row's `_id` on the legacy path)
 * @returns {Promise<object|null>} the device row as the serving path answers it (null when the controller answers an empty `data`)
 * @throws {ValidationError} on a missing id
 * @throws {CapabilityError} when neither path can serve the read
 */
export default async function get(id) {
	if (typeof id !== "string" || id.trim() === "") {
		throw new ValidationError("VALIDATION_ID_REQUIRED", "devices.get needs the device id");
	}
	// The id's form picks the API (design Q22 (a), r3): a UUID goes to the official lane, a MAC or a 24-hex `_id` to the legacy lane,
	// each when its lane is usable — only an id whose form nothing names falls back to the lane of the list the id came from.
	const caps = await self.capabilities();
	const unavailable = () =>
		noSurface("devices", "no device detail surface: neither the official Integration API nor the legacy controller API answered the probe");
	const lane = await laneForId("devices.list", caps.devices, id, {
		legacySession: hasLegacySession(caps, true),
		// The id's form picks the API (design Q22 (a), r3): the form's lane needs to know the official surface answered.
		officialSession: caps.official === true
	});
	// No lane named and no legacy login: refuse before any request.
	if (lane === null) throw unavailable();
	let target = id;
	if (lane === "legacy") {
		// A MAC goes out lowercased; a list row's `_id` is resolved to its MAC; any other
		// string passes through to stat/device/{x} as given (like clients.get).
		target = normalizeMac(id);
		if (!target) {
			// The `_id` → MAC resolution is best effort (lib-unifi#63 step 7a S7-5, as before): a list that answers wrong data (a start
			// page, `{}` — the walk's clear refusal) is "not resolved", and the id passes through, as with an id that is not in the list. A
			// terminal error (401, 403, 5xx, TLS, shutdown) still propagates.
			// `listed` starts null and is assigned only on an answer, so a caught error leaves it null.
			let listed = null;
			try {
				listed = (await walkRead("devices.list", { confine: { lane: "legacy" }, unavailable })).data;
			} catch (err) {
				if (err?.code !== "CAPABILITY_UNAVAILABLE") throw err;
			}
			const row = (Array.isArray(listed) ? listed : []).find((entry) => entry?._id === id.trim());
			target = normalizeMac(row?.mac) ?? id;
		}
	}
	const { data } = await walkRead("devices.get", { vars: { id: target }, confine: { lane }, unavailable });
	// The legacy detail answers the { meta, data } envelope — the leaf returns the row.
	return lane === "legacy" && Array.isArray(data) ? (data[0] ?? null) : data;
}
