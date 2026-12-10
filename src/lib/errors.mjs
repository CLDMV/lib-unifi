/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/errors.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T13:31:15-08:00 (1796851875)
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
	 */
	constructor(status, controllerCode, message, options = {}) {
		super("API_ERROR", message, options);
		this.status = status ?? null;
		this.controllerCode = controllerCode ?? null;
		this.method = options.method ?? null;
		this.url = options.url ?? null;
	}
}

/** The transport itself failed: the injected fetch threw or the body was unusable. */
export class TransportError extends UnifiError {}

/** The probed capability for an operation is unavailable (or no credentials cover it). */
export class CapabilityError extends UnifiError {
	constructor(code, message, options = {}) {
		super(code, message, options);
		this.capability = options.capability ?? null;
		this.hint = options.hint ?? null;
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
 */
export class BatchError extends UnifiError {
	/**
	 * @param {string} message
	 * @param {{ created: object[], failedIndex: number, total: number, cause?: unknown }} options
	 */
	constructor(message, options) {
		super("BATCH_PARTIAL", message, { cause: options.cause });
		this.created = options.created;
		this.failedIndex = options.failedIndex;
		this.total = options.total;
	}
}

/**
 * `clients.fixed.ip.set` tried both payload forms and the controller rejected both (the second form is only tried after a 400 or an error envelope on the first). `attempts` lists
 * each try, in order, as plain data `{ form, code, status, controllerCode, message }` (`form` is
 * "with-network-id" or "without-network-id"); it never carries a request body. A transport error is
 * not collected here: the write state is unknown after one, so it is rethrown as it is.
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
	"DetectError"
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
