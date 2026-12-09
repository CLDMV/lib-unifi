/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/radius/users/create.mjs
 *	@Date: 2026-11-28T04:46:07-08:00 (1795869967)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T04:56:05-08:00 (1795870565)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { legacyWrite, requireLegacy } from "../../../lib/crud.mjs";
import { radiusUserCreateBodies } from "../../../lib/normalize/radius.mjs";
import { BatchError } from "../../../lib/errors.mjs";

/**
 * @fileoverview `radius.users.create(users, options)` — add RADIUS user accounts. The
 * legacy batch shape unifi-cli's radius-sync sends: an ARRAY of
 * `{ name, x_password, tunnel_type, tunnel_medium_type, vlan? }` rows (`batch_add`
 * on the UniFi OS surfaces, unifi-cli's lane; a single object is wrapped as `[obj]`
 * there). The standalone `legacy` surface's `rest/account` takes ONE object per
 * request, so a batch there is sent as one single-object POST per row, in order:
 * the answer lists a result per row, a failure partway throws a `BatchError`
 * naming the rows created before it (`{ index, name, _id }`, no raw answers) and
 * the row that failed (the rest are not sent; when its `cause` is a
 * `TransportError` the failed row's state is unknown, so re-list before retrying), and a dry run answers every request it would send and sends nothing.
 * Legacy-only. Note: the RADIUS user's password is part of the change being
 * made, so a dry-run answer carries it — it is payload data, not a library
 * credential.
 *
 * @param {object|object[]} data the change, in the legacy controller's own field names
 * @param {{ dryRun?: boolean }} [options]
 * @returns {Promise<object>} `{ ok: true, capability: "legacy", response }`; on the
 *   standalone surface with several rows `{ ok: true, capability: "legacy", results:
 *   [{ index, response }] }`. Dry run: `{ dryRun: true, capability: "legacy", request:
 *   { method, url, body } }`, or `requests: [{ method, url, body }]` for several rows
 * @throws {ValidationError} on no rows or a row that is not an object
 * @throws {BatchError} when a row after the first fails on the standalone surface
 * @throws {CapabilityError} when the legacy path is unavailable
 */
export default async function run(data, options = {}) {
	const caps = await requireLegacy("radius.users");
	const bodies = radiusUserCreateBodies(data, caps.endpointVersion);
	if (bodies.length === 1) return legacyWrite("radius.users.create", { data: bodies[0] }, options);

	// dryRun is snapshotted once (same getter-flip class as the other writes).
	const dryRun = options?.dryRun === true;
	if (dryRun) {
		const requests = [];
		for (const body of bodies) requests.push((await legacyWrite("radius.users.create", { data: body }, { dryRun: true })).request);
		return { dryRun: true, capability: "legacy", requests };
	}
	const results = [];
	for (let index = 0; index < bodies.length; index++) {
		try {
			const sent = await legacyWrite("radius.users.create", { data: bodies[index] }, { dryRun: false });
			results.push({ index, name: bodies[index].name ?? null, _id: sent.response?.data?.[0]?._id ?? null, response: sent.response });
		} catch (err) {
			if (index === 0) throw err;
			throw new BatchError(
				`RADIUS create stopped at row ${index + 1} of ${bodies.length} (${err?.message ?? err}); created before it: ${results.map((entry) => entry.name ?? `#${entry.index + 1}`).join(", ")}`,
				{
					// No raw answers on the error: a created row's answer echoes its x_password.
					created: results.map(({ index: at, name, _id }) => ({ index: at, name, _id })),
					failedIndex: index,
					total: bodies.length,
					cause: err
				}
			);
		}
	}
	return { ok: true, capability: "legacy", results: results.map(({ index, response }) => ({ index, response })) };
}
