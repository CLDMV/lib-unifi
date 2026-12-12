/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/device-config.mjs
 *	@Date: 2026-12-09T17:31:09-08:00 (1796866269)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T08:08:47-08:00 (1796918927)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The pure part of `devices.ip.set`: checks an address, a netmask and the options, and builds the
 * `config_network` object a device is written with. Nothing here reads or writes the controller.
 *
 * `config_network` is the block of a device's own config (`stat/device` row, `rest/device/{id}`) that holds how the
 * device gets its address: `{ type: "dhcp" | "static", ip, netmask, gateway, dns1, dns2, dnssuffix, bonding_enabled }`
 * (field list from the go-unifi `Device` schema). The write keeps every field the caller did not set as the device has it.
 */

import { CapabilityError, ValidationError } from "./errors.mjs";
import { legacyOnly, walkWrite } from "./crud.mjs";
import { classifyDevice } from "./devices/classify.mjs";
import { readVia } from "./ip-lane.mjs";
import { normalizeMac } from "./normalize/client.mjs";

/** A canonical dotted quad: no leading zeros, no whitespace. */
const CANONICAL_IPV4 = /^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/;
const OPTION_KEYS = new Set(["netmask", "gateway", "dns1", "dns2", "dryRun", "via"]);
const LEFTOVERS = ["ip", "netmask", "gateway", "dns1", "dns2"];

/**
 * Turns a canonical IPv4 string into an unsigned 32-bit number.
 * @param {unknown} value
 * @returns {number|null} null when it is not a canonical dotted quad (leading zeros and padding are refused, not repaired)
 */
export function ipv4ToNumber(value) {
	if (typeof value !== "string" || !CANONICAL_IPV4.test(value)) return null;
	const octets = value.split(".").map(Number);
	if (octets.some((octet) => octet > 255)) return null;
	return octets.reduce((sum, octet) => sum * 256 + octet, 0);
}

/**
 * Checks a canonical IPv4 address.
 * @param {unknown} value
 * @param {string} what the field's name, for the message
 * @returns {number} the address as a number
 * @throws {ValidationError} VALIDATION_IP
 */
export function requireAddress(value, what) {
	const number = ipv4ToNumber(value);
	if (number === null) {
		throw new ValidationError(
			"VALIDATION_IP",
			what === "the address"
				? `devices.ip.set needs the address as an IPv4 address (dotted quad), got ${JSON.stringify(value)}`
				: `devices.ip.set needs ${what} as a canonical IPv4 address (dotted quad, no leading zeros, no spaces), got ${JSON.stringify(value)}`
		);
	}
	return number;
}

/**
 * Checks a netmask: four canonical octets forming a contiguous mask, /1 to /30.
 * @param {unknown} value
 * @returns {number} the mask as a number
 * @throws {ValidationError} VALIDATION_DEVICE_NETMASK
 */
export function requireNetmask(value) {
	const number = ipv4ToNumber(value);
	const host = number === null ? null : (~number >>> 0) + 1;
	// A contiguous mask leaves a power-of-two host space; /31 and /32 (1 or 2 addresses) have no gateway and host in them.
	if (number === null || host < 4 || (host & (host - 1)) !== 0 || host > 2 ** 31) {
		throw new ValidationError(
			"VALIDATION_DEVICE_NETMASK",
			`devices.ip.set needs a contiguous IPv4 netmask from /1 to /30, got ${JSON.stringify(value)}`
		);
	}
	return number;
}

/**
 * Reads the options once.
 * @param {unknown} options
 * @returns {{ netmask?: string, gateway?: string, dns1?: string, dns2?: string, dryRun: boolean, via: "auto"|"official"|"legacy" }}
 * @throws {ValidationError} VALIDATION_DEVICE_OPTIONS (also for a `dryRun` that is neither undefined nor a boolean), VALIDATION_VIA
 */
export function readSetOptions(options) {
	const given = options ?? {};
	if (typeof given !== "object" || Array.isArray(given)) {
		throw new ValidationError("VALIDATION_DEVICE_OPTIONS", "devices.ip.set options must be an object");
	}
	for (const key of Object.keys(given)) {
		if (!OPTION_KEYS.has(key)) {
			throw new ValidationError("VALIDATION_DEVICE_OPTIONS", `devices.ip.set options: ${key} is not a known option`);
		}
	}
	const { netmask, gateway, dns1, dns2, dryRun } = given;
	// A truthy string or number must never be read as "not a dry run" (or the other way): refuse anything but a boolean.
	if (dryRun !== undefined && typeof dryRun !== "boolean") {
		throw new ValidationError("VALIDATION_DEVICE_OPTIONS", "devices.ip.set options: dryRun must be a boolean");
	}
	return { netmask, gateway, dns1, dns2, dryRun: dryRun === true, via: readVia(given.via) };
}

