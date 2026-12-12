/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/devices/list.mjs
 *	@Date: 2026-11-28T04:46:07-08:00 (1795869967)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T22:43:04-08:00 (1797057784)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { noSurface, walkRead } from "../../lib/crud.mjs";
import { enrichDevices, enrichEnabled } from "../../lib/enrich/index.mjs";

/**
 * @fileoverview `devices.list()` — the Network gear the site manages (APs,
 * switches, gateways; Protect cameras and NVRs are out of scope), as the
 * serving path answers it: the Integration API's adopted-device overview rows
 * (id, macAddress, ipAddress, model, name, firmwareVersion, state, features)
 * on the official path, the legacy `stat/device` inventory rows (the same
 * shape the controller's own UI reads) on the legacy path.
 *
 * The two paths' row shapes are NOT normalized onto each other (review S-C) —
 * a caller written against one path's rows must not assume the other's
 * fields: the id is the Integration API's UUID on the official path and the
 * legacy row's 24-hex `_id` on the legacy path, and the MAC field is
 * `macAddress` vs `mac` respectively. Network gear only — the legacy rows are
 * not filtered, but a Protect controller's cameras live in the Protect
 * application's own store, not in `stat/device`.
 *
 * Enrichment (on unless `enrich: false` here or on createUnifi) adds `online` to each row, from the first of these that answers: the legacy
 * `state` (1 is online), the official `state` (`ONLINE`, any case, is online), a numeric `last_seen` (epoch seconds) less than 600 seconds old,
 * then (UNVERIFIED, from unifi-cli) `status` `connected` (any case) and the ucore block's `device_state`; a `status` or `device_state` that is
 * not recognised says nothing. The key is left out when the row says none of these, and a row that already has an `online` key keeps it.
 * `topology.build` reads the same order, from the time of the call and with `enrich: false` too (a camera listed in `stat/sta` gets its `online` from
 * `last_seen`); it ignores a `last_seen` more than 10 minutes ahead of the clock, and `devices.list` does not.
 *
 * @param {{ enrich?: boolean }} [options]
 * @returns {Promise<object[]>}
 * @throws {ValidationError} VALIDATION_ENRICH_INVALID when `enrich` is not a boolean
 * @throws {CapabilityError} when neither path can serve the read
 */
export default async function list(options = {}) {
	const enrich = enrichEnabled(options);
	const { data } = await walkRead("devices.list", {
		unavailable: () =>
			noSurface("devices", "no devices surface: neither the official Integration API nor the legacy controller API answered the probe")
	});
	return enrich && Array.isArray(data) ? enrichDevices(data, { now: () => Date.now() }) : data;
}
