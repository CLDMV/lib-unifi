/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/clients/get.mjs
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
 * @fileoverview `clients.get(id)` — one client's full row: the Integration
 * API's client detail (guest access, connectedAt) on the official path, the
 * legacy `stat/user/{id}` row (the client's history and config record) on the
 * legacy path.
 *
 * The id semantics differ per path (review S-C): the official
 * `/clients/{clientId}` takes the Integration API's UUID `id`; the legacy
 * `stat/user/{id}` read is the form unifi-cli addresses by the client's MAC.
 * The ids are not interchangeable — pass the one the serving path
 * understands (`clients.list()` carries `client.id` from the path that
 * served it, and `client.mac` works on the legacy path).
 *
 * @param {string} id the client id (a UUID on the official path, a MAC on the legacy path)
 * @returns {Promise<object>} the client row — the legacy `{meta, data}` envelope
 *   is unwrapped, so both paths answer the row itself
 * @throws {ValidationError} on a missing id
 * @throws {CapabilityError} when neither path can serve the read
 */
export default async function get(id) {
	if (typeof id !== "string" || id.trim() === "") {
		throw new ValidationError("VALIDATION_ID_REQUIRED", "clients.get needs the client id");
	}
	// The id's form picks the API (design Q22 (a), r3): a UUID goes to the official lane, a MAC to the legacy lane, each when its lane
	// is usable — only an id whose form nothing names falls back to the lane of the list the id came from.
	const caps = await self.capabilities();
	const unavailable = () =>
		noSurface("clients", "no client detail surface: neither the official Integration API nor the legacy controller API answered the probe");
	const lane = await laneForId("clients.list", caps.clients, id, {
		legacySession: hasLegacySession(caps, true),
		// The id's form picks the API (design Q22 (a), r3): the form's lane needs to know the official surface answered.
		officialSession: caps.official === true
	});
	// No lane named and no legacy login: refuse before any request.
	if (lane === null) throw unavailable();
	const { data } = await walkRead("clients.get", {
		// The legacy detail is addressed by the client's MAC.
		vars: { id: lane === "legacy" ? (normalizeMac(id) ?? id.trim()) : id },
		confine: { lane },
		unavailable
	});
	// The legacy detail answers the { meta, data } envelope — the leaf returns the row.
	return lane === "legacy" && Array.isArray(data) ? (data[0] ?? null) : data;
}