/**
 * Builds the `config_network` a device is written with. Nothing is derived. The netmask and gateway are the options' or,
 * only when the device's current block is `type: "static"`, the block's own; a DHCP (or type-less) block's `ip`, `netmask`,
 * `gateway`, `dns1` and `dns2` are leftovers of an earlier setup, not what the device is using, so they are neither copied
 * nor kept. The block must end with a `dns1` (the caller's or the static block's own): a device whose inform URL is a
 * hostname cannot resolve the controller without DNS after it reprovisions. Every other field of the current block
 * (`dnssuffix`, `bonding_enabled`, ...) is kept as the device has it.
 * @param {{ current: object, ip: string, options: ReturnType<typeof readSetOptions> }} input
 * @returns {object} the new `config_network`
 * @throws {ValidationError} VALIDATION_IP, VALIDATION_DEVICE_NETMASK(_REQUIRED), VALIDATION_DEVICE_GATEWAY(_REQUIRED), VALIDATION_DEVICE_DNS_REQUIRED
 */
export function buildConfigNetwork({ current, ip, options }) {
	const address = requireAddress(ip, "the address");
	const isStatic = current.type === "static";
	const base = isStatic ? { ...current } : Object.fromEntries(Object.entries(current).filter(([key]) => !LEFTOVERS.includes(key)));
	const missing = (value) => value === undefined || value === null || value === "";
	const netmaskText = options.netmask ?? base.netmask;
	if (missing(netmaskText)) {
		throw new ValidationError(
			"VALIDATION_DEVICE_NETMASK_REQUIRED",
			"no netmask was given and the device is not on a static config_network that has one; devices.ip.set does not derive one"
		);
	}
	const mask = requireNetmask(netmaskText);
	const gatewayText = options.gateway ?? base.gateway;
	if (missing(gatewayText)) {
		throw new ValidationError(
			"VALIDATION_DEVICE_GATEWAY_REQUIRED",
			"no gateway was given and the device is not on a static config_network that has one; devices.ip.set does not derive one"
		);
	}
	const gateway = requireAddress(gatewayText, "the gateway");
	const dns = {};
	for (const key of ["dns1", "dns2"]) {
		if (options[key] !== undefined) {
			requireAddress(options[key], key);
			dns[key] = options[key];
		}
	}
	const network = (address & mask) >>> 0;
	const broadcast = (network | (~mask >>> 0)) >>> 0;
	if (address === network || address === broadcast || ((address >>> 24) & 0xff) === 127 || address >>> 24 > 223 || address >>> 24 === 0) {
		throw new ValidationError("VALIDATION_IP", `devices.ip.set: ${ip} is not a usable host address under the netmask ${netmaskText}`);
	}
	// The gateway must be a host address of the same subnet and never the device's own address (that is the router's address
	// when the caller picks it, or a device routing to itself).
	if ((gateway & mask) >>> 0 !== network || gateway === network || gateway === broadcast || gateway === address) {
		throw new ValidationError(
			"VALIDATION_DEVICE_GATEWAY",
			`devices.ip.set: the gateway ${gatewayText} is not a host address in the same subnet as ${ip} under ${netmaskText}, or is the address itself`
		);
	}
	if (missing(dns.dns1 ?? base.dns1)) {
		throw new ValidationError(
			"VALIDATION_DEVICE_DNS_REQUIRED",
			"the new static config_network would have no dns1; give options.dns1 (a device that finds the controller by hostname cannot resolve it without DNS)"
		);
	}
	return { ...base, type: "static", ip, netmask: netmaskText, gateway: gatewayText, ...dns };
}

/** The row `devices.ip.apply` pins its device-config writes to: a plan's ids and diff were computed against `stat/device`, so an apply never walks to another route. */
export const DEVICE_CONFIG_ROW = "devices.config.update@legacy:rest-device-id";

