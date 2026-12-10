/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/helpers/tls-cert.mjs
 *	@Date: 2026-12-09T21:00:00-08:00 (1796878800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T21:00:00-08:00 (1796878800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Test-only X.509 certificate builder, pure `node:crypto`: no `openssl` binary and no
 * committed keys. `node:crypto` has no certificate builder, so the DER is written by hand: an ECDSA
 * P-256 key from `generateKeyPairSync("ec")`, a TBSCertificate assembled from the few ASN.1 types it
 * needs, signed with `crypto.sign`. Every name is a documentation name (`*.example`) and the SANs are
 * DNS names and IPv4 addresses only: pinning ignores names, so no test needs an IPv6 SAN.
 */

import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";

const ONE_DAY_MS = 86400000;

/** DER length octets. */
function derLength(size) {
	if (size < 128) return Buffer.from([size]);
	if (size < 256) return Buffer.from([0x81, size]);
	return Buffer.from([0x82, size >> 8, size & 255]);
}

/** One tag-length-value element. */
function tlv(tag, ...parts) {
	const body = Buffer.concat(parts);
	return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
}

const sequence = (...parts) => tlv(0x30, ...parts);
const set = (...parts) => tlv(0x31, ...parts);
const utf8String = (text) => tlv(0x0c, Buffer.from(text));
const bitString = (bytes) => tlv(0x03, Buffer.concat([Buffer.from([0]), bytes]));
/** A non-negative INTEGER from big-endian bytes (a leading zero keeps it positive). */
const integer = (bytes) => tlv(0x02, bytes[0] & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes);
/** A context-specific constructed tag, e.g. `[0]`. */
const explicit = (number, ...parts) => tlv(0xa0 + number, ...parts);

/** An OBJECT IDENTIFIER from its dotted form. */
function oid(dotted) {
	const arcs = dotted.split(".").map(Number);
	const bytes = [40 * arcs[0] + arcs[1]];
	for (const arc of arcs.slice(2)) {
		const group = [arc & 127];
		let rest = arc >> 7;
		while (rest > 0) {
			group.unshift((rest & 127) | 128);
			rest >>= 7;
		}
		bytes.push(...group);
	}
	return tlv(0x06, Buffer.from(bytes));
}

/** UTCTime (valid through 2049). */
const utcTime = (date) => tlv(0x17, Buffer.from(`${date.toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`));

/** A distinguished name holding one common name. */
const nameOf = (commonName) => sequence(set(sequence(oid("2.5.4.3"), utf8String(commonName))));

/**
 * Builds a certificate. Self-signed unless `issuerKey` is given, in which case the certificate is
 * signed by that key and names `issuer` as its issuer.
 *
 * @param {{
 *   cn?: string,
 *   sans?: string[],
 *   days?: number,
 *   notBefore?: Date,
 *   issuer?: string,
 *   issuerKey?: import("node:crypto").KeyObject,
 *   isCA?: boolean
 * }} [options]
 *   `sans`: DNS names and dotted IPv4 addresses. `days`: validity length from `notBefore`.
 * @returns {{ cert: string, key: string, privateKey: import("node:crypto").KeyObject, spki: Buffer, pin: string }}
 *   PEM `cert` and `key`, the key object (to sign another certificate with), the SPKI DER and its `sha256/<base64>` pin.
 */
export function makeCert({
	cn = "controller.example",
	sans = [],
	days = 365,
	notBefore = new Date(Date.now() - 60000),
	issuer,
	issuerKey,
	isCA = false
} = {}) {
	const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
	const spki = publicKey.export({ type: "spki", format: "der" });
	const signatureAlgorithm = sequence(oid("1.2.840.10045.4.3.2"));
	const names = sans.map((san) =>
		/^[\d.]+$/.test(san) ? tlv(0x87, Buffer.from(san.split(".").map(Number))) : tlv(0x82, Buffer.from(san))
	);
	const extensions = [];
	if (names.length > 0) extensions.push(sequence(oid("2.5.29.17"), tlv(0x04, sequence(...names))));
	if (isCA)
		extensions.push(sequence(oid("2.5.29.19"), tlv(0x01, Buffer.from([0xff])), tlv(0x04, sequence(tlv(0x01, Buffer.from([0xff]))))));
	const serial = randomBytes(8);
	serial[0] &= 0x7f;
	serial[0] |= 0x01;
	const tbs = sequence(
		explicit(0, integer(Buffer.from([2]))),
		integer(serial),
		signatureAlgorithm,
		nameOf(issuer ?? cn),
		sequence(utcTime(notBefore), utcTime(new Date(notBefore.getTime() + days * ONE_DAY_MS))),
		nameOf(cn),
		spki,
		...(extensions.length > 0 ? [explicit(3, sequence(...extensions))] : [])
	);
	const signature = sign("sha256", tbs, issuerKey ?? privateKey);
	const der = sequence(tbs, signatureAlgorithm, bitString(signature));
	const cert = `-----BEGIN CERTIFICATE-----\n${der
		.toString("base64")
		.match(/.{1,64}/g)
		.join("\n")}\n-----END CERTIFICATE-----\n`;
	return {
		cert,
		key: privateKey.export({ type: "pkcs8", format: "pem" }),
		privateKey,
		spki,
		pin: `sha256/${createHash("sha256").update(spki).digest("base64")}`
	};
}
