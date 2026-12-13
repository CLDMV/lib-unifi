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

import { createUsers } from "../../../lib/radius/ops.mjs";

/**
 * @fileoverview `radius.users.create(users, options)` — add RADIUS user accounts. The
 * legacy batch shape unifi-cli's radius-sync sends: an ARRAY of
 * `{ name, x_password, tunnel_type, tunnel_medium_type, vlan? }` rows (`batch_add`
 * on the UniFi OS surfaces, unifi-cli's lane; a single object is wrapped as `[obj]`
 * there). The standalone `legacy` surface's `rest/account` takes ONE object per
 * request, so a batch there is sent as one single-object POST per row, in order:
 * the answer lists a result per row, a failure partway throws a `BatchError`
 * naming the rows created before it (`{ index, name, _id }`; the console's answer
 * to each request sent rides the error's non-enumerable `answers`) and
 * the row that failed (the rest are not sent; when its `cause` is a
 * `TransportError` the failed row's state is unknown, so re-list before retrying), and a dry run answers every request it would send and sends nothing.
 * Legacy-only. Note: the RADIUS user's password is part of the change being
 * made, so a dry-run answer carries it — it is payload data, not a library
 * credential.
 *
 * The three collections are rows of the shared walk: the controller's surface and version pick the one tried first, and a 404 or 405 moves on to the next (a 400 or an error envelope is the controller's own answer: it surfaces as the error, `writeState: "not-applied"`, and nothing is sent to another collection). A 5xx or a timeout does not: it stops with `writeState: "unknown"` and nothing is retried. The answer
 * carries `row` (`{ id, reason }`) and `attempts`.
 * A batch walks on its first request only: once one request answers the rest go to that same collection, and a later failure is a
 * `BatchError` (with `writeState`), never a switch of collection.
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
	return createUsers(data, options);
}
