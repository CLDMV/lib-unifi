/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/detect.mjs
 *	@Date: 2026-12-09T13:30:36-08:00 (1796851836)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T21:24:18-08:00 (1796880258)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Opt-in controller address detection: a guess at where the
 * controller is on the local network, for a caller that has no `baseUrl` yet.
 * It never runs unless called, and `createUnifi` never calls it — an explicit
 * `baseUrl` always wins. Port of unifi-cli's `getDefaultController`
 * (lib/controller.mjs:45-67), with the CLI's failure behaviour replaced: no
 * silent `https://127.0.0.1` fallback, no `process.exit`, no console output —
 * every failure is a typed error. Other CLI behaviour not carried over: it took the
 * first non-internal IPv4 interface in whatever order it came (a link-local
 * address included), accepted any port and any gateway string (an IPv6 gateway became an
 * invalid URL), and threw a TypeError on an interface entry that was undefined.
 *
 * Two variants: the host's default IPv4 gateway (`source: "gateway"`), or the
 * `.1` address of the first non-internal IPv4 interface (`source: "interface"`).
 * Both are guesses: the gateway may be an ISP router, and `.1` assumes a /24.
 * `.1` is also the host's own address when the host is itself x.y.z.1. The caller must confirm
 * the answer before any credential goes to it (`identifyController` checks without one): `capabilities()` is not a safe
 * confirmation, it sends the API key or the login first.
 *
 * The OS readers are injectable (`options.gateway`, `options.networkInterfaces`)
 * so tests never read the real host. The default gateway reader is built in and
 * reads Linux's /proc/net/route; other platforms pass their own `gateway`.
 */

import { readFile as fsReadFile } from "node:fs/promises";
import { endianness as osEndianness, networkInterfaces as osNetworkInterfaces } from "node:os";
import { DetectError, ValidationError } from "./errors.mjs";
import { redactUserinfo } from "./redact.mjs";

const DEFAULT_PORT = 443;
const SOURCES = new Set(["gateway", "interface"]);
const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4 = new RegExp(`^${OCTET}\\.${OCTET}\\.${OCTET}\\.${OCTET}$`);

/**
 * True for a plain dotted-quad IPv4 address: four decimal octets, 0-255, no
 * leading zeros (an octal look-alike), no port, no whitespace.
 * @param {unknown} value
 * @returns {boolean}
 */
function isIPv4(value) {
	return typeof value === "string" && IPV4.test(value);
}

/**
 * True for an address that cannot be a controller or a LAN gateway: "this
 * network" (0.x), loopback (127/8), link-local (169.254/16), and everything from
 * 224.0.0.0 up (multicast, reserved, the 255.255.255.255 broadcast).
 * @param {string} address a validated IPv4 address
 * @returns {boolean}
 */
function isReserved(address) {
	const [first, second] = address.split(".").map(Number);
	return first === 0 || first === 127 || (first === 169 && second === 254) || first >= 224;
}

/**
 * Validates the port: an integer 1-65535, as a number or a plain digit string.
 * @param {unknown} port `undefined` selects 443
 * @returns {number}
 * @throws {ValidationError} DETECT_PORT_INVALID
 */
function normalizePort(port) {
	if (port === undefined) return DEFAULT_PORT;
	const value = typeof port === "string" && /^\d{1,5}$/.test(port) ? Number(port) : port;
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 65535) {
		throw new ValidationError("DETECT_PORT_INVALID", `port must be an integer from 1 to 65535: ${JSON.stringify(String(port))}`);
	}
	return value;
}

/**
 * Builds the https origin for an address and port; the default port is left out
 * (it is what a URL's origin is without one).
 * @param {string} address a validated IPv4 address
 * @param {number} port
 * @returns {string}
 */
function originFor(address, port) {
	return port === DEFAULT_PORT ? `https://${address}` : `https://${address}:${port}`;
}

