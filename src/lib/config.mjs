/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/config.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T08:59:41-08:00 (1796835581)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { ConfigError } from "./errors.mjs";
import { redactUserinfo } from "./redact.mjs";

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
function normalizeOfficialBase(value) {
	if (value === undefined || value === null) return OFFICIAL_BASE_PATH;
	const text = typeof value === "string" ? value.trim() : null;
	if (text === "") return OFFICIAL_BASE_PATH;
	if (text === null || !OFFICIAL_BASE_PATH_SHAPE.test(text)) {
		const shown = typeof value === "string" ? JSON.stringify(redactUserinfo(value)) : `a ${typeof value}`;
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
function normalizeTimeout(name, value, fallback) {
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback;
	if (!Number.isInteger(value) || value > MAX_TIMEOUT_MS) {
		throw new ConfigError("CONFIG_TIMEOUT_INVALID", `${name} must be an integer from 1 to ${MAX_TIMEOUT_MS} (milliseconds): got ${value}`);
	}
	return value;
}

/**
 * Normalizes and validates the factory's non-secret settings. Throws
 * ConfigError on anything the library cannot build requests from.
 *
 * @param {{
 *   baseUrl: string,
 *   fetch: typeof fetch,
 *   site?: string,
 *   officialBase?: string,
 *   timeoutMs?: number,
 *   loginTimeoutMs?: number,
 * }} raw
 * @returns {{
 *   baseUrl: string, origin: string, fetch: typeof fetch, site: string,
 *   tls: { spkiPins: number|null }, officialBase: string,
 *   timeoutMs: number, loginTimeoutMs: number, userAgent: string,
 * }} the settings — `baseUrl` is the parsed ORIGIN (review S-1); no credential
 *   value on it; `tls.spkiPins` carries only the COUNT of configured pins
 *   (pinning is the injected fetch's business, and the values are never
 *   reported anywhere)
 */
export function normalizeConfig(raw = {}) {
	if (typeof raw?.baseUrl !== "string" || raw.baseUrl.trim() === "") {
		throw new ConfigError("CONFIG_BASE_URL_REQUIRED", 'createUnifi requires a `baseUrl`, e.g. "https://192.0.2.1"');
	}
	if (typeof raw.fetch !== "function") {
		throw new ConfigError("CONFIG_FETCH_REQUIRED", "createUnifi requires an injected `fetch` — the library never opens sockets itself");
	}

	let baseUrl = raw.baseUrl.trim();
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
	// Every echo below goes through the redaction (CLDMV/lib-unifi#18): userinfo
	// is refused above all else, but a value that hides it somewhere the parser
	// does not read as userinfo (a backslash form, an `@` in a query) must not
	// carry it into a message either.
	const shown = JSON.stringify(redactUserinfo(raw.baseUrl));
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
		throw new ConfigError("CONFIG_BASE_URL_QUERY", `baseUrl must be the console origin only — a query is not supported: ${shown}`);
	}
	if (parsed.hash !== "") {
		throw new ConfigError("CONFIG_BASE_URL_FRAGMENT", `baseUrl must be the console origin only — a fragment is not supported: ${shown}`);
	}
	if (parsed.protocol !== "https:") {
		throw new ConfigError(
			"CONFIG_BASE_URL_SCHEME",
			`baseUrl must be https — the API key and the login body must not cross plain http: ${shown}`
		);
	}
	// The origin only: the API prefixes are the library's own, so a baseUrl
	// carrying a path has nothing to attach them to (review S-A) — an empty
	// segment ("https://h//") is a path too (r6 nit).
	if (parsed.pathname !== "" && parsed.pathname !== "/") {
		throw new ConfigError("CONFIG_BASE_URL_PATH", `baseUrl must name the console origin only — a path is not supported: ${shown}`);
	}
	const origin = parsed.origin;
	const officialBase = normalizeOfficialBase(raw.officialBase);

	return {
		// The ORIGIN only (review S-1): a bare `?` or `#` parses to an empty
		// search/hash and slips past the refusals above, but the raw string must
		// not be stored — concatenated into a request URL its `?` turns the whole
		// path into a query and the credentialed request lands on `GET /`.
		baseUrl: origin,
		origin,
		fetch: raw.fetch,
		site: typeof raw.site === "string" && raw.site.trim() !== "" ? raw.site.trim() : "default",
		// TLS pinning is the injected fetch's business (the caller binds it); the
		// library only counts the configured pins so capabilities() can report
		// that pinning was asked for. The pin VALUES are not stored anywhere.
		tls: { spkiPins: Array.isArray(raw.tls?.spkiPins) ? raw.tls.spkiPins.length : null },
		officialBase,
		timeoutMs: normalizeTimeout("timeoutMs", raw.timeoutMs, 10000),
		loginTimeoutMs: normalizeTimeout("loginTimeoutMs", raw.loginTimeoutMs, 8000),
		userAgent: "@cldmv/lib-unifi"
	};
}

/**
 * Normalizes the factory's credentials to the sealed shape. Neither
 * credential is required: a caller may compose the library for dry-run
 * planning before credentials exist — reads and sends fail with typed errors
 * until either an apiKey or a full legacy username/password pair is given.
 *
 * @param {{ credentials?: { apiKey?: string, legacy?: { username?: string, password?: string } } }} raw
 * @returns {{ apiKey: string|null, legacy: { username: string|null, password: string|null } }}
 */
export function normalizeCredentials(raw = {}) {
	const legacy = raw?.credentials?.legacy ?? {};
	return {
		apiKey: typeof raw?.credentials?.apiKey === "string" && raw.credentials.apiKey.trim() !== "" ? raw.credentials.apiKey.trim() : null,
		legacy: {
			username: typeof legacy.username === "string" && legacy.username.trim() !== "" ? legacy.username.trim() : null,
			password: typeof legacy.password === "string" ? legacy.password : null
		}
	};
}
