/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/network/controller/console-any.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T19:24:33-08:00 (1797132273)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The console-any driver's functions, keyed by route id: the reader of each route that has one. The field readers they
 * use are the shared leaf helpers in `normalize/` (DESIGN-63 step 3 moved the per-route readers here; the shared helpers stay where
 * every driver and leaf imports them). The data check of step 7a and the `valid`/`known` fields of the design's example join later;
 * this file holds today's functions, moved as they are.
 *
 * The table's import graph carries no file of this folder but the `.routes.mjs` ones — `rows/handlers.mjs` looks these functions up
 * outside the credential closures, and the table the closures read holds none.
 */

import { legacyClientFromActiveRow } from "../../../normalize/client.mjs";
import { legacyDeviceFromV2Row } from "../../../normalize/device.mjs";

export default Object.freeze({
	"clients.list@legacy:v2-clients-active": { read: legacyClientFromActiveRow },
	// The v2 device inventory is an object of per-product arrays; the walk hands over the `network_devices` rows, kept as they came.
	"devices.list@legacy:v2-device": { read: legacyDeviceFromV2Row }
});
