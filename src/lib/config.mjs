/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/config.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T21:19:52-08:00 (1796879992)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { ConfigError } from "./errors.mjs";
import { decodedHoldsAt, maskAddress } from "./mask-address.mjs";
import { readSpkiPinsOption } from "./tls/pins.mjs";

/**
 * @fileoverview The factory config model, ported from unifi-cli's
 * `lib/api/config/config.mjs`. Only the site/host/prefix resolution survives —
 * the config-file and CLI-argument loading (`read`, `load`) is CLI-specific and
 * stays with unifi-cli; `createUnifi` takes the same data as an object.
 *
 * Credentials are normalized here but never stored on the settings object:
 * `createUnifi` hands them to the per-instance auth closures
 * (src/lib/auth-client.mjs) and only those closures read them back. The
 * settings object is what the instance's `context` carries —
 * JSON-serializable, inspect-safe, no secret in it (see
 * tests/credentials.test.vitest.mjs).
 */

/** Legacy API prefix on a UniFi OS console (the Network app is proxied). */
export const UNIFI_OS_PREFIX = "/proxy/network/";
/** Where the Protect application is served on a UniFi OS console: the probe's Protect bootstrap check asks it, and nothing else does. */
export const PROTECT_PREFIX = "/proxy/protect/";
/** Prefix on a standalone legacy controller (UniFi Network on its own host). */
export const LEGACY_PREFIX = "/";
/** Where the official Integration API is served on a UniFi OS console. */
export const OFFICIAL_BASE_PATH = "/proxy/network/integration/v1";

