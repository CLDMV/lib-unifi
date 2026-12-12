/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/ipv4.mjs
 *	@Date: 2026-12-11T00:00:00-08:00 (1796976000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T18:30:12-08:00 (1797042612)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The one IPv4 reader. Every address in the library is repaired, then validated, by `parseIpv4`: the value is trimmed
 * (`String.prototype.trim`: any whitespace or line terminator at either end goes), must have exactly four parts of one to three decimal
 * digits each, and every part is 0-255. A leading zero never makes an octet octal (`010` is 10). Everything else here is built on it, so no site carries its own pattern.
 */

/**
 * Reads an IPv4 address.
 * @param {unknown} value only a string can be an address; a number, a hostname, an empty string and an IPv6 literal are not
 * @returns {{ text: string, number: number }|null} the canonical dotted text (no padding, no leading zeros) and the unsigned 32-bit
 *   value, or null when the value is not an IPv4 address
 */
export function parseIpv4(value) {
	if (typeof value !== "string") return null;
	const parts = value.trim().split(".");
	if (parts.length !== 4) return null;
	const octets = [];
	for (const part of parts) {
		if (!/^\d{1,3}$/.test(part)) return null;
		const octet = Number(part);
		if (octet > 255) return null;
		octets.push(octet);
	}
	return { text: octets.join("."), number: octets.reduce((total, octet) => total * 256 + octet, 0) };
}

/**
 * True when the value is an IPv4 address after trimming.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isIpv4(value) {
	return parseIpv4(value) !== null;
}

/**
 * An IPv4 address in canonical dotted form (no spaces, no leading zeros), or null when it is not an IPv4 address.
 * What a leaf sends is this form, never the string as typed: leading zeros read as octal in some parsers.
 * @param {unknown} value
 * @returns {string|null}
 */
export function canonicalIpv4(value) {
	return parseIpv4(value)?.text ?? null;
}

/**
 * The repaired form of a value: canonical when it is an IPv4 address, otherwise exactly as it came.
 * Every IPv4 a normalizer returns goes through this, so a value that is not an address is never turned into null.
 * @param {unknown} value
 * @returns {unknown}
 */
export function repairedIpv4(value) {
	return canonicalIpv4(value) ?? value;
}

/**
 * An IPv4 address as an unsigned 32-bit number.
 * @param {unknown} value
 * @returns {number|null} null when it is not an IPv4 address
 */
export function ipv4ToNumber(value) {
	return parseIpv4(value)?.number ?? null;
}

/**
 * Converts a dotted-decimal netmask to a CIDR prefix length.
 * @param {unknown} mask e.g. "255.255.255.0"; surrounding whitespace is ignored
 * @returns {number|null} null when it is not an IPv4 address or the mask is not contiguous (255.0.255.0)
 */
export function netmaskToPrefix(mask) {
	const number = ipv4ToNumber(mask);
	if (number === null) return null;
	// A contiguous mask is ones then zeros: its inverse is 2^k - 1.
	const inverse = ~number >>> 0;
	if ((inverse & (inverse + 1)) !== 0) return null;
	let prefix = 0;
	for (let bits = number; bits !== 0; bits = (bits << 1) >>> 0) prefix += 1;
	return prefix;
}

/**
 * Masks the host bits off an IPv4 address.
 * @param {number} host the address as an unsigned 32-bit number
 * @param {number} prefix 0-32
 * @returns {{ network: number, mask: number }} the network address and the netmask, both unsigned 32-bit numbers
 */
export function networkOf(host, prefix) {
	const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
	return { network: (host & mask) >>> 0, mask };
}

/**
 * Builds the network-form CIDR (network address plus prefix, host bits masked) for a host address and a prefix length.
 * @param {unknown} host an IPv4 address (padding and leading zeros are repaired)
 * @param {unknown} prefix an integer 0-32
 * @returns {{ host: string, cidr: string }|null} the host in canonical dotted form and `network/prefix`, or null when the host is not
 *   an IPv4 address or the prefix is not an integer 0-32
 */
export function cidrOf(host, prefix) {
	if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
	const parsed = parseIpv4(host);
	if (!parsed) return null;
	const { network } = networkOf(parsed.number, prefix);
	const dotted = [network >>> 24, (network >>> 16) & 255, (network >>> 8) & 255, network & 255].join(".");
	return { host: parsed.text, cidr: `${dotted}/${prefix}` };
}

/**
 * Reads the leading octets of an address, as a topology rule gives them (`"198.51"` for two).
 * @param {unknown} text the octets joined by dots, one to three decimal digits each, 0-255; surrounding whitespace is ignored
 * @param {number} count how many octets there must be
 * @returns {number[]|null} the octets, or null when there are not exactly `count` valid ones
 */
export function prefixOctets(text, count) {
	if (typeof text !== "string") return null;
	const parts = text.trim().split(".");
	if (parts.length !== count) return null;
	const octets = [];
	for (const part of parts) {
		if (!/^\d{1,3}$/.test(part)) return null;
		const octet = Number(part);
		if (octet > 255) return null;
		octets.push(octet);
	}
	return octets;
}
