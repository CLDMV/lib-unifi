/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/errors.mjs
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

/**
 * @fileoverview Typed errors for the UniFi library. Every failure the library
 * raises is one of these classes, so callers can branch on `error.code`
 * instead of string matching. `process.exit` paths from unifi-cli's
 * `lib/api/request/request.mjs` and `lib/api/login/login.mjs` become typed
 * errors here — the library never exits the process.
 */

/**
 * The bodies an error carries off the enumerable surface (`ApiError.body`, `BatchError.answers`), keyed per error. A module-level WeakMap
 * behind a GETTER ON THE PROTOTYPE is what keeps them off `util.inspect` with `showHidden` too (lib-unifi#68 S6): `showHidden` lists
 * non-enumerable own data properties but never walks prototype getters.
 * @type {WeakMap<object, unknown>}
 */
const HIDDEN_FIELDS = new WeakMap();

/** Base class for every error the library raises. */
export class UnifiError extends Error {
	/** @param {string} code machine-readable code, e.g. "AUTH_LOGIN_FAILED" */
	constructor(code, message, options = {}) {
		super(message, options);
		this.name = new.target.name;
		this.code = code;
	}
}

/** Factory configuration problems: a missing baseUrl, a non-function fetch. */
export class ConfigError extends UnifiError {}

/** Legacy login failures: both the UniFi OS and the legacy attempt refused. */
export class AuthError extends UnifiError {
	constructor(code, message, options = {}) {
		super(code, message, options);
		this.attempts = options.attempts ?? null;
	}
}

/**
 * A controller answered with a non-2xx status or an unusable body. Two legacy
 * failures arrive inside a 2xx answer — a `meta.rc: "error"` envelope, and a
 * `/v2/api/` body carrying an `errorCode` — so `status` can be a 2xx value:
 * branch on the error's `code`/`controllerCode`, not on `status >= 400`.
 */
export class ApiError extends UnifiError {
	/**
	 * @param {number|null} status HTTP status, null when the request never got one
	 * @param {string|null} controllerCode the controller's own error code
	 *   (Integration API `code`, legacy `meta.msg`, a v2 `errorCode`, or null)
	 * @param {unknown} [options.body] the console's parsed answer. It is kept off the enumerable surface — whatever the console echoed,
	 *   passwords included — so printing the error, `JSON.stringify`, a plain `util.inspect` and a `showHidden` one never show it;
	 *   `error.body` reads it.
	 */
	constructor(status, controllerCode, message, options = {}) {
		super("API_ERROR", message, options);
		this.status = status ?? null;
		this.controllerCode = controllerCode ?? null;
		this.method = options.method ?? null;
		this.url = options.url ?? null;
		HIDDEN_FIELDS.set(this, options.body === undefined ? null : options.body);
	}

	/** The console's parsed answer, read off the hidden-fields map: `error.body`. */
	get body() {
		return HIDDEN_FIELDS.get(this) ?? null;
	}
}

/**
 * The transport itself failed: the injected fetch threw or the body was unusable. When the console's answer was not JSON, the raw text
 * rides the error as `body` — kept off the enumerable surface (whatever the console echoed, passwords included), so printing the error,
 * `JSON.stringify`, a plain `util.inspect` and a `showHidden` one never show it; `error.body` reads it. The failed request's `status`,
 * `method` and `url` ride the error as ordinary fields, as `ApiError`'s do.
 */
export class TransportError extends UnifiError {
	/** The console's raw answer text, read off the hidden-fields map: `error.body`. Null when the answer was never set. */
	get body() {
		return HIDDEN_FIELDS.get(this) ?? null;
	}
}

/** The probed capability for an operation is unavailable (or no credentials cover it). */
export class CapabilityError extends UnifiError {
	constructor(code, message, options = {}) {
		super(code, message, options);
		this.capability = options.capability ?? null;
		this.hint = options.hint ?? null;
		// Why the capability is unavailable, when the probe knows (e.g. `dns.forward`: "dns-unread", "version-unread", "version-too-old").
		this.reason = options.reason ?? null;
	}
}

/** A caller passed something the library cannot build a request from. */
export class ValidationError extends UnifiError {}

/**
 * Controller address detection (`detectController`) found nothing usable on this host: no default
 * gateway, no qualifying interface, a gateway that is not a plain IPv4 address, a reader that failed
 * (the reader's own error is the `cause`) or a platform with no built-in gateway reader. Codes:
 * DETECT_NO_GATEWAY, DETECT_GATEWAY_INVALID, DETECT_NO_INTERFACE, DETECT_READ_FAILED,
 * DETECT_UNSUPPORTED_PLATFORM. Bad options (port, source, reader) are a `ValidationError` instead.
 */
export class DetectError extends UnifiError {}

/**
 * A multi-request batch stopped partway: some rows were sent and accepted, one failed, and the
 * rest were not sent. `created` lists the accepted rows as `{ index, name, _id }` (never the
 * controller's answers, which can echo secrets such as `x_password`), `failedIndex` the row that
 * failed (its error is the `cause`), `total` the batch size. When `cause` is a `TransportError`
 * the failed row's state is unknown (the controller may have accepted it): re-list before retrying.
 * The console's answer to each request sent rides the error as `answers` (non-enumerable, off
 * `util.inspect` with `showHidden` too) — one per request, the failed one included; those bodies
 * can echo passwords too.
 */
