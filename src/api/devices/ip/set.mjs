/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/devices/ip/set.mjs
 *	@Date: 2026-12-09T17:31:09-08:00 (1796866269)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T18:30:04-08:00 (1797042604)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { self } from "@cldmv/slothlet/runtime";
import { ApiError, ValidationError } from "../../../lib/errors.mjs";
import { resolveWritableLane } from "../../../lib/ip-lane.mjs";
import { walkLegacyRows } from "../../../lib/crud.mjs";
import { readSetOptions, requireAddress, writeDeviceConfig } from "../../../lib/device-config.mjs";
import { canonicalIpv4 } from "../../../lib/ipv4.mjs";
import { normalizeMac } from "../../../lib/normalize/client.mjs";

/**
 * @fileoverview `devices.ip.set(device, ip, options)`: sets the fixed address of an ADOPTED device (an AP or switch; gateways are refused)
 * through the device's own config, `config_network` on `PUT api/s/{site}/rest/device/{id}`. This is an explicit capability, not the usual way
 * to fix a device's address: the usual way is a DHCP reservation in the controller (`clients.fixed.ip.set`, a `rest/user` reservation, which
 * `devices.ip.apply` writes by default for every kind), with the device itself staying on DHCP. Use this one when a device must hold a static address in its own config.
 *
 * The device (a MAC, any case, colons or dashes, or the `_id` of a `devices.list()` row) is read again from `stat/device`
 * before every write, and refused when it is not found (a 404-shaped `ApiError`), is not adopted
 * (`VALIDATION_DEVICE_NOT_ADOPTED`) or has no `config_network` block (`VALIDATION_DEVICE_NO_NETWORK_CONFIG`). The address
 * is repaired the way `clients.fixed.ip.set` repairs it (trimmed, leading zeros dropped: `192.0.2.050` is sent as `192.0.2.50`) and must then be
 * a dotted quad that is a usable host address under the netmask; what is not an IPv4 address after that (an octet over 255, a hostname, a number,
 * an empty string) is refused. The netmask, gateway and DNS options are not repaired. Nothing is derived: the payload is the device's
 * current `config_network` with `type: "static"`, `ip`, `netmask` and `gateway` set, and the netmask and gateway are the
 * options' or else the device's own; if neither has one the call is refused (`VALIDATION_DEVICE_NETMASK_REQUIRED`,
 * `VALIDATION_DEVICE_GATEWAY_REQUIRED`). The device's own values count only when its current block is `type: "static"`: the `ip`, `netmask`,
 * `gateway`, `dns1` and `dns2` left on a DHCP block are leftovers, not what the device uses, and are neither copied nor kept. The result must
 * carry a `dns1` (the caller's or the static block's own; `VALIDATION_DEVICE_DNS_REQUIRED`), because a device that finds the controller by
 * hostname cannot resolve it without DNS. Every other field (`dnssuffix`, `bonding_enabled`, ...) is kept as the device has it. The gateway
 * must be a host address in the same subnet and not the device's own address. A gateway-class device (`ugw`, `udm`, `uxg`, ...) is refused
 * with `DEVICE_GATEWAY_UNVERIFIED`: no source says what a gateway's own `config_network` controls (its LAN address comes from its network
 * config). `options.dryRun` must be a boolean; `options.via` is `"auto"` (default), `"official"` or `"legacy"`.
 *
 * This write has no real-controller capture yet (until the #1 recording): whether the controller accepts a PUT of only `config_network`
 * (the closest precedent is aiounifi, which reads the `stat/device` row, merges into a nested block and PUTs one top-level key, for `port_overrides` and
 * `outlet_overrides`; Art-of-WiFi documents the body as a partial device object), that it wants the whole block rather than the changed fields (the whole block
 * is sent, as go-unifi does with a whole device), which fields it requires for `type: "static"`, and what a device does that is provisioning or upgrading when it
 * is written (it is not refused here). A device is addressed by a MAC with separators (colons or dashes); a bare 12-hex MAC is not matched and answers as a
 * device that is not listed. Switching a device back to DHCP is not supported yet (an open part of #23).
 *
 * Legacy lane only: the Integration API has no device-config write, so the official-only lane answers `CAPABILITY_UNAVAILABLE`.
 * With `{ dryRun: true }` nothing with a side effect is sent: the device is still read, and the answer is the request it would send.
 * A transport error leaves the write state unknown and is never retried.
 *
 * @param {string} device the device's MAC, or its `_id`
 * @param {string} ip the IPv4 address to set
 * @param {{ netmask?: string, gateway?: string, dns1?: string, dns2?: string, dryRun?: boolean, via?: "auto"|"official"|"legacy" }} [options]
 * @returns {Promise<object>} `{ ok: true, capability: "legacy", mac, ip, id, write: "device-config", lane: "legacy", config, response }`, or the dry run
 *   `{ dryRun: true, capability: "legacy", request: { method, url, body }, mac, ip, id, write: "device-config", lane: "legacy" }`
 * @throws {ValidationError} VALIDATION_DEVICE_REQUIRED, VALIDATION_DEVICE_OPTIONS, VALIDATION_IP, VALIDATION_DEVICE_NETMASK, VALIDATION_DEVICE_GATEWAY,
 *   the `_REQUIRED` variants (including VALIDATION_DEVICE_DNS_REQUIRED), VALIDATION_VIA, VALIDATION_DEVICE_NOT_ADOPTED, VALIDATION_DEVICE_NO_NETWORK_CONFIG
 * @throws {ApiError} 404-shaped when no such device is listed; the controller's rejection of the write
 * @throws {CapabilityError} when the legacy path is unavailable (CAPABILITY_UNAVAILABLE, also for `via: "official"`), or DEVICE_GATEWAY_UNVERIFIED for a gateway-class device
 * @throws {TransportError} when a request failed in transit
 */
export default async function set(device, ip, options = {}) {
	if (typeof device !== "string" || device.trim() === "") {
		throw new ValidationError("VALIDATION_DEVICE_REQUIRED", "devices.ip.set needs the device's MAC or _id");
	}
	const read = readSetOptions(options);
	// A padded or zero-led address is repaired, as in clients.fixed.ip.set; what is still not an address after that is refused.
	const address = canonicalIpv4(ip) ?? ip;
	requireAddress(address, "the address");

	const lane = resolveWritableLane("device", await self.capabilities(), read.via);

	const mac = normalizeMac(device);
	const wanted = device.trim();
	const rows = (await walkLegacyRows("devices.list")).data;
	const row = (Array.isArray(rows) ? rows : []).find((entry) => (mac ? normalizeMac(entry?.mac) === mac : entry?._id === wanted));
	if (!row) throw new ApiError(404, null, `no device ${mac ?? wanted} is listed by the controller`);
	return writeDeviceConfig({ row, ip: address, options: read, dryRun: read.dryRun, lane });
}
