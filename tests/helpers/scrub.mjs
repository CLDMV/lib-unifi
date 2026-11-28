/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/helpers/scrub.mjs
 *	@Date: 2026-11-28T04:52:37-08:00 (1795870357)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T04:56:08-08:00 (1795870568)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The recorder's scrubber (PLAN §6.2, "Fixtures"). Everything the
 * fixture recorder writes goes through `scrub()`: MAC addresses, IPv4 and IPv6
 * addresses, UUID and 24-hex ids, tokens/cookies/secrets (passphrase and psk
 * included), numeric values under code/id/secret keys, and the name-bearing
 * string fields (hostnames, site/device/client names, domains, users) are
 * replaced with documentation-range stand-ins (RFC 5737 IPv4s, 2001:db8::/32
 * IPv6s, 00:00:5e:00:53:xx MACs, patterned ids, example.com names). Domains
 * survive only when they are RFC 2606 reserved names (example.com/net/org,
 * .test, .example, .invalid, .localhost). Replacement is consistent within one
 * run — the same source value always maps to the same stand-in, so a fixture
 * keeps its internal references.
 *
 * The scrubber is a pure function with no I/O; tests/recorder.test.vitest.mjs
 * asserts its behaviour on synthetic input.
 */

/** Keys whose string values carry names/labels worth scrubbing (substring match). */
const NAME_KEYS = /(name|hostname|user|email|comment|note|ssid|location|desc|domain|key)/i;

/** Keys whose string values are tokens or secrets (substring match). */
const SECRET_KEYS = /(token|cookie|csrf|secret|password|passwd|passphrase|psk|api[-_]?key|authorization|session)/i;

/**
 * Keys whose NUMERIC values are still secret-ish — voucher codes, numeric ids,
 * numeric secrets (word-boundary-ish: "voucher_code" and "code" match,
 * "count", "portIdx" and "width" do not).
 */
const NUMERIC_SECRET_KEYS = /(^|[^a-z])(code|id|secret)([^a-z]|$)/i;

/** Documentation MAC prefix (00:00:5e:00:53:xx — RFC 7042's documentation range). */
const DOC_MAC_PREFIX = "00:00:5e:00:53:";

/** The RFC 5737 documentation IPv4 blocks, cycled through as sources run out. */
const DOC_IP_BLOCKS = [
	[192, 0, 2],
	[198, 51, 100],
	[203, 0, 113]
];

/** The documentation IPv6 prefix (2001:db8::/32 — RFC 3849). */
const DOC_IPV6_PREFIX = "2001:db8:";