export class BatchError extends UnifiError {
	/**
	 * @param {string} message
	 * @param {{ created: object[], failedIndex: number, total: number, answers?: { status: number|null, body: unknown }[], cause?: unknown }} options
	 *   `answers` is the console's answer to each request that was sent, in order, the failed one included (its `status` and `body` are
	 *   null when no answer arrived). It is kept off the enumerable surface — those bodies can echo passwords — so printing the error,
	 *   `JSON.stringify`, a plain `util.inspect` and a `showHidden` one never show them; `error.answers` reads them.
	 */
	constructor(message, options) {
		super("BATCH_PARTIAL", message, { cause: options.cause });
		this.created = options.created;
		this.failedIndex = options.failedIndex;
		this.total = options.total;
		HIDDEN_FIELDS.set(this, options.answers ?? []);
	}

	/** The console's answer to each request sent, read off the hidden-fields map: `error.answers`. */
	get answers() {
		return HIDDEN_FIELDS.get(this) ?? [];
	}
}

/**
 * `clients.fixed.ip.set` tried both payload forms and the controller rejected both (the second form is only tried after a 400 or an error envelope on the first). `attempts` lists
 * each try, in order, as plain data `{ form, code, status, controllerCode, message }` (`form` is
 * "with-network-id" or "without-network-id"); it never carries a request body. A transport error is
 * not collected here: the write state is unknown after one, so it is rethrown as it is. `writeState` is the classifier's reading of the plain form's answer:
 * `"not-applied"` after any refusal or 4xx answer, and `"unknown"` after a 5xx (re-read the client record before retrying).
 */
export class FixedIpWriteError extends UnifiError {
	/**
	 * @param {string} message
	 * @param {{ attempts: object[], cause?: unknown }} options
	 */
	constructor(message, options) {
		super("FIXED_IP_WRITE_FAILED", message, { cause: options.cause });
		this.attempts = options.attempts;
	}
}

/**
 * The key a TLS connection presented matched none of the configured SPKI pins (or no key could be read).
 * Never wrapped into another error and never retried: the connection was refused before one byte of the
 * request was written. Codes: TLS_PIN_MISMATCH, TLS_PIN_NO_CERTIFICATE (no certificate, a resumed session
 * or an unreadable certificate), TLS_PIN_NOT_HTTPS. `observedPin` is the key's own pin (`sha256/<base64>`,
 * public, safe to show) or null; `host` and `port` name the endpoint. The configured pin values, the path,
 * the headers and the body are never on it.
 */
export class TlsPinError extends UnifiError {
	/**
	 * @param {string} code
	 * @param {string} message
	 * @param {{ observedPin?: string|null, host?: string|null, port?: number|null, cause?: unknown }} [options]
	 */
	constructor(code, message, options = {}) {
		super(code, message, options);
		this.observedPin = options.observedPin ?? null;
		this.host = options.host ?? null;
		this.port = options.port ?? null;
	}
}

/**
 * Finds a `TlsPinError` in an error or its `cause` chain (at most four links deep). A pin error is
 * rethrown as it is wherever a catch would otherwise convert, retry or swallow an error.
 * @param {unknown} err
 * @returns {TlsPinError|null}
 */
export function findTlsPinError(err) {
	let current = err;
	for (let depth = 0; depth <= 4 && current; depth++) {
		if (current.name === "TlsPinError" && typeof current.code === "string" && current.code.startsWith("TLS_PIN_")) return current;
		current = current.cause;
	}
	return null;
}

/** The class names the type guard recognizes across instance boundaries. */
const UNIFI_ERROR_NAMES = new Set([
	"UnifiError",
	"ConfigError",
	"AuthError",
	"ApiError",
	"TransportError",
	"CapabilityError",
	"ValidationError",
	"BatchError",
	"FixedIpWriteError",
	"DetectError",
	"TlsPinError"
]);

/**
 * Type guard. Optionally matches on the machine-readable code. instanceof
 * alone is not enough — a caller (and a test) may hold an error across a
 * slothlet instance boundary, where the class identity is a different module
 * copy — so the name+code shape is the stable contract.
 * @param {unknown} err
 * @param {string} [code]
 * @returns {boolean}
 */
export function isUnifiError(err, code) {
	// instanceof alone is not enough: a caller (and a test) may hold the error
	// across a slothlet instance boundary, where the class identity is a
	// different module copy. The name+code shape is the stable contract.
	const shaped = err instanceof Error && UNIFI_ERROR_NAMES.has(err.name) && typeof err.code === "string";
	if (!shaped) return false;
	return code === undefined || err.code === code;
}

/**
 * Stores a value in an error's hidden-fields map — the same map the `body`/`answers` getters read — instead of an own property, so the
 * value stays off `util.inspect` with `showHidden` too. Callers outside this module attach hidden fields with this, never with
 * `defineProperty`.
 * @param {Error} error
 * @param {unknown} value
 * @returns {Error} the same error
 */
export function setHiddenField(error, value) {
	HIDDEN_FIELDS.set(error, value);
	return error;
}