/** A path: one leading "/", then only URL path characters (no @ ? # \\, no whitespace or control characters). */
const OFFICIAL_BASE_PATH_SHAPE = /^\/(?!\/)[A-Za-z0-9._~%!$&'()*+,;=:/-]*$|^\/$/;

/**
 * Validates `officialBase`: it is joined to the origin as text, so anything but
 * a path could change the authority and send the API key to another host
 * (CLDMV/lib-unifi#20). Absent, null or blank gives the default.
 *
 * @param {unknown} value
 * @returns {string} a path with no trailing slash
 * @throws {ConfigError} CONFIG_OFFICIAL_BASE_INVALID
 */
function normalizeOfficialBase(value, known = []) {
	if (value === undefined || value === null) return OFFICIAL_BASE_PATH;
	const text = typeof value === "string" ? value.trim() : null;
	if (text === "") return OFFICIAL_BASE_PATH;
	if (text === null || !OFFICIAL_BASE_PATH_SHAPE.test(text)) {
		const shown = typeof value === "string" ? describeAddress(value, known) : `a ${typeof value}`;
		throw new ConfigError(
			"CONFIG_OFFICIAL_BASE_INVALID",
			`officialBase must be a path that starts with a single "/" and holds no @, ?, #, backslash or whitespace: ${shown}`
		);
	}
	return text.replace(/\/+$/, "");
}

/** The largest delay AbortSignal.timeout turns into a real timer: above it the timer fires after 1 ms (2^32 and above throw a RangeError). */
export const MAX_TIMEOUT_MS = 2147483647;

/**
 * Resolves a duration option. Anything that is not a finite number above 0
 * (NaN, Infinity, zero, a negative, a string, null) falls back to the default,
 * the contract tests/internals.test.vitest.mjs pins. A finite number above 0
 * that AbortSignal.timeout cannot use correctly (CLDMV/lib-unifi#19) is
 * refused: a non-integer, or above MAX_TIMEOUT_MS.
 *
 * @param {string} name option name, for the message
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number} an integer from 1 to MAX_TIMEOUT_MS
 * @throws {ConfigError} CONFIG_TIMEOUT_INVALID
 */
export function normalizeTimeout(name, value, fallback) {
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback;
	if (!Number.isInteger(value) || value > MAX_TIMEOUT_MS) {
		throw new ConfigError("CONFIG_TIMEOUT_INVALID", `${name} must be an integer from 1 to ${MAX_TIMEOUT_MS} (milliseconds): got ${value}`);
	}
	return value;
}

/**
 * Validates a controller address and returns its parsed origin. The checks (and their `ConfigError`
 * codes) are `createUnifi`'s, shared with `identifyController` and `readSpkiPin`.
 *
 * @param {unknown} rawBaseUrl
 * @returns {URL} the parsed address, https, no userinfo, query, fragment or path
 * @throws {ConfigError} CONFIG_BASE_URL_REQUIRED, CONFIG_BASE_URL_INVALID, CONFIG_BASE_URL_USERINFO, CONFIG_BASE_URL_QUERY,
 *   CONFIG_BASE_URL_FRAGMENT, CONFIG_BASE_URL_SCHEME, CONFIG_BASE_URL_PATH
 */
export function normalizeBaseUrl(rawBaseUrl, known = []) {
	assertBaseUrlGiven(rawBaseUrl);
	let baseUrl = rawBaseUrl.trim();
	if (!/^https?:\/\//i.test(baseUrl)) {
		baseUrl = `https://${baseUrl.replace(/^\/+/, "")}`;
	}
	// No trailing-slash trim before the parse: "https://h//" parses to the
	// path "//" and must be refused as one — only the BARE origin (pathname
	// "/") is a baseUrl (r6 nit).
	let parsed;
	try {
		parsed = new URL(baseUrl);
	} catch {
		throw new ConfigError("CONFIG_BASE_URL_INVALID", "baseUrl is not a usable URL (the value is not echoed: it may carry credentials)");
	}
	// Every echo below goes through describeAddress: a value that holds an at sign in any form is not shown at all, and in any other
	// the values of variables with a secret name are masked.
	const shown = () => describeAddress(rawBaseUrl, known);
	// S-A2: a baseUrl that carries anything but an origin is refused. Userinfo
	// would put a credential-looking value in every URL the library builds and
	// leak it to logs; a query or a fragment has nothing to attach to; plain
	// http would send the API key and the login body in the clear.
	if (parsed.username !== "" || parsed.password !== "") {
		throw new ConfigError(
			"CONFIG_BASE_URL_USERINFO",
			"baseUrl must not carry userinfo (op:password@host) — pass credentials to createUnifi instead (the value is not echoed)"
		);
	}
	if (parsed.search !== "") {
		throw new ConfigError("CONFIG_BASE_URL_QUERY", `baseUrl must be the console origin only — a query is not supported: ${shown()}`);
	}
	if (parsed.hash !== "") {
		throw new ConfigError("CONFIG_BASE_URL_FRAGMENT", `baseUrl must be the console origin only — a fragment is not supported: ${shown()}`);
	}
	if (parsed.protocol !== "https:") {
		throw new ConfigError(
			"CONFIG_BASE_URL_SCHEME",
			`baseUrl must be https — the API key and the login body must not cross plain http: ${shown()}`
		);
	}
	// The origin only: the API prefixes are the library's own, so a baseUrl
	// carrying a path has nothing to attach them to (review S-A) — an empty
	// segment ("https://h//") is a path too (r6 nit).
	if (parsed.pathname !== "" && parsed.pathname !== "/") {
		throw new ConfigError("CONFIG_BASE_URL_PATH", `baseUrl must name the console origin only — a path is not supported: ${shown()}`);
	}
	return parsed;
}

/**
 * What every address refusal says about the address: only that it is not shown when the raw value holds an at sign in any form (a
 * login can be in it), and otherwise the address as it came, in quotes, with the values of variables that have a secret name masked.
 * The one rule for the scheme, path, query and fragment messages and for `officialBase`.
 * @param {string} raw
 * @param {string[]} known secrets the caller handed over, masked by value
 * @returns {string}
 */
function describeAddress(raw, known) {
	if (decodedHoldsAt(raw)) return "the address is not shown";
	return JSON.stringify(maskAddress(raw, known));
}

/** Throws CONFIG_BASE_URL_REQUIRED unless `value` is a non-blank string. */
function assertBaseUrlGiven(value) {
	if (typeof value !== "string" || value.trim() === "") {
		throw new ConfigError("CONFIG_BASE_URL_REQUIRED", 'createUnifi requires a `baseUrl`, e.g. "https://192.0.2.1"');
	}
}

/**
 * Normalizes and validates the factory's non-secret settings and reads the SPKI pins. Throws
 * ConfigError on anything the library cannot build requests from. The order is part of the contract:
 * the base URL is required first, then the pins are parsed, then `fetch` against pins, and only then is
 * the rest read, so a refused config never reaches the credential getter (CLDMV/lib-unifi#22).
 * `raw.tls` and `raw.tls.spkiPins` are each read once.
 *
 * @param {{
 *   baseUrl: string,
 *   fetch?: typeof fetch,
 *   site?: string,
 *   officialBase?: string,
 *   tls?: { spkiPins?: string[] },
 *   timeoutMs?: number,
 *   loginTimeoutMs?: number,
 *   enrich?: boolean,
 * }} raw
 * @returns {{
 *   settings: {
 *     baseUrl: string, origin: string, fetch: typeof fetch|null, site: string,
 *     tls: { spkiPins: number|null, pinned: boolean }, officialBase: string,
 *     timeoutMs: number, loginTimeoutMs: number, enrich: boolean, userAgent: string,
 *   },
 *   spkiPins: Buffer[]|null
 * }} `settings.baseUrl` is the parsed ORIGIN (review S-1); no credential value and no pin value on it;
 *   `settings.fetch` is the caller's fetch or null (the factory then builds the pinned one);
 *   `settings.tls.spkiPins` is only the COUNT of distinct pins; `spkiPins` holds the parsed 32-byte
 *   digests for the factory to build the pinned fetch from, and never goes on a context
 * @throws {ConfigError} CONFIG_BASE_URL_REQUIRED, CONFIG_TLS_INVALID, CONFIG_TLS_PINS_INVALID, CONFIG_TLS_PIN_INVALID,
 *   CONFIG_FETCH_REQUIRED, CONFIG_TLS_PINS_WITH_FETCH, the base URL codes of `normalizeBaseUrl`, CONFIG_OFFICIAL_BASE_INVALID, CONFIG_TIMEOUT_INVALID, CONFIG_ENRICH_INVALID
 */
export function resolveConfig(raw = {}) {
	assertBaseUrlGiven(raw?.baseUrl);
	const spkiPins = readSpkiPinsOption(raw.tls);
	const given = raw.fetch;
	const callerFetch = typeof given === "function" ? given : null;
	if (given !== undefined && given !== null && callerFetch === null) {
		throw new ConfigError("CONFIG_FETCH_REQUIRED", "`fetch` must be a function");
	}
	if (spkiPins !== null && callerFetch !== null) {
		throw new ConfigError(
			"CONFIG_TLS_PINS_WITH_FETCH",
			"`fetch` and `tls.spkiPins` cannot be given together: a caller's fetch would not be bound to the pins. Pass one of them"
		);
	}
	if (spkiPins === null && callerFetch === null) {
		throw new ConfigError(
			"CONFIG_FETCH_REQUIRED",
			"createUnifi requires a `fetch` (the library never opens sockets for a caller's fetch), or `tls.spkiPins` so it can build a pinned one"
		);
	}
	const known = knownSecrets(raw);
	const parsed = normalizeBaseUrl(raw.baseUrl, known);
	const origin = parsed.origin;
	const officialBase = normalizeOfficialBase(raw.officialBase, known);
	const enrich = raw.enrich;
	if (enrich !== undefined && typeof enrich !== "boolean") {
		throw new ConfigError("CONFIG_ENRICH_INVALID", "`enrich` must be true or false");
	}

	return {
		settings: {
			// The ORIGIN only (review S-1): a bare `?` or `#` parses to an empty
			// search/hash and slips past the refusals above, but the raw string must
			// not be stored — concatenated into a request URL its `?` turns the whole
			// path into a query and the credentialed request lands on `GET /`.
			baseUrl: origin,
			origin,
			fetch: callerFetch,
			site: typeof raw.site === "string" && raw.site.trim() !== "" ? raw.site.trim() : "default",
			// Only the count and whether the library builds the pinned fetch itself:
			// capabilities() reports both. The pin VALUES are not stored anywhere on
			// the settings.
			tls: { spkiPins: spkiPins === null ? null : spkiPins.length, pinned: spkiPins !== null },
			officialBase,
			timeoutMs: normalizeTimeout("timeoutMs", raw.timeoutMs, 10000),
			loginTimeoutMs: normalizeTimeout("loginTimeoutMs", raw.loginTimeoutMs, 8000),
			// Derived fields on the read leaves (CLDMV/lib-unifi#31); on unless turned off.
			enrich: enrich !== false,
			userAgent: "@cldmv/lib-unifi"
		},
		spkiPins
	};
}

/**
 * The secrets a refused address must not show, read from the configuration without running any of the caller's code: own data
 * properties only, so a getter, a function (the credentials may be one) or an odd value counts as nothing known, and nothing throws.
 * A session or a token does not exist yet at this point; only `credentials.apiKey` and `credentials.legacy.password` do.
 * @param {unknown} raw
 * @returns {string[]}
 */
function knownSecrets(raw) {
	const own = (object, key) => {
		if (object === null || typeof object !== "object") return undefined;
		try {
			const descriptor = Object.getOwnPropertyDescriptor(object, key);
			return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
		} catch {
			// A proxy whose trap throws: nothing is known.
			return undefined;
		}
	};
	const credentials = own(raw, "credentials");
	const found = [own(credentials, "apiKey"), own(own(credentials, "legacy"), "password")];
	return found.filter((value) => typeof value === "string").flatMap((value) => (value.trim() === value ? [value] : [value, value.trim()]));
}

/**
 * The settings half of `resolveConfig`, for callers that take a caller's fetch only.
 * @param {Parameters<typeof resolveConfig>[0]} [raw]
 * @returns {ReturnType<typeof resolveConfig>["settings"]}
 * @throws {ConfigError} as `resolveConfig`
 */
export function normalizeConfig(raw = {}) {
	return resolveConfig(raw).settings;
}

/**
 * Normalizes the factory's credentials to the sealed shape. Neither
 * credential is required: a caller may compose the library for dry-run
 * planning before credentials exist — reads and sends fail with typed errors
 * until either an apiKey or a full legacy username/password pair is given.
 *
 * @param {{ credentials?: { apiKey?: string, legacy?: { username?: string, password?: string } } }} raw
 * @returns {{ apiKey: string|null, legacy: { username: string|null, password: string|null } }}
 * @throws {ConfigError} CONFIG_API_KEY_INVALID: the key holds a character a header value cannot carry (the message never holds the key)
 */
export function normalizeCredentials(raw = {}) {
	const legacy = raw?.credentials?.legacy ?? {};
	const apiKey =
		typeof raw?.credentials?.apiKey === "string" && raw.credentials.apiKey.trim() !== "" ? raw.credentials.apiKey.trim() : null;
	// A key is a header value: tab, printable ASCII and the characters up to U+00FF. Anything else is refused, and never echoed.
	if (apiKey !== null && /[^\t\x20-\x7e\x80-\xff]/.test(apiKey)) {
		throw new ConfigError(
			"CONFIG_API_KEY_INVALID",
			"credentials.apiKey holds a character a header value cannot carry (the value is not echoed)"
		);
	}
	return {
		apiKey,
		legacy: {
			username: typeof legacy.username === "string" && legacy.username.trim() !== "" ? legacy.username.trim() : null,
			password: typeof legacy.password === "string" ? legacy.password : null
		}
	};
}
