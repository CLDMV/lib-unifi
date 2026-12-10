/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/tls/pins.mjs
 *	@Date: 2026-12-09T14:40:00-08:00 (1796856000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T21:48:15-08:00 (1796881695)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { createHash } from "node:crypto";
import { ConfigError } from "../errors.mjs";
import { redactUserinfo } from "../redact.mjs";

/**
 * @fileoverview SPKI pins: parsing, formatting and the `tls.spkiPins` option. A pin is the SHA-256 of a
 * certificate's SubjectPublicKeyInfo DER (RFC 7469 `pin-sha256`), printed `sha256/<base64>`. Parsing is
 * strict: `Buffer.from(text, "base64")` silently drops characters it does not know, so every form is
 * checked against its exact shape first and must decode to exactly 32 bytes.
 */

/** The digest length of SHA-256. */
const DIGEST_BYTES = 32;
/** The most pins one config may carry. */
export const MAX_SPKI_PINS = 32;
/** Standard base64 for 32 bytes: 43 characters, the one `=` of padding optional. */
const BASE64_DIGEST = /^[A-Za-z0-9+/]{43}=?$/;
/** 32 bytes of hex, with a colon between every pair or none (`openssl dgst` prints the colon form). */
const HEX_DIGEST = /^(?:[0-9A-Fa-f]{64}|[0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){31})$/;
/** The `sha256/` prefix (any case); curl's `sha256//` carries one more slash. */
const PREFIX = /^sha256\//i;

/**
 * Parses one SPKI pin. Accepts `sha256/<base64>` (the prefix is case-insensitive), `sha256//<base64>` (curl's
 * `--pinnedpubkey`), a bare base64 digest (the HPKP header value) and 64 hex digits (a colon between every pair, or none). Whitespace
 * around the value is trimmed. base64url, a wrong length and anything else is refused.
 *
 * @param {unknown} text
 * @returns {Buffer|null} the 32-byte digest, or null when `text` is not a pin
 */
export function parseSpkiPin(text) {
	if (typeof text !== "string") return null;
	const trimmed = text.trim();
	const prefixed = PREFIX.test(trimmed);
	// The prefix is `sha256/`, or curl's `sha256//`: the second slash is the prefix's, unless the digest itself starts with
	// one (a key in sixty-four does). The two readings differ in length, so at most one of them is a digest.
	const afterPrefix = prefixed ? trimmed.slice("sha256/".length) : trimmed;
	for (const body of prefixed && afterPrefix.startsWith("/") ? [afterPrefix, afterPrefix.slice(1)] : [afterPrefix]) {
		let digest = null;
		if (BASE64_DIGEST.test(body)) digest = Buffer.from(body, "base64");
		// Hex is accepted bare only: a hex digest behind `sha256/` is not a spelling anyone prints.
		else if (!prefixed && HEX_DIGEST.test(body)) digest = Buffer.from(body.replaceAll(":", ""), "hex");
		if (digest !== null && digest.length === DIGEST_BYTES) return digest;
	}
	return null;
}

/**
 * Prints a digest as `sha256/<base64>`.
 * @param {Buffer} digest 32 bytes
 * @returns {string}
 * @throws {TypeError} when `digest` is not a 32-byte Buffer
 */
export function formatSpkiPin(digest) {
	if (!Buffer.isBuffer(digest) || digest.length !== DIGEST_BYTES) throw new TypeError("a pin is the 32-byte SHA-256 digest of the key");
	return `sha256/${digest.toString("base64")}`;
}

/**
 * The SPKI digest of a certificate.
 * @param {import("node:crypto").X509Certificate} certificate
 * @returns {Buffer} 32 bytes
 */
export function spkiDigestOf(certificate) {
	return createHash("sha256")
		.update(certificate.publicKey.export({ type: "spki", format: "der" }))
		.digest();
}

/**
 * Parses a list of pins. The list is copied before it is read, so a caller mutating it afterwards changes
 * nothing; duplicates collapse.
 *
 * @param {unknown} list
 * @returns {Buffer[]} one to 32 distinct digests
 * @throws {ConfigError} CONFIG_TLS_PINS_INVALID (not an array, empty, or longer than 32), CONFIG_TLS_PIN_INVALID (an entry that is not a pin; the message names its index)
 */
export function parseSpkiPinList(list) {
	if (!Array.isArray(list)) {
		throw new ConfigError("CONFIG_TLS_PINS_INVALID", "tls.spkiPins must be an array of SPKI pins");
	}
	const copy = [...list];
	if (copy.length === 0 || copy.length > MAX_SPKI_PINS) {
		throw new ConfigError("CONFIG_TLS_PINS_INVALID", `tls.spkiPins must hold from 1 to ${MAX_SPKI_PINS} pins: got ${copy.length}`);
	}
	const seen = new Set();
	const digests = [];
	copy.forEach((entry, index) => {
		const digest = parseSpkiPin(entry);
		if (digest === null) {
			const shown = typeof entry === "string" ? JSON.stringify(redactUserinfo(entry.slice(0, 80))) : `a ${typeof entry}`;
			throw new ConfigError(
				"CONFIG_TLS_PIN_INVALID",
				`tls.spkiPins[${index}] is not an SPKI pin (sha256/<base64>, bare base64, or 64 hex digits): ${shown}`
			);
		}
		const key = digest.toString("hex");
		if (!seen.has(key)) {
			seen.add(key);
			digests.push(digest);
		}
	});
	return digests;
}

/**
 * Reads the `tls` option of a factory config. `raw.tls` and `raw.tls.spkiPins` are each read once.
 *
 * @param {unknown} rawTls the config's `tls` value
 * @returns {Buffer[]|null} the parsed digests, or null when no pins were given
 * @throws {ConfigError} CONFIG_TLS_INVALID (`tls` is not an object), and the codes of `parseSpkiPinList`
 */
export function readSpkiPinsOption(rawTls) {
	if (rawTls === undefined || rawTls === null) return null;
	if (typeof rawTls !== "object" || Array.isArray(rawTls)) {
		throw new ConfigError("CONFIG_TLS_INVALID", "tls must be an object, e.g. { spkiPins: [...] }");
	}
	const list = rawTls.spkiPins;
	if (list === undefined || list === null) return null;
	return parseSpkiPinList(list);
}
