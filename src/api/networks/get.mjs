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
import { CapabilityError, ValidationError } from "../../lib/errors.mjs";
import { officialRequest, resolveOfficialSiteId } from "../../lib/transport/official.mjs";
import { legacyRequest, envelopeData } from "../../lib/transport/request.mjs";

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
	const caps = await self.capabilities();
	if (caps.networks === "official") {
		const siteId = caps.site ?? (await resolveOfficialSiteId());
		return officialRequest({ method: "GET", path: `/sites/${encodeURIComponent(siteId)}/networks/${encodeURIComponent(id)}` });
	}
	if (caps.networks === "legacy") {
		const body = await legacyRequest({ endpoint: "network_config_update", method: "GET", variables: { id } });
		const rows = Array.isArray(body) ? body : envelopeData(body);
		return Array.isArray(rows) ? (rows[0] ?? null) : rows;
	}
	throw new CapabilityError(
		"CAPABILITY_UNAVAILABLE",
		"no network detail surface: neither the official Integration API nor the legacy controller API answered the probe",
		{ capability: "networks", hint: "give createUnifi an apiKey or legacy credentials the controller accepts" }
	);
}