const MAC_PATTERN = /\b([0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi;
const IPV4_PATTERN = /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g;
const UUID_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const HEX24_PATTERN = /\b[0-9a-f]{24}\b/gi;
/** A candidate IPv6-ish token (hex groups and colons, "::" included). */
const IPV6_TOKEN = /[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){1,7}/gi;
/** A domain-ish label run; the RFC 2606 allow-list decides what survives. */
const DOMAIN_PATTERN = /\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}\b/gi;
/** RFC 2606's reserved names — the only domains a fixture may keep. */
const RFC2606 = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*(?:example\.(?:com|net|org)|test|example|invalid|localhost)$/i;

/**
 * True when a candidate token is an IPv6 address: 8 hex groups, or exactly one
 * "::" with up to 7 groups around it. MACs (6 two-digit groups) and clock
 * times (hh:mm:ss) do not qualify.
 * @param {string} token
 * @returns {boolean}
 */
export function isIpv6(token) {
	if (!token.includes(":")) return false;
	const sides = token.split("::");
	if (sides.length > 2) return false;
	const group = (side) => (side === "" ? [] : side.split(":"));
	if (sides.length === 2) {
		const groups = [...group(sides[0]), ...group(sides[1])];
		return groups.length <= 7 && groups.every((part) => /^[0-9a-f]{1,4}$/i.test(part));
	}
	const groups = group(token);
	return groups.length === 8 && groups.every((part) => /^[0-9a-f]{1,4}$/i.test(part));
}

/**
 * Builds one scrubbing run's replacement tables. The tables map each source
 * value to its stand-in so the same value scrubs the same way everywhere.
 * @returns {internal scrub state}
 */
export function createScrubber() {
	const macs = new Map();
	const ips = new Map();
	const ipv6s = new Map();
	const uuids = new Map();
	const hexIds = new Map();
	const domains = new Map();
	const numbers = new Map();
	let macIndex = 0;
	let ipIndex = 0;
	let ipv6Index = 0;
	let uuidIndex = 0;
	let hexIndex = 0;
	let domainIndex = 0;
	let numberIndex = 0;

	const docMac = () => `${DOC_MAC_PREFIX}${(macIndex++ % 100).toString(16).padStart(2, "0")}`;
	const docIp = () => {
		const [a, b, c] = DOC_IP_BLOCKS[Math.floor(ipIndex / 254) % DOC_IP_BLOCKS.length];
		const host = (ipIndex++ % 254) + 1;
		return `${a}.${b}.${c}.${host}`;
	};
	const docIpv6 = () => `${DOC_IPV6_PREFIX}${(ipv6Index++).toString(16)}::1`;
	const docUuid = () => {
		// Patterned, not random: u<index>-shaped uuid with fixed documentation nibbles.
		const hex = (uuidIndex++).toString(16).padStart(12, "0");
		return `u1a2b3c4${hex.slice(0, 1)}-d5e6-4f7a-8b9c-${hex.slice(0, 12).padEnd(12, "0")}`;
	};
	const docHex24 = () => `1a2b3c4d5e6f7a8b${(hexIndex++).toString(16).padStart(8, "0")}`.slice(0, 24);
	const docDomain = () => `record-${domainIndex++}.example.com`;
	const docNumber = () => 100000 + numberIndex++;

	return {
		mac(value) {
			if (!macs.has(value)) macs.set(value, docMac());
			return macs.get(value);
		},
		ip(value) {
			if (!ips.has(value)) ips.set(value, docIp());
			return ips.get(value);
		},
		ipv6(value) {
			if (!ipv6s.has(value)) ipv6s.set(value, docIpv6());
			return ipv6s.get(value);
		},
		uuid(value) {
			if (!uuids.has(value)) uuids.set(value, docUuid());
			return uuids.get(value);
		},
		hexId(value) {
			if (!hexIds.has(value)) hexIds.set(value, docHex24());
			return hexIds.get(value);
		},
		domain(value) {
			if (!domains.has(value)) domains.set(value, docDomain());
			return domains.get(value);
		},
		/** A scrubbed stand-in for a numeric secret (voucher code, numeric id). */
		number(value) {
			if (!numbers.has(value)) numbers.set(value, docNumber());
			return numbers.get(value);
		},
		/** A scrubbed stand-in for a token/secret value. */
		secret(key) {
			return `doc-${String(key)
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, "-")}`;
		},
		/** A scrubbed stand-in for a name-bearing value. */
		name(key) {
			return `${String(key)
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, "-")}-example`;
		}
	};
}

/**
 * Scrubs one JSON value (recursively): strings are pattern-scrubbed (MACs,
 * IPv6 addresses, IPv4s, uuids, 24-hex ids, and every domain that is not an
 * RFC 2606 name), string values under name-bearing keys are replaced, string
 * values under token/secret keys are replaced, and numbers under code/id/
 * secret keys are replaced. Object identity of the shape is kept; only values
 * change.
 *
 * @param {any} value
 * @param {ReturnType<typeof createScrubber>} [scrubber] a shared run (same source value → same stand-in)
 * @param {string} [key] the key the value sits under
 * @returns {any} the scrubbed value
 */
export function scrub(value, scrubber = createScrubber(), key = "") {
	if (typeof value === "string") {
		let out = value;
		if (SECRET_KEYS.test(key)) return scrubber.secret(key);
		if (NAME_KEYS.test(key) && out.trim() !== "") return scrubber.name(key);
		out = out.replace(MAC_PATTERN, (mac) => scrubber.mac(mac));
		// The isIpv6 gate keeps doc MACs (6 two-digit groups) and clock times out.
		out = out.replace(IPV6_TOKEN, (token) => (isIpv6(token) ? scrubber.ipv6(token) : token));
		out = out.replace(UUID_PATTERN, (uuid) => scrubber.uuid(uuid));
		out = out.replace(HEX24_PATTERN, (hex) => scrubber.hexId(hex));
		out = out.replace(IPV4_PATTERN, (ip) => scrubber.ip(ip));
		out = out.replace(DOMAIN_PATTERN, (domain) => (RFC2606.test(domain) ? domain : scrubber.domain(domain)));
		return out;
	}
	if (typeof value === "number" && Number.isFinite(value) && NUMERIC_SECRET_KEYS.test(key)) {
		return scrubber.number(value);
	}
	if (Array.isArray(value)) return value.map((entry) => scrub(entry, scrubber, key));
	if (value !== null && typeof value === "object") {
		const out = {};
		for (const [childKey, childValue] of Object.entries(value)) {
			out[childKey] = scrub(childValue, scrubber, childKey);
		}
		return out;
	}
	return value;
}
