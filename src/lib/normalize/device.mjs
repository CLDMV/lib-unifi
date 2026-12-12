/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/normalize/device.mjs
 *	@Date: 2026-12-12T09:00:00-08:00 (1797094800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-12T09:00:00-08:00 (1797094800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The device row of the legacy v2 inventory (`v2/api/site/{site}/device`, lib-unifi#38).
 *
 * That route answers an object of per-product arrays (`network_devices`, `protect_devices`, `access_devices`, `connect_devices`,
 * `talk_devices`, and others). `devices.list` is the Network gear only, so the walk reads the `network_devices` array (the row's `listAt`) and
 * the other groups are left out: a camera or a door controller is not an adopted Network device, and callers plan writes from these rows.
 *
 * The rows are returned as they came, with none of the `stat/device` fields renamed or invented. They carry less than a `stat/device` row
 * (no `port_table` and no `config_network`), which is why the row is only a fallback behind `stat/device` and why the readers that plan writes
 * never use it.
 */

/**
 * Keeps a v2 Network-device row as it came, and drops anything that is not an object.
 * @param {unknown} row
 * @returns {object|null}
 */
export function legacyDeviceFromV2Row(row) {
	return row !== null && typeof row === "object" && !Array.isArray(row) ? row : null;
}
