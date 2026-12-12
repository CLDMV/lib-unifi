/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/devices/classify.mjs
 *	@Date: 2026-12-09T09:20:00-08:00 (1796836800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T22:55:08-08:00 (1797058508)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { ValidationError } from "../../lib/errors.mjs";
import { classifyDevice } from "../../lib/devices/classify.mjs";

/**
 * @fileoverview `devices.classify(row)` — what kind of device a row is: `ap`,
 * `switch`, `gateway`, `camera`, `nvr`, `other` (a recognised product outside
 * those, such as a Cloud Key) or `unknown`. Pure: nothing is sent to the
 * controller.
 *
 * Works on a row from either lane — a legacy `stat/device` row (`mac`, `ip`,
 * `model` short code, `type`) or an Integration API device row (`macAddress`,
 * `ipAddress`, `model` product name, `features`) — as `devices.list()` returns
 * it. `type` is authoritative when present, then `modelKey`, the model table
 * (by lane), name-prefix patterns and last the official `features`; `source`
 * says which one answered. `id` is the row's own id (the official UUID, or the
 * legacy `_id`), which other rows' uplink references name. Camera and NVR classification is read-side only (the Protect
 * actions stay deferred).
 *
 * @param {object} row a device row (either lane)
 * @returns {{ kind: string, source: string|null, id: string|null, product: string|null, model: string|null, lane: string, mac: string|null, ip: string|null, name: string|null, serial?: string }}

 *   `macFrom: "fallback"` is present when `mac` came from a later, unverified field (`mac_address`, `system_mac`, `client_mac`) instead of the
 *   row's own MAC fields, and the key is absent otherwise; such a MAC is for display, not for writes (it can be another device's, and one
 *   row cannot tell). `serial` is the row's own `serial` or the ucore block's, and is left out when the row has neither (the MAC is never a serial);
 *   `product` is the model table's product name when the model is in it; `mac`
 *   is the lowercase colon form, `ip` the canonical IPv4 address (a padded or zero-led one is repaired), the value as sent when it is not IPv4, null when the row has none
 * @throws {ValidationError} when the row is not an object
 */
export default async function classify(row) {
	if (!row || typeof row !== "object" || Array.isArray(row)) {
		throw new ValidationError("VALIDATION_ROW_REQUIRED", "devices.classify needs a device row (an object)");
	}
	return classifyDevice(row, { fallbacks: true });
}