/**
 * Reads the host's default IPv4 gateway from Linux's /proc/net/route: the row
 * with a zero destination and zero mask, the UP and GATEWAY flags set and a
 * non-zero gateway; with several, the lowest metric (the one the kernel
 * uses). The kernel prints the gateway in the host's byte order: reversed
 * (little-endian) hex on x86 and arm64, network order on a big-endian host.
 *
 * @param {{ platform?: string, endianness?: "LE" | "BE", readFile?: (path: string, encoding: string) => Promise<string> }} [options]
 *   all injectable for tests; the defaults are `process.platform`, `os.endianness()` and `fs.promises.readFile`
 * @returns {Promise<string|null>} the gateway as a dotted quad, or null when no default route exists
 * @throws {ValidationError} DETECT_ENDIANNESS_INVALID (anything but "LE" or "BE")
 * @throws {DetectError} DETECT_UNSUPPORTED_PLATFORM (not Linux: pass `gateway` to `detectController`),
 *   DETECT_READ_FAILED (the route table could not be read)
 */
export async function readDefaultGateway({ platform = process.platform, endianness = osEndianness(), readFile = fsReadFile } = {}) {
	if (endianness !== "LE" && endianness !== "BE") {
		throw new ValidationError("DETECT_ENDIANNESS_INVALID", `endianness must be "LE" or "BE": ${JSON.stringify(String(endianness))}`);
	}
	if (platform !== "linux") {
		throw new DetectError(
			"DETECT_UNSUPPORTED_PLATFORM",
			`no built-in default gateway reader for platform "${platform}" — pass a \`gateway\` reader to detectController`
		);
	}
	let text;
	try {
		text = await readFile("/proc/net/route", "utf8");
	} catch (cause) {
		throw new DetectError("DETECT_READ_FAILED", "could not read the route table /proc/net/route", { cause });
	}
	const RTF_UP = 0x1;
	const RTF_GATEWAY = 0x2;
	let best = null;
	for (const line of text.split("\n").slice(1)) {
		const cols = line.trim().split(/\s+/);
		if (cols.length < 8) continue;
		const [, destination, gateway, flags, , , metric, mask] = cols;
		if (!/^[0-9a-f]{8}$/i.test(gateway) || !/^[0-9a-f]{8}$/i.test(destination) || !/^[0-9a-f]{8}$/i.test(mask)) continue;
		if (parseInt(destination, 16) !== 0 || parseInt(mask, 16) !== 0) continue;
		const flagBits = parseInt(flags, 16);
		if (!(flagBits & RTF_UP) || !(flagBits & RTF_GATEWAY)) continue;
		const raw = parseInt(gateway, 16);
		if (raw === 0) continue;
		if (!/^\d+$/.test(metric)) continue;
		const rank = Number(metric);
		if (best === null || rank < best.rank) {
			best = {
				rank,
				address: (endianness === "BE"
					? [raw >>> 24, (raw >>> 16) & 0xff, (raw >>> 8) & 0xff, raw & 0xff]
					: [raw & 0xff, (raw >>> 8) & 0xff, (raw >>> 16) & 0xff, raw >>> 24]
				).join(".")
			};
		}
	}
	return best?.address ?? null;
}

/**
 * Finds the `.1` of the first usable interface in the reader's order: IPv4,
 * not internal, not a reserved address (loopback, link-local 169.254/16,
 * multicast and up), with a well-formed address. `.1` is the first three octets plus 1, which assumes a /24.
 * @param {Record<string, Array<object>|undefined>} table `os.networkInterfaces()` shape
 * @returns {string|null}
 */
function firstInterfaceGateway(table) {
	for (const entries of Object.values(table ?? {})) {
		if (!Array.isArray(entries)) continue;
		for (const entry of entries) {
			// Node ≥ 18.4 reports the family as "IPv4"; 18.0-18.3 reported the number 4.
			if (!entry || (entry.family !== "IPv4" && entry.family !== 4) || entry.internal) continue;
			if (!isIPv4(entry.address)) continue;
			if (isReserved(entry.address)) continue;
			const octets = entry.address.split(".");
			return `${octets[0]}.${octets[1]}.${octets[2]}.1`;
		}
	}
	return null;
}

