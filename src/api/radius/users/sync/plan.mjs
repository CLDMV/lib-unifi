/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/radius/users/sync/plan.mjs
 *	@Date: 2026-12-09T15:27:07-08:00 (1796858827)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T15:27:27-08:00 (1796858847)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { self } from "@cldmv/slothlet/runtime";
import { listUsers } from "../../../../lib/radius/ops.mjs";
import { ValidationError } from "../../../../lib/errors.mjs";
import { buildSyncPlan, readDesired, readSyncOptions } from "../../../../lib/radius/sync.mjs";

/**
 * @fileoverview `radius.users.sync.plan(users, options)` — the read side of the RADIUS user sync (a port of
 * unifi-cli's radius-sync without its CSV parsing, its output, its exits or its writes). It reads the site's RADIUS
 * users (`radius.users.list()`, legacy-only), matches the desired users to them by exact name and returns what a
 * sync would do. It writes nothing; hand the result and the same `users` array to `radius.users.sync.apply`.
 *
 * `users` is the desired list: `{ name, password, vlan?, tunnelType?, tunnelMediumType? }` per user. The name must be
 * non-empty without spaces or quotes (the controller's account schema), the password a non-empty string, `vlan` an
 * integer 2-4009, `tunnelType` 1-13 and `tunnelMediumType` 1-15 (the sets the controller schema and the community
 * clients document). The two tunnel values are set together or not at all, and a `vlan` needs both (a VLAN is assigned
 * with Tunnel-Type 13 and Tunnel-Medium-Type 6; the library does not default them, pass them per user or in
 * `options.defaults`). An attribute a user leaves out takes `options.defaults`, else it is not managed (the controller's value stays); an explicit `null` is also not managed and does not take the default.
 * Names are compared without regard to case inside the list (two names that differ only by case are refused).
 *
 * Each entry is `{ name, id, action, reason, changes, passwordChanged, current, desired }`:
 * - `create` (reason `missing`): no row has the name;
 * - `update` (reason `changed`): `changes` lists what differs, of `password`, `vlan`, `tunnelType`, `tunnelMediumType`;
 * - `unchanged` (reason `same`);
 * - `delete` (reason `not-desired`): a row the list does not name, only when `options.prune` is true;
 * - `extra` (reason `not-desired`): the same row with prune off. It is reported and left alone;
 * - `skip`, never written (and never deleted): `duplicate-existing` (two rows hold the name), `no-id` (the row has no `_id`)
 *   `name-invalid` (the row's name breaks the name rule, so it can never be a wanted name; reported once per name) and `name-case-differs` (a row has the name in another case; whether the controller treats those as one user is
 *   unverified, so nothing is created or changed).
 * The password is never in the plan. `passwordChanged` is `true` or `false` when the row carries `x_password`, and
 * `"unknown"` when it does not (no source documents whether the controller lists it): then nothing is guessed and `plan.passwordsKnown`
 * is false. An update always sends the password, so an `update` of such a row lists `password` in `changes`; the entry stays `unchanged` only when
 * nothing else differs. `options.rewriteUnknownPasswords: true` plans an `update` that writes the password for every such row.
 * @param {{ name: string, password: string, vlan?: number, tunnelType?: number, tunnelMediumType?: number }[]} users the desired users
 * @param {{ prune?: boolean, defaults?: { vlan?: number, tunnelType?: number, tunnelMediumType?: number }, rewriteUnknownPasswords?: boolean }} [options]
 *   `prune` plans deletes for rows not in `users` (refused when `users` is empty); no default for `defaults`
 * @returns {Promise<{ version: 1, endpointVersion: string|null, family: string, prune: boolean, passwordsKnown: boolean, entries: object[], summary: object }>}
 * @throws {ValidationError} VALIDATION_SYNC_INPUT or VALIDATION_SYNC_OPTIONS
 * @throws {CapabilityError} when the legacy path is unavailable
 * @throws {TransportError} TRANSPORT_BODY_UNPARSEABLE when the user list answers with something that is not a list, or with a list in which a row is not an object with a `name` string (nothing is planned)
 */
export default async function plan(users, options = {}) {
	const read = readSyncOptions(options);
	const desired = readDesired(users, read.defaults);
	if (read.prune && desired.length === 0) {
		throw new ValidationError(
			"VALIDATION_SYNC_INPUT",
			"radius.users.sync: prune with no desired users would delete every user; pass the users to keep"
		);
	}
	// The read goes through the shared walk and names the collection that answered: the plan is only good for that collection.
	const { data: rows, family } = await listUsers({ withRow: true, strict: true });
	const caps = await self.capabilities();
	return buildSyncPlan({
		desired,
		rows: Array.isArray(rows) ? rows : [],
		options: read,
		endpointVersion: caps.endpointVersion ?? null,
		family
	});
}
