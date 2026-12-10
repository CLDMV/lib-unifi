/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/normalize/fixed-ip.mjs
 *	@Date: 2026-12-10T02:53:56-08:00 (1796900036)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T02:53:56-08:00 (1796900036)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { ValidationError } from "../errors.mjs";

/** The payload forms of the fixed-IP write (`rest/user/{id}`), in the order they are tried. */
export const FIXED_IP_FORMS = Object.freeze(["with-network-id", "without-network-id"]);

/**
 * Builds the body of one payload form of the fixed-IP write (#15, #34). `with-network-id` carries the record's `network_id` (both
 * reference clients, Art-of-WiFi and go-unifi, send it); `without-network-id` is the original payload.
 * @param {{ ip: string, networkId: string|null }} input
 * @param {string|null} form one of `FIXED_IP_FORMS`
 * @returns {{ fixed_ip: string, use_fixedip: true, network_id?: string }}
 * @throws {ValidationError} VALIDATION_BODY for an unknown form, or `with-network-id` with no `network_id`
 */
export function fixedIpBody({ ip, networkId }, form) {
	const body = { fixed_ip: ip, use_fixedip: true };
	if (form === "without-network-id") return body;
	if (form === "with-network-id" && typeof networkId === "string") return { ...body, network_id: networkId };
	throw new ValidationError("VALIDATION_BODY", `the fixed-IP write has no ${JSON.stringify(form)} form for this record`);
}