/**
 * Guesses the controller's address on the local network. Opt-in and pure of
 * side effects beyond reading the host's routing table or interface list: it
 * sends no request and `createUnifi` never calls it. The answer is a guess: confirm it out of
 * band before any credential goes to it (`capabilities()` sends credentials; `identifyController` does not).
 *
 * @param {{
 *   source?: "gateway" | "interface",
 *   port?: number | string,
 *   gateway?: () => string | null | undefined | Promise<string | null | undefined>,
 *   networkInterfaces?: () => Record<string, Array<{ address: string, family: string | number, internal: boolean }> | undefined>,
 * }} [options]
 *   `source` — "gateway" (default): the default IPv4 gateway; "interface": the `.1` of the first
 *   non-internal IPv4 interface. `port` — 1-65535, default 443. `gateway` / `networkInterfaces` —
 *   the OS readers, injectable; the defaults read /proc/net/route (Linux only) and `os.networkInterfaces()`.
 * @returns {Promise<{ baseUrl: string, source: "gateway" | "interface" }>} `baseUrl` is the https
 *   origin to hand to `createUnifi` (the port is omitted when it is 443)
 * @throws {ValidationError} DETECT_PORT_INVALID, DETECT_SOURCE_INVALID, DETECT_READER_INVALID
 * @throws {DetectError} DETECT_NO_GATEWAY, DETECT_GATEWAY_INVALID, DETECT_NO_INTERFACE,
 *   DETECT_READ_FAILED, DETECT_UNSUPPORTED_PLATFORM
 *
 * @example
 * // The answer is a guess. Show it to the user and get a yes before any credential goes to it
 * // (`capabilities()` and every other leaf send the API key or the login), or hand createUnifi a
 * // `tls.spkiPins` that pins the controller's SPKI so a wrong host is refused.
 * const { baseUrl } = await detectController({ source: "gateway", port: 443 });
 * if (await userConfirms(baseUrl)) {
 *   const unifi = await createUnifi({ baseUrl, tls: { spkiPins }, credentials });
 * }
 */
export async function detectController(options = {}) {
	const { source = "gateway", port, gateway = readDefaultGateway, networkInterfaces = osNetworkInterfaces } = options ?? {};
	if (!SOURCES.has(source)) {
		throw new ValidationError("DETECT_SOURCE_INVALID", `source must be "gateway" or "interface": ${JSON.stringify(String(source))}`);
	}
	const normalizedPort = normalizePort(port);
	const reader = source === "gateway" ? gateway : networkInterfaces;
	if (typeof reader !== "function") {
		throw new ValidationError(
			"DETECT_READER_INVALID",
			`${source === "gateway" ? "gateway" : "networkInterfaces"} must be a function when given`
		);
	}

	if (source === "gateway") {
		let address;
		try {
			address = await reader();
		} catch (cause) {
			if (cause instanceof DetectError) throw cause;
			throw new DetectError("DETECT_READ_FAILED", "the default gateway reader failed", { cause });
		}
		if (address === null || address === undefined || address === "") {
			throw new DetectError("DETECT_NO_GATEWAY", "this host has no default IPv4 gateway");
		}
		if (!isIPv4(address) || isReserved(address)) {
			throw new DetectError(
				"DETECT_GATEWAY_INVALID",
				`the default gateway is not a usable IPv4 address: ${JSON.stringify(redactUserinfo(address))}`
			);
		}
		return { baseUrl: originFor(address, normalizedPort), source };
	}

	let table;
	try {
		table = await reader();
	} catch (cause) {
		if (cause instanceof DetectError) throw cause;
		throw new DetectError("DETECT_READ_FAILED", "the network interface reader failed", { cause });
	}
	const address = firstInterfaceGateway(table);
	if (address === null) {
		throw new DetectError("DETECT_NO_INTERFACE", "no non-internal IPv4 interface found on this host");
	}
	return { baseUrl: originFor(address, normalizedPort), source };
}
