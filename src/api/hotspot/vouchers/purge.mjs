/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/hotspot/vouchers/purge.mjs
 *	@Date: 2026-11-28T09:10:00-08:00 (1795885800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T13:57:52-08:00 (1795903072)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { ValidationError } from "../../../lib/errors.mjs";
import { officialOnlyWrite } from "../../../lib/crud.mjs";

/**
 * @fileoverview `hotspot.vouchers.purge([options])` — the collection DELETE:
 * removes EVERY voucher on the site and answers how many were deleted. It
 * lives on its own leaf so the bulk action is always an explicit call —
 * `hotspot.vouchers.delete(id)` requires an id and can never turn into a
 * delete-all through a falsy one (review M-B). Official-only.
 *
 * The confirm gate (review M-D): a real delete-all runs ONLY on exactly
 * `{ confirm: true }` — no other key may ride along, and `confirm` must be
 * the boolean true, not a truthy value. A dry run (`{ dryRun: true }`, with
 * or without the confirm) sends nothing and needs no confirm.
 *
 * @param {{ confirm?: true, dryRun?: boolean }} [options]
 * @returns {Promise<object>} `{ ok: true, capability: "official", response, row, attempts }`, or the
 *   dry-run description — a dry run sends nothing
 * @throws {ValidationError} `VALIDATION_CONFIRM` when the options are not an
 *   explicit `{ confirm: true }` (a dry run excepted)
 * @throws {CapabilityError} when the official surface is unavailable
 */
export default async function run(options = {}) {
	const o = options ?? {};
	const isArgs = o !== null && typeof o === "object" && !Array.isArray(o);
	// Own values, snapshotted ONCE (review S-2): `confirm` read through the
	// prototype (Object.create({ confirm: true })) is not a real confirm, and a
	// getter that flips between reads must not answer dry to the gate and real
	// to the send.
	const confirm = isArgs && Object.hasOwn(o, "confirm") && o.confirm === true;
	const dryRun = isArgs && Object.hasOwn(o, "dryRun") && o.dryRun === true;
	const keys = isArgs ? Object.keys(o) : null;
	const shapeOk = keys !== null && keys.every((key) => key === "confirm" || key === "dryRun") && (confirm || dryRun);
	if (!shapeOk) {
		throw new ValidationError(
			"VALIDATION_CONFIRM",
			"hotspot.vouchers.purge deletes EVERY voucher on the site — it runs only on exactly { confirm: true }"
		);
	}
	// The snapshot rides down as plain values — the write path re-reads nothing
	// of the caller's object.
	return officialOnlyWrite("hotspot.vouchers.purge", {}, { confirm, dryRun });
}
