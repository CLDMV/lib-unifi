/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/network/facts.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T19:50:56-08:00 (1797133856)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview What a Network version can do (lib-unifi#63, step 4): the version bounds the library's checks ask for, as facts of the
 * Network drivers instead of numbers scattered over the probe and the lane picker. A fact is per application, not per API — Forward
 * Domain arrived in Network 9.0, whatever the API answers it on — and the fact alone is never enough: a caller still has to have read
 * the thing the fact decides about (the probe's static-DNS read, for one) before it asks.
 *
 * The version reading is unifi-cli's, kept exactly (`parseFloat`, S4): "7.4.187" -> 7.4, "9.0.180" -> 9, null -> NaN. The major-only
 * parse was a regression — 7.4-7.x are UniFi OS builds and must classify `unifi_os_v2` — and `"7.10.1"` reads as 7.1, below the 7.4
 * floor, which is unifi-cli's own quirk and stays until `endpointVersion` goes. The deprecated `endpointVersion` report field keeps
 * this reading and its RADIUS-sync guard untouched; nothing here reads or writes it.
 */

/** The Network version from which the controller runs UniFi OS (unifi-cli's endpoint-version rule). */
export const UNIFI_OS_SINCE = "7.4";

/** The Network version from which the console carries Forward Domain, on either API. */
export const FORWARD_DOMAIN_SINCE = "9.0";

/**
 * Parses a controller version into a comparable number the way unifi-cli does (`parseFloat(version)`).
 * @param {string|null} version
 * @returns {number} NaN when the version is unreadable
 */
export function versionNumber(version) {
	return Number.parseFloat(String(version ?? ""));
}

/**
 * unifi-cli's endpoint-version rule: Network 7.4 and later run UniFi OS.
 * @param {string|null} version
 * @returns {"unifi_os_v2"|"unifi_os_v1"}
 */
export function classifyEndpointVersion(version) {
	return versionNumber(version) >= versionNumber(UNIFI_OS_SINCE) ? "unifi_os_v2" : "unifi_os_v1";
}

/**
 * True when the Network application version is known to carry Forward Domain, whatever the API. An unreadable version never carries
 * it; whether the static-DNS store answered is the caller's check, not this fact's.
 * @param {string|null} version
 * @returns {boolean}
 */
export function hasForwardDomain(version) {
	return versionNumber(version) >= versionNumber(FORWARD_DOMAIN_SINCE);
}

/** First application version whose Integration API sets this address (null: none published). */
export const OFFICIAL_IP_SINCE = Object.freeze({ device: null, client: null });
