/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/topology-default-lane.test.vitest.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-10T00:00:00-08:00 (1796889600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**

/**
 * @fileoverview Whether the probe found a legacy login: the one question the lane and route selection ask of a capability report.
 */

/**
 * Whether the report says a legacy session exists. `legacyLogin` answers when the report carries it (every probed report does). A
 * hand-built or older report without it (an injected one, a test's) falls back to the deprecated `endpointVersion`, which is set exactly
 * when the legacy login worked, so those reports keep the answer they always gave.
 * @param {{ legacyLogin?: boolean, endpointVersion?: string|null }|null|undefined} report the capability report
 * @param {boolean} [whenUnknown] the answer when the report carries neither field (callers differ: a missing `endpointVersion` was read as set by some, as unset by others)
 * @returns {boolean}
 */
export function hasLegacySession(report, whenUnknown = false) {
	if (typeof report?.legacyLogin === "boolean") return report.legacyLogin;
	const version = report?.endpointVersion;
	return version === undefined ? whenUnknown : version !== null;
}
