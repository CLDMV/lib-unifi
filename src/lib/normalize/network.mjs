/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/normalize/network.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-11-28T03:44:11-08:00 (1795866251)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Network normalizers for the two API paths. Both map onto the
 * one shape the plan's driver contract uses:
 *
 *   `network { id, name, vlan, cidr, gateway, dhcp { range, leaseSec } (plus `mode` on the official lane only: a legacy row has no `mode` key), dns { servers[], domain }, kind }`
 *
 * The legacy mapper reads `rest/networkconf` rows (fields as documented for
 * the legacy controller API and as read by unifi-cli's `network_config` call);
 * the official mapper reads the Integration API network details
 * (`ipv4Configuration.dhcpConfiguration`). WAN-purpose networks are dropped on
 * the legacy path (they are not LAN networks the DNS settings apply to); the
 * official path drops non-GATEWAY-managed networks only when they carry no
 * IPv4 configuration at all.
 */

import { linkRaw } from "../enrich/raw.mjs";
import { firstOf } from "./fields.mjs";
import { canonicalIpv4, isIpv4 } from "./client.mjs";

/**
 * Converts a dotted-decimal netmask to a CIDR prefix length.
 * @param {string} mask e.g. "255.255.255.0"
 * @returns {number|null}
 */
export function netmaskToPrefix(mask) {
	if (typeof mask !== "string" || !/^\d{1,3}(\.\d{1,3}){3}$/.test(mask)) return null;
	const octets = mask.split(".").map(Number);
	if (octets.some((octet) => octet < 0 || octet > 255)) return null;
	const bits = octets.reduce((acc, octet) => acc + ((octet >>> 0).toString(2).match(/1/g) ?? []).length, 0);
	// A contiguous mask only: 255.0.255.0 is not a netmask.
	let contiguous = true;
	let seenZero = false;
	for (const octet of octets) {
		const binary = (octet >>> 0).toString(2).padStart(8, "0");
		for (const bit of binary) {
			if (bit === "0") seenZero = true;
			else if (seenZero) contiguous = false;
		}
	}
	return contiguous ? bits : null;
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

/** An IPv4 address as an unsigned 32-bit number, or null when it is not an IPv4 address. */
export function ipToNumber(ip) {
	if (!isIpv4(ip)) return null;
	return ip
		.trim()
		.split(".")
		.map(Number)
		.reduce((total, octet) => total * 256 + octet, 0);
}

/**
 * Reads `a.b.c.d/n`. Every octet is checked (0-255) and the prefix must be 0-32; anything else matches nothing.
 * @param {unknown} cidr
 * @returns {{ network: number, mask: number, prefix: number }|null}
 */
export function parseCidr(cidr) {
	if (typeof cidr !== "string") return null;
	const match = /^([\d.]+)\/(\d{1,2})$/.exec(cidr.trim());
	if (!match) return null;
	const base = ipToNumber(match[1]);
	const prefix = Number(match[2]);
	if (base === null || prefix > 32) return null;
	return { ...networkOf(base, prefix), prefix };
}

/**
 * Places an address on a network: the most specific subnet that holds it (a /24 beats a /16 beats a /0). On equal prefixes the first
 * network in the given order wins, so a caller that sorts its networks decides the tie.
 * @param {{ id: string|null, name: string|null, vlan: number|null, cidr: string|null, parsed?: object }[]} networks
 * @param {string|null} ip
 * @returns {{ id: string|null, name: string|null, vlan: number|null }|null}
 */
export function networkByAddress(networks, ip) {
	const address = ip === null ? null : ipToNumber(ip);
	if (address === null) return null;
	let best = null;
	for (const network of networks) {
		const parsed = network.parsed;
		if (!parsed || (address & parsed.mask) >>> 0 !== parsed.network) continue;
		if (best === null || parsed.prefix > best.parsed.prefix) best = network;
	}
	return best ? { id: best.id, name: best.name, vlan: best.vlan } : null;
}

/**
 * A host address in canonical dotted form (trimmed, no leading zeros) when it is an IPv4 address, so a padded host is placed the way
 * `ip_subnet`'s is; anything else comes back as it was. The `cidr` and the `gateway` are both built from it.
 * @param {unknown} value
 * @returns {unknown}
 */
function repairedHost(value) {
	return canonicalIpv4(value) ?? value;
}

/**
 * Builds the network-form CIDR (network address plus prefix, host bits masked) for a host address and a prefix length.
 * Octets are read as decimal, so a leading zero does not make one octal (`010` is 10).
 * @param {unknown} address a dotted-decimal IPv4 address
 * @param {unknown} prefix an integer 0-32
 * @returns {{ host: string, cidr: string }|null} the host address in canonical dotted form and `network/prefix`, or null when
 *   the address is not an IPv4 address or the prefix is not an integer 0-32
 */
function networkCidr(address, prefix) {
	if (typeof address !== "string" || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
	const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address);
	if (!match) return null;
	const octets = match.slice(1, 5).map(Number);
	if (octets.some((octet) => octet > 255)) return null;
	const { network } = networkOf(
		octets.reduce((total, octet) => total * 256 + octet, 0),
		prefix
	);
	const dotted = [network >>> 24, (network >>> 16) & 255, (network >>> 8) & 255, network & 255].join(".");
	return { host: octets.join("."), cidr: `${dotted}/${prefix}` };
}

/**
 * Reads a legacy `ip_subnet` value (`host/prefix`, e.g. `192.0.2.1/24`).
 * @param {unknown} value
 * @returns {{ gateway: string, cidr: string }|null} the host address as given and the network address (host bits masked)
 *   with the prefix, or null when the value is not an IPv4 address with a 0-32 prefix
 */
function parseIpSubnet(value) {
	if (typeof value !== "string") return null;
	const match = /^([^/]+)\/(\d{1,2})$/.exec(value);
	if (!match) return null;
	const parsed = networkCidr(match[1], Number(match[2]));
	return parsed ? { gateway: parsed.host, cidr: parsed.cidr } : null;
}

/**
 * The readers for a legacy network's `cidr`, newest shape first (see `firstOf` in fields.mjs).
 * @type {import("./fields.mjs").FieldReader[]}
 */
const LEGACY_CIDR_READERS = [
	{
		// Verified: the #1 recording from a UniFi OS console (Network 10.x) shows `ip_subnet` on every LAN, guest and VPN row (CLDMV/lib-unifi#30).
		from: "ip_subnet",
		read: (row) => parseIpSubnet(row.ip_subnet)?.cidr ?? null
	},
	{
		// Unverified, with no documented source: the shape the library was first written against and the hand-written fixture
		// tests/fixtures/legacy/networkconf.json carries. unifi-cli reads only `ip_subnet`, and the #1 recording had neither field. Kept so
		// older controllers lose nothing.
		from: "ipaddr+ipaddr_subnet",
		read: (row) => {
			const prefix = netmaskToPrefix(row.ipaddr_subnet);
			return prefix !== null ? (networkCidr(repairedHost(row.ipaddr), prefix)?.cidr ?? null) : null;
		}
	}
];

/**
 * The readers for a legacy network's `gateway`, newest shape first (see `firstOf` in fields.mjs).
 * @type {import("./fields.mjs").FieldReader[]}
 */
const LEGACY_GATEWAY_READERS = [
	{
		// Verified: the host part of `ip_subnet`, per the #1 recording (CLDMV/lib-unifi#30).
		from: "ip_subnet",
		read: (row) => parseIpSubnet(row.ip_subnet)?.gateway ?? null
	},
	{
		// Unverified by a recording: `ipaddr` of the older-controller pair, as in tests/fixtures/legacy/networkconf.json. Canonical when it is IPv4, else as sent.
		from: "ipaddr",
		read: (row) => repairedHost(row.ipaddr)
	}
];

/**
 * Normalizes one legacy `rest/networkconf` row.
 *
 * Address precedence: `ip_subnet` (what current controllers send: CIDR with the
 * gateway as the host part, so `192.0.2.1/24` gives gateway `192.0.2.1` and cidr
 * `192.0.2.0/24`) is read first. A row without it, or with a malformed one (no
 * prefix, prefix over 32, not an IPv4 address), falls back to `ipaddr` +
 * `ipaddr_subnet` (the netmask pair older controllers send; `gateway` is
 * `ipaddr`, trimmed and canonical when it is IPv4 (anything else as sent), and `cidr` the network address plus the mask's prefix), and a row
 * with neither (WAN rows) has `cidr` and `gateway` null. `cidr` is always the
 * network form (host bits masked), never the host address with a prefix; the
 * host stays in `gateway`. Octets are read as decimal, so a leading zero does
 * not make one octal. A malformed value never throws. IPv6 (`ipv6_subnet`) is
 * not modeled.
 * @param {object} row
 * @returns {object|null} the normalized network, or null for a row lib-unifi
 *   does not report (WAN networks)
 */
export function legacyNetworkFromRow(row) {
	if (!row || typeof row !== "object") return null;
	if (row.purpose === "wan") return null;

	const { value: cidr } = firstOf(row, LEGACY_CIDR_READERS);
	const { value: gateway } = firstOf(row, LEGACY_GATEWAY_READERS);
	const servers = row.dhcpd_dns_enabled
		? [row.dhcpd_dns_1, row.dhcpd_dns_2, row.dhcpd_dns_3, row.dhcpd_dns_4].filter((ip) => typeof ip === "string" && ip !== "")
		: [];
	const dhcpEnabled = row.dhcpd_enabled === true && typeof row.dhcpd_start === "string" && typeof row.dhcpd_stop === "string";

	return linkRaw(
		{
			id: row._id ?? null,
			name: row.name ?? null,
			vlan: typeof row.vlan === "number" && row.vlan_enabled !== false ? row.vlan : null,
			cidr,
			gateway,
			dhcp: {
				range: dhcpEnabled ? [row.dhcpd_start, row.dhcpd_stop] : null,
				leaseSec: typeof row.dhcpd_leasetime === "number" ? row.dhcpd_leasetime : null
			},
			dns: {
				servers,
				domain: typeof row.domain_name === "string" ? row.domain_name : ""
			},
			kind: row.purpose ?? null
		},
		row
	);
}

/**
 * Normalizes one official Integration API network detail. `cidr` is the network
 * address plus `prefixLength` (host bits masked, `192.0.2.0/24`), and `gateway` is
 * `hostIpAddress`, trimmed and canonical when it is IPv4 (anything else as sent). A `hostIpAddress` that is not IPv4 or a `prefixLength`
 * outside 0-32 gives a null `cidr`. Octets are read as decimal, so a leading zero
 * does not make one octal.
 * @param {object} detail the network detail as `GET /sites/{id}/networks/{networkId}` answers
 * @returns {object|null}
 */
export function officialNetworkFromDetail(detail) {
	if (!detail || typeof detail !== "object") return null;
	const v4 = detail.ipv4Configuration && typeof detail.ipv4Configuration === "object" ? detail.ipv4Configuration : null;
	const dhcp = v4?.dhcpConfiguration && typeof v4.dhcpConfiguration === "object" ? v4.dhcpConfiguration : null;
	const cidr = v4 ? (networkCidr(repairedHost(v4.hostIpAddress), v4.prefixLength)?.cidr ?? null) : null;
	const servers = Array.isArray(dhcp?.dnsServerIpAddressesOverride)
		? dhcp.dnsServerIpAddressesOverride.filter((ip) => typeof ip === "string" && ip !== "")
		: [];

	return {
		id: detail.id ?? null,
		name: detail.name ?? null,
		vlan: Number.isFinite(detail.vlanId) ? detail.vlanId : null,
		cidr,
		gateway: repairedHost(v4?.hostIpAddress) ?? null,
		dhcp: {
			range: null,
			mode: typeof dhcp?.mode === "string" ? dhcp.mode : null,
			leaseSec: Number.isFinite(dhcp?.leaseTimeSeconds) ? dhcp.leaseTimeSeconds : null
		},
		dns: {
			servers,
			domain: typeof dhcp?.domainName === "string" ? dhcp.domainName : ""
		},
		kind: typeof detail.management === "string" ? detail.management.toLowerCase() : null
	};
}

/**
 * Builds the official PUT body for a network update: the network as read,
 * without its identity and metadata, with only the DHCP DNS override and/or
 * the search domain replaced (the write shape the Integration API expects).
 *
 * @param {object} detail the network detail as read
 * @param {{ dns?: string[]|null, domain?: string|null }} patch
 * @returns {object} the PUT body
 */
export function officialNetworkUpdateBody(detail, patch) {
	const body = {};
	for (const [key, value] of Object.entries(detail ?? {})) {
		if (key !== "id" && key !== "metadata") body[key] = value;
	}
	const v4 = body.ipv4Configuration && typeof body.ipv4Configuration === "object" ? { ...body.ipv4Configuration } : {};
	const dhcp = v4.dhcpConfiguration && typeof v4.dhcpConfiguration === "object" ? { ...v4.dhcpConfiguration } : {};

	if (patch.dns !== undefined) {
		if (patch.dns === null || (Array.isArray(patch.dns) && patch.dns.length === 0)) {
			dhcp.dnsServerIpAddressesOverride = [];
		} else if (Array.isArray(patch.dns)) {
			dhcp.dnsServerIpAddressesOverride = [...patch.dns];
		}
	}
	if (patch.domain !== undefined) {
		dhcp.domainName = patch.domain === null ? "" : String(patch.domain).trim().replace(/\.$/, "").toLowerCase();
	}
	v4.dhcpConfiguration = dhcp;
	body.ipv4Configuration = v4;
	return body;
}

/**
 * Builds the legacy PUT body for a network update (a partial body is accepted).
 *
 * Legacy semantics: `dhcpd_dns_enabled: true` + `dhcpd_dns_1..4` hands the
 * given servers out; an empty/null server list sets `dhcpd_dns_enabled: false`
 * (the gateway hands out itself). `domain_name` follows the controller's own
 * normalization: trimmed, trailing dot stripped, lowercased.
 *
 * @param {{ dns?: string[]|null, domain?: string|null }} patch
 * @returns {object}
 */
export function legacyNetworkUpdateBody(patch) {
	const body = {};
	if (patch.dns !== undefined) {
		const servers = Array.isArray(patch.dns) ? patch.dns.filter((ip) => typeof ip === "string" && ip !== "") : [];
		body.dhcpd_dns_enabled = servers.length > 0;
		for (let slot = 1; slot <= 4; slot++) body[`dhcpd_dns_${slot}`] = servers[slot - 1] ?? "";
	}
	if (patch.domain !== undefined) {
		body.domain_name = patch.domain === null ? "" : String(patch.domain).trim().replace(/\.$/, "").toLowerCase();
	}
	return body;
}
