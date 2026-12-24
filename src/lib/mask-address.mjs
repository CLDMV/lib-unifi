/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/mask-address.mjs
 *	@Date: 2026-12-23T14:30:00-08:00 (1798065000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-23T14:30:00-08:00 (1798065000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview What a refused address may show of itself. The address is shown as it came, with the value of every variable whose
 * name says it is secret replaced by `[redacted]`. Variables are split at `&`, `;`, `?` and `#`, and a variable's name is compared
 * after percent-decoding, NFKC, lower case, and dropping everything that is not a letter or a digit. A name that cannot be decoded
 * has its value masked, and so has a harmless variable whose value holds a secret one. A part with no `=` is shown up to 19
 * characters and masked from 20 (a part that starts with `/` is counted per segment), and after a masked part the parts without a
 * name are masked too, up to the next part that has one, because an unencoded secret can hold a separator. A variable in a path
 * segment (`/token=x`) is judged like any other. A secret the caller handed over is replaced by its value first, as it stands or
 * percent-encoded. Every step is a plain loop over the text, so a long value costs time in proportion to its length.
 */

/** The characters that start a new part of the query or the fragment. */
const SEPARATORS = "?#&;";
/**
 * A name that holds one of these (after the comparison form is made) says its value is secret. "redacted" is the mask itself: a known
 * secret can be a word like "token", and replacing it by value takes the name away.
 */
const SECRET_NAMES = [
	"key",
	"token",
	"secret",
	"pass",
	"pwd",
	"auth",
	"sess",
	"sig",
	"cred",
	"cookie",
	"jwt",
	"bearer",
	"otp",
	"hmac",
	"psk",
	"unifises",
	"csrf",
	"redacted",
	"kennwort"
];
/**
 * A name that is exactly one of these says its value is secret: sid and pw are short enough to sit inside harmless names; code
 * (an authorization code), ticket (a single sign-on ticket), assertion (a signed login statement) and pin carry a secret in a URL.
 * Left out: nonce, state and hash, which are made to be public or are not secret.
 */
const SECRET_EXACT = ["sid", "pw", "code", "ticket", "assertion", "pin"];
/** A part with no name is masked from this many characters on. */
const NAMELESS_LIMIT = 20;
/** How many times a text is percent-decoded before it counts as never settling. */
const DECODE_ROUNDS = 10;
/** A path longer than this is not searched for a hidden `?` or `#` position by position. */
const LONG_HEAD = 2000;
/** A known secret shorter than this is not looked for by value (the rule the RADIUS password check uses for substrings). */
const KNOWN_MIN = 4;
/** What replaces a masked value. */
const MASK = "[redacted]";
const UTF8 = new TextDecoder("utf-8", { ignoreBOM: true });

/** The text with tabs and line breaks dropped, as the URL parser reads it. */
const blanksOut = (text) => text.replace(/[\t\r\n]/g, "");

/**
 * Percent-decodes a text once. Strict: a sequence that is not valid UTF-8 throws. Lenient: a valid escape is decoded and one that is not valid UTF-8 comes out as the replacement character.
 * @param {string} text
 * @param {boolean} strict
 * @returns {string}
 */
function decodeOnce(text, strict) {
	if (!text.includes("%")) return text;
	if (strict) return decodeURIComponent(text);
	return text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => UTF8.decode(Uint8Array.from(run.slice(1).split("%"), (hex) => parseInt(hex, 16))));
}

/**
 * Percent-decodes a text until nothing changes.
 * @param {string} text
 * @param {boolean} strict a name is decoded strictly: an escape that is not valid gives `null`
 * @returns {string|null} `null` when the text cannot be decoded, or is still changing after the bound
 */
function decodeAll(text, strict) {
	let current = text;
	for (let round = 0; round < DECODE_ROUNDS; round++) {
		let next;
		try {
			next = decodeOnce(current, strict);
		} catch {
			return null;
		}
		if (next === current) return current;
		current = next;
	}
	return null;
}

/** NFKC, with the not-equal sign that an = followed by a combining slash composes into read as the = it holds. */
const fold = (text) => text.normalize("NFKC").replace(/\u2260/g, "=");

/** The form a name is compared in: folded to NFKC, lower case, letters and digits only. */
function comparable(decoded) {
	const folded = decoded.normalize("NFKC");
	const lower = folded.toLowerCase();
	return lower.replace(/[^\p{L}\p{N}]/gu, "");
}

/** True when a decoded name says its value is secret. */
function isSecretName(decoded) {
	const name = comparable(decoded);
	return SECRET_EXACT.includes(name) || SECRET_NAMES.some((word) => name.includes(word));
}

/**
 * True when a decoded text holds a variable with a secret name: it is split at the separators, and every piece that has an `=` is
 * judged by what stands before it.
 * @param {string} text
 * @returns {boolean}
 */
function holdsSecretVariable(text) {
	const decoded = fold(text);
	let start = 0;
	for (let i = 0; i <= decoded.length; i++) {
		if (i < decoded.length && !SEPARATORS.includes(decoded[i])) continue;
		const piece = decoded.slice(start, i);
		// Every text that stands before an = counts as a name: `a=token=x` holds a variable called token.
		const names = piece.split("=").slice(0, -1);
		if (names.some((name) => isSecretName(name))) return true;
		start = i + 1;
	}
	return false;
}

/**
 * Masks one part of the query or the fragment (the text between two separators).
 * @param {string} part
 * @returns {string}
 */
function maskPart(part) {
	const equals = part.indexOf("=");
	// An empty name is no name: the part follows the rule for a part without one.
	if (equals > 0) {
		const name = part.slice(0, equals);
		const value = part.slice(equals + 1);
		const decodedName = decodeAll(name, true);
		if (decodedName === null) return `${name}=${MASK}`;
		// A separator or an = inside the name means the name is not what it looks like and may carry the secret: the whole part goes.
		if (/[=&;?#]/.test(fold(decodedName))) return MASK;
		if (value === "") return part;
		if (isSecretName(decodedName)) return `${name}=${MASK}`;
		const decodedValue = decodeAll(value, false);
		if (decodedValue === null || holdsSecretVariable(decodedValue)) return `${name}=${MASK}`;
		return part;
	}
	const decoded = decodeAll(part, false);
	// A part with an encoded `=` or separator in it can still be a secret variable: when in doubt the whole part goes.
	if (decoded === null || holdsSecretVariable(decoded)) return MASK;
	// A part that starts with a slash is a page address: each segment between the slashes is counted on its own.
	if (part.startsWith("/"))
		return part
			.split("/")
			.map((segment) => (segment.length >= NAMELESS_LIMIT ? MASK : segment))
			.join("/");
	return part.length >= NAMELESS_LIMIT ? MASK : part;
}

/**
 * Replaces every known secret in a text by the mask, as it stands and percent-encoded (either case of the hex digits).
 * @param {string} text
 * @param {string[]} known
 * @returns {string}
 */
function maskKnown(text, known) {
	const variants = new Set();
	for (const value of known) {
		const plain = blanksOut(value);
		if (plain.length < KNOWN_MIN) continue;
		const encoded = encodeURIComponent(plain.toWellFormed());
		variants.add(plain);
		variants.add(encoded);
		variants.add(encoded.replace(/%[0-9A-F]{2}/g, (hex) => hex.toLowerCase()));
	}
	let out = text;
	for (const variant of [...variants].sort((a, b) => b.length - a.length)) out = out.split(variant).join(MASK);
	return out;
}

/** Where the first `?` or `#` stands in a text in any other form (encoded in any mix, full-width), or -1. */
function encodedStart(text) {
	// One look at the whole text first: most have nothing to find, and the search below costs more per character.
	const whole = decodeAll(text, false);
	if (whole !== null && !/[?#]/.test(whole.normalize("NFKC"))) return -1;
	// A long text is not searched character by character: it is cut at the first character that is not plain.
	if (text.length > LONG_HEAD) return Math.max(0, text.search(/[^A-Za-z0-9\-._~/:]/));
	for (let i = 0; i < text.length; i++) {
		const first = text[i].normalize("NFKC");
		if (first.includes("?") || first.includes("#")) return i;
		if (text[i] !== "%" || !/^[0-9a-f]{2}$/i.test(text.slice(i + 1, i + 3))) continue;
		const decoded = decodeAll(text.slice(i, i + 72), false);
		const folded = decoded === null ? "" : decoded.normalize("NFKC");
		if (/^!?[?#]/.test(folded)) return i;
	}
	return -1;
}

/**
 * True when the text holds an at sign once it is decoded as far as it goes (any mix of encodings, full-width forms included).
 * @param {string} raw
 * @returns {boolean}
 */
export function decodedHoldsAt(raw) {
	const decoded = decodeAll(blanksOut(String(raw)), false);
	return decoded === null || decoded.normalize("NFKC").includes("@");
}

/**
 * The address as it came, with the values of variables that have a secret name replaced. The part before the first separator is the
 * origin and the path; an encoded `?` or `#` in it starts a part of its own, and a variable in a path segment is judged like any other.
 * @param {string} raw
 * @param {string[]} [known] secrets the caller handed over: replaced by value before anything is split
 * @returns {string}
 */
export function maskAddress(raw, known = []) {
	const text = maskKnown(blanksOut(String(raw)), known);
	const pieces = [];
	let start = 0;
	let separator = "";
	for (let i = 0; i <= text.length; i++) {
		if (i < text.length && !SEPARATORS.includes(text[i])) continue;
		pieces.push([separator, text.slice(start, i)]);
		separator = text[i] ?? "";
		start = i + 1;
	}
	let head = pieces[0][1];
	let out = "";
	const hidden = encodedStart(head);
	if (hidden !== -1) {
		const tail = head.slice(hidden);
		out = maskPart(tail);
		head = head.slice(0, hidden);
	}
	head = head
		.split("/")
		.map((segment) => (segment.includes("=") ? maskPart(segment) : segment))
		.join("/");
	out = head + out;
	let cut = out.endsWith(MASK);
	for (let i = 1; i < pieces.length; i++) {
		const [sign, part] = pieces[i];
		// After a masked part a part without a name is masked too: a secret written unencoded can hold a separator.
		const shown = cut && part !== "" && !part.includes("=") ? MASK : maskPart(part);
		if (part !== "") cut = shown.includes(MASK);
		out += sign + shown;
	}
	return out;
}
