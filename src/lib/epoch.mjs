/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/epoch.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:00:00-08:00 (1796889600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The session epoch token the row cache is keyed to, as the instance reads it right now: the instance-level epoch
 * (`session.mjs`, bumped by a refresh) joined with the legacy closure's login epoch (bumped on every login and `clearAll`), read from the
 * closure's non-secret `session.meta`. Reading it sends nothing.
 */

import { context } from "@cldmv/slothlet/runtime";
import { transportsFor } from "#registry";
import { epochToken } from "./session.mjs";

/**
 * The legacy closure's login epoch, or null when it cannot be read (no registered transports, or a shut-down instance).
 * @returns {Promise<number|null>}
 */
export async function loginEpoch() {
	try {
		const entry = transportsFor(context.unifi?.handle);
		const meta = await entry?.call("session.meta", { table: "legacy" });
		return Number.isInteger(meta?.epoch) ? meta.epoch : null;
	} catch {
		return null;
	}
}

/**
 * The token the row cache is keyed to right now.
 * @returns {Promise<string>}
 */
export async function currentEpochToken() {
	return epochToken(await loginEpoch());
}
