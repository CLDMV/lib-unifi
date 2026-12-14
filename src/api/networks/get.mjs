/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/networks/get.mjs
 *	@Date: 2026-11-28T10:05:00-08:00 (1795889100)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T14:32:34-08:00 (1795905154)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { self } from "@cldmv/slothlet/runtime";
import { ValidationError } from "../../lib/errors.mjs";
import { laneForId, noSurface, walkRead } from "../../lib/crud.mjs";
import { hasLegacySession } from "../../lib/legacy-session.mjs";

/**
 * @fileoverview `networks.get(id)` — one network's full row: the Integration
 * API's network detail on the official path, the legacy
 * `rest/networkconf/{id}` row (the same row `networks.update` reads to build
 * its body) on the legacy path. The id is the controller's own id per path —
 * the Integration API's UUID on the official path, the legacy row's 24-hex
 * `_id` on the legacy path (`networks.list()` carries it as `network.id`).
 *
 * @param {string} id the network id
 * @returns {Promise<object>} the network row as the serving path answers it —
 *   the legacy `{meta, data}` envelope is unwrapped
 * @throws {ValidationError} on a missing id
 * @throws {CapabilityError} when neither path can serve the read
 */
export default async function get(id) {
	if (typeof id !== "string" || id.trim() === "") {
		throw new ValidationError("VALIDATION_ID_REQUIRED", "networks.get needs the network id");
	}
	// The id's form picks the API (design Q22 (a), r3): a UUID goes to the official lane, a legacy `_id` (or a MAC, which no networks
	// route takes) to the legacy lane, each when its lane is usable — only an id whose form nothing names falls back to the lane of the
	// list the id came from.
	const caps = await self.capabilities();
	const unavailable = () =>
		noSurface(
			"networks",
			"no network detail surface: neither the official Integration API nor the legacy controller API answered the probe"
		);
	const lane = await laneForId("networks.list", caps.networks, id, {
		// The id's form picks the API (design Q22 (a), r3): the form's lane needs the legacy login's state, while the fallback's
		// `legacySession` stays false — the strict verdict gates that fallback, as the confined plan's lane always said.
		legacySession: false,
		legacyLogin: hasLegacySession(caps, true),
		officialSession: caps.official === true
	});
	// The probe found no lane for the collection and no list read has answered: refuse before any request, as the probe's verdict always did.
	if (lane === null) throw unavailable();
	const { data } = await walkRead("networks.get", { vars: { id }, confine: { lane }, unavailable });
	return lane === "legacy" && Array.isArray(data) ? (data[0] ?? null) : data;
}