/**
 * Writes (or, with `dryRun`, plans) one adopted device's address through its own `config_network`: the checks every caller
 * shares (adopted, not a gateway, has a `config_network`), the merged block, and the `rest/device/{id}` write. Each refusal
 * carries a `reason` (`not-adopted`, `gateway-unverified`, `no-config-network`, and with `complete` `not-static`, `config-incomplete`, `target-off-subnet`) and `refused: true` next to its code, so a batch can report it.
 * @param {{ row: object, ip: string, options?: ReturnType<typeof readSetOptions>|object, dryRun: boolean, lane: string, complete?: boolean, pinned?: boolean }} input `pinned` (an apply) keeps the write on `DEVICE_CONFIG_ROW`; `row` is a `stat/device` row; `complete` (a batch) also refuses a block that is not static, or lacks a netmask, gateway or dns1, with reason `not-static` / `config-incomplete`
 * @returns {Promise<object>} `{ ok: true, capability, mac, ip, id, write: "device-config", lane, config, response }`, or the dry run `{ dryRun: true, capability, request, mac, ip, id, write, lane }`
 * @throws {ValidationError} VALIDATION_DEVICE_NOT_ADOPTED, VALIDATION_DEVICE_NO_NETWORK_CONFIG and the build errors
 * @throws {CapabilityError} DEVICE_GATEWAY_UNVERIFIED
 */
export async function writeDeviceConfig({ row, ip, options = {}, dryRun, lane, complete = false, pinned = false }) {
	const label = normalizeMac(row.mac) ?? row._id;
	const refuse = (error, reason) => Object.assign(error, { reason, refused: true });
	if (row.adopted === false) {
		throw refuse(
			new ValidationError("VALIDATION_DEVICE_NOT_ADOPTED", `the device ${label} is not adopted; its address is set after adoption`),
			"not-adopted"
		);
	}
	if (classifyDevice(row).kind === "gateway") {
		throw refuse(
			new CapabilityError(
				"DEVICE_GATEWAY_UNVERIFIED",
				`the device ${label} is a gateway: no source says what its own config_network controls (its LAN address comes from its network config), so its config_network is not written`,
				{
					capability: "devices.config",
					hint: "set a gateway's LAN address on its network (networks.update); the config_network write has no real-controller capture yet"
				}
			),
			"gateway-unverified"
		);
	}
	const current = row.config_network;
	if (!current || typeof current !== "object" || Array.isArray(current)) {
		throw refuse(
			new ValidationError(
				"VALIDATION_DEVICE_NO_NETWORK_CONFIG",
				`the device ${label} carries no config_network, so it has no device-config address to set`
			),
			"no-config-network"
		);
	}
	if (complete) {
		// A batch carries no per-call netmask, gateway or DNS, so it serves only a block that is already static and complete.
		if (current.type !== "static") {
			throw refuse(
				new ValidationError(
					"DEVICE_CONFIG_UNSERVABLE",
					`the device ${label} is not on a static config_network; convert it with devices.ip.set and an explicit netmask, gateway and dns1`
				),
				"not-static"
			);
		}
		const lacks = ["netmask", "gateway", "dns1"].filter(
			(key) => current[key] === undefined || current[key] === null || current[key] === ""
		);
		if (lacks.length > 0) {
			throw refuse(
				new ValidationError(
					"DEVICE_CONFIG_UNSERVABLE",
					`the device ${label} has a static config_network with no ${lacks.join(", ")}; set it with devices.ip.set and an explicit value`
				),
				"config-incomplete"
			);
		}
	}
	let config;
	try {
		config = buildConfigNetwork({ current, ip, options });
	} catch (error) {
		// In a batch the block's own netmask and gateway are all there is, so a target they cannot take (off its subnet, or the gateway or network
		// address) is something this write cannot serve, not a failure of a write: refused with a reason, nothing sent.
		if (complete && (error.code === "VALIDATION_IP" || error.code === "VALIDATION_DEVICE_GATEWAY"))
			throw refuse(error, "target-off-subnet");
		throw error;
	}
	// The device config is a legacy `rest/device/{id}` write with one row: the walk sends it (or, on a dry run, plans it) in the legacy lane.
	const done = await walkWrite(
		"devices.config.update",
		{
			vars: { id: row._id },
			input: { config_network: config },
			confine: { lane: "legacy" },
			...(pinned ? { pin: DEVICE_CONFIG_ROW } : {}),
			unavailable: (report) => legacyOnly("devices.config", report)
		},
		{ dryRun }
	);
	const identity = { mac: normalizeMac(row.mac), ip, id: row._id, write: "device-config", lane };
	return dryRun ? { ...done, ...identity } : { ...done, ...identity, config };
}
