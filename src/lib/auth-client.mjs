/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/auth-client.mjs
 *	@Date: 2026-11-28T05:20:00-08:00 (1795872000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T20:45:32-08:00 (1797137132)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { ApiError, AuthError, CapabilityError, TransportError, ValidationError, findTlsPinError, setHiddenField } from "./errors.mjs";
import {
	CONTROL_PATH,
	PROXY_NETWORK_PATH,
	PROXY_PROTECT_PATH,
	UNIFI_OS_PREFIX,
	appState,
	isLoginRedirect,
	isProxyNotFoundAnywhere,
	loginAttempt as consoleLoginAttempt
} from "./drivers/unifi-os/console.mjs";
import { LEGACY_PREFIX, loginAttempt as standaloneLoginAttempt } from "./drivers/unifi-os/standalone.mjs";
import { BOOTSTRAP_PATH, PROTECT_PREFIX } from "./drivers/protect/base.mjs";
import { SITES_PATH, SYSINFO_PATH } from "./drivers/network/controller/base.mjs";
import { joinSiteUrl, resolveUrl } from "./url.mjs";
import { fillTemplate } from "./endpoints.mjs";
import { v2CodesOf } from "./classify.mjs";
import { dropBody } from "./http.mjs";
import { ANSWER_STATUS_BOX, noteAnswerStatus } from "./answer-status.mjs";
import { ROWS } from "./rows/table.mjs";
import { deriveLegacyPlans, deriveOfficialPlans, OFFICIAL_QUERY_SLOTS } from "./rows/plans.mjs";

/**
 * @fileoverview The auth transports — where the credentials live. The factory
 * (`createUnifi`) calls `createLegacyAuth` and `createOfficialTransport` once
 * per composed instance and registers the returned closures in the
 * module-private registry (src/lib/registry.mjs, keyed by slothlet's runtime
 * instanceID); the composed context carries no transport at all. The API key
 * and the legacy account's username and password are closed over and are
 * reachable only through those closures — and the closures answer ROUTE-TABLE
 * LEAF NAMES only (the r4 design: the closure owns the route table, so even a
 * leaked transport can do nothing a leaf cannot — a caller never passes a
 * URL, a method or a path template; the closure decides them from the leaf
 * name, validates every id slot itself, and owns the dry-run gate). The
 * session/detection operations the probe needs are route names too
 * (`session.login`, `session.meta`, `session.setMeta`, `session.clearAll`,
 * and the fixed-path `detect.*` routes) — the registered entry carries only
 * the route-table dispatches, so none of them is a property on any handed-out
 * object (review M-1), and `login`'s answer is a summary that never carries
 * the cookies or the CSRF token.
 *
 * Origin confinement (M-A): every fetch that carries a credential is pinned to
 * the configured controller origin AND runs with `redirect: "manual"` — the
 * r3 review showed undici following a cross-origin redirect with the API key
 * and CSRF token still attached, and a 307 replaying the login body. The
 * login takes no host override — the credentials can only go to `baseUrl`
 * (UniFi OS attempt on the baseUrl's own port, legacy fallback on `:8443`,
 * both built with `new URL()` so an IPv6 literal or a custom port survives).
 * Every id slot is coerced to a string ONCE in `call()` and every later read
 * (refusal, substitution, plan) uses that one copy (review M-4) — an id whose
 * `toString` changes between reads can never pass the refusal and resolve
 * differently on the wire. Endpoints are coerced to a string ONCE and
 * resolved exclusively over the endpoint table — the absolute-URL passthrough
 * is gone (the r3 review's toString route).
 *
 * `setMeta` writes detection metadata only: session fields (the cookie, the
 * CSRF token, the origin the login succeeded on) are written by `login` alone,
 * so no reachable path can point the session at another origin.
 *
 * The login is the port of unifi-cli's `lib/api/login/login.mjs`; its two
 * variants — the UniFi OS attempt on `:443` and the legacy fallback on
 * `:8443` with the `unifises` cookie and a Referer header — are the UniFi OS
 * drivers' own (lib-unifi#63 step 6), asked by name and run here; the
 * request path is the port of `lib/api/request/request.mjs`
 * (cookie + CSRF headers, self re-login on a missing session and once on a
 * 401). The offline/skip-login cache read becomes fixture replay in the test
 * harness; `process.exit` paths become typed errors.
 *
 * Both closures carry a `close()` (r6 M-1/M-3): the terminal step of a
 * genuine shutdown — the factory's `revoke` calls it. It nulls the
 * credentials, clears every session and (official) the cached site id, so
 * nothing in the closure can authenticate afterwards; a subsequent login
 * attempt is refused with `shutdownRefusal()`. Both closures also carry a
 * `closed` flag `close()` sets (r7 M-1 the in-flight half, r8 M-1 the
 * mid-dispatch half, r8 N-1 the detection half): `login`, `send`, `call`,
 * `setSession`, `detectCheck` and `detectHost` check it at EVERY await
 * boundary (and `detectCheck` right after its fixed path is built — it has no
 * await of its own before the fetch; `detectHost` before each of its three
 * requests), so a login or 401 re-login already on the wire when
 * the shutdown lands is refused at the next boundary — no `setSession`
 * refill, no step-2 password POST, no re-login, no retry, and a detect
 * dispatch after the shutdown sends nothing. A dispatch
 * whose CALLER code runs the shutdown mid-flight is refused too (r8 M-1):
 * each `send` serializes the request body — and the official query string —
 * into locals FIRST (`JSON.stringify` and `String(v)` are the one place
 * caller code runs inside a send: a hostile `toJSON` or `toString`), THEN
 * checks `closed`, and only then reads the session or API key into the
 * headers and invokes `fetch` — no caller code in between, so nothing
 * credentialed, and nothing at all, goes out after the shutdown even then
 * (the tailscale r3 member-read lesson: the fetch reference itself is read
 * only at that last point too). `shutdownRefusal()` (below) is the one
 * error every refused path answers, shared with the entry in src/index.mjs.
 */

/**
 * The refusal every closed path answers once the instance is terminally shut
 * down (r6/r7 M-1): the entry refuses its dispatches, and the legacy closure
 * refuses an in-flight login, re-login, retry or session write. One factory,
 * one message — the entry in src/index.mjs imports it, so a caller catching
 * on the code or the message catches every refusal of a shut-down instance.
 * `dispatchedRoute` is set only for a refusal raised after a request was handed to fetch (the answer arrived after the shutdown), and
 * names the row of that request. The classifier reads it for a write row only when it equals the row, so a read made on the way to a
 * write (the official network update reads the stored network first) does not make the write look sent. The field is internal: it is not
 * enumerable, so it never shows in a serialized error. Every refusal before a dispatch stays `not-applied`.
 * @param {{ dispatchedRoute?: string|null }} [options]
 * @returns {TransportError}
 */
export const shutdownRefusal = ({ dispatchedRoute = null } = {}) => {
	const error = new TransportError(
		"TRANSPORT_NOT_REGISTERED",
		"the instance is shut down — its transports are closed and its credentials are gone; compose a fresh instance with createUnifi()"
	);
	if (typeof dispatchedRoute === "string") Object.defineProperty(error, "dispatchedRoute", { value: dispatchedRoute, enumerable: false });
	return error;
};

/** The Integration API's maximum page size; larger values are silently clamped. */
export const PAGE_LIMIT = 200;

/** The legacy endpoint-table routes the legacy transport answers by leaf name, generated from the row table (`rows/plans.mjs`) — NULL-PROTOTYPE, so a prototype name (`constructor`, `toString`, `__proto__`) never resolves as a route (r6 nit). */
const LEGACY_PLANS = Object.assign(Object.create(null), deriveLegacyPlans(ROWS));

/** The official Integration API routes the official transport answers by leaf name, generated from the row table (`rows/plans.mjs`) — NULL-PROTOTYPE, so a prototype name never resolves as a route (r6 nit). */
const OFFICIAL_PLANS = Object.assign(Object.create(null), deriveOfficialPlans(ROWS));

/**
 * Validates one path-substitution slot: a missing, empty, `.` or `..` value is
 * refused — an unrefused `..` normalizes onto the parent resource (review
 * S-B), and a missing id used to send `DELETE …/{id}` literally. A
 * slash-carrying id stays inside its one segment: the template substitution
 * percent-encodes it (the committed S-B dry-run contract), so it can never
 * resolve onto a neighbouring path.
 * @param {string} leafName the route-table leaf name (for the error message)
 * @param {string} slot the template slot name
 * @param {unknown} value the caller's value
 */
function requireId(leafName, slot, value) {
	if (value === undefined || value === null || String(value).trim() === "" || String(value) === "." || String(value) === "..") {
		throw new ValidationError(
			"VALIDATION_ID_REQUIRED",
			`the ${slot} path segment is required for ${leafName} ("." and ".." would target the parent resource — refused)`
		);
	}
}

/**
 * The query string of an official request (no leading `?`): every defined value percent-encoded, in key order. One encoder serves the
 * paged reads, the required query slots and the dry-run plan, so a plan shows the exact string a send would carry.
 * @param {Record<string, unknown>|null|undefined} query
 * @returns {string}
 */
function encodeQuery(query) {
	return query
		? Object.entries(query)
				.filter(([, v]) => v !== undefined && v !== null)
				.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
				.join("&")
		: "";
}

/**
 * Coerces a caller-supplied id slot to a string EXACTLY ONCE (review M-4).
 * Every later read — the refusal, the template substitution, the dry-run
 * plan — uses the returned copy, so an id whose `toString` changes between
 * reads cannot pass the refusal as one value and reach the wire as another.
 * Undefined and null pass through (they are refused downstream as missing).
 * @param {unknown} value
 * @returns {string|undefined|null}
 */
function coerceId(value) {
	return value === undefined || value === null ? value : String(value);
}

/** The row table by id (null-prototype: a prototype name is never a row). Data only; the closures read `lane`, `method`, `path` and `prefix`. */
const ROW_BY_ID = Object.freeze(Object.assign(Object.create(null), Object.fromEntries(ROWS.map((row) => [row.id, row]))));

/**
 * Looks a row up for a dispatch that names one (`call(leaf, { row })`). A row id is a table key and nothing more: the closure answers it
 * only when the row belongs to the leaf it was asked for and to this closure's lane, is ready to send and sends a request of its own.
 * The id is coerced to a string ONCE (review M-4) and never echoed in the refusal.
 * @param {string} leafName the route-table leaf the dispatch names
 * @param {unknown} rowId the caller's row id
 * @param {"legacy"|"official"} lane the dispatching closure's lane
 * @returns {import("./rows/table.mjs").Row}
 * @throws {ValidationError} VALIDATION_ROW when no such row serves this leaf on this lane
 */
function rowFor(leafName, rowId, lane) {
	const row = ROW_BY_ID[String(rowId)];
	if (!row || row.op !== leafName || row.lane !== lane || row.ready !== true || row.derived === true || typeof row.path !== "string") {
		throw new ValidationError("VALIDATION_ROW", `no sendable ${lane} row of ${JSON.stringify(leafName)} answers that row id`);
	}
	return row;
}

/** Tags an error from a row's own request with the row id, so the walk can tell a refused route from any other failure. */
function tagRoute(error, routeId) {
	if (routeId) error.route = routeId;
	return error;
}

/** The most a data answer may hold (legacy and official): above the largest real list a controller sends (a device row runs to tens of KB), far below what could exhaust memory. Not configurable. */
const MAX_BODY_BYTES = 64 * 1024 * 1024;
/** The most of a host detection answer that is read: the markers (the `Cannot GET /api` text, the start page marks, the JSON error) are a few bytes; the rest is dropped. */
const MAX_DETECT_BODY_BYTES = 65536;
/** The most of an answer that is not JSON kept ON the error (lib-unifi#63 step 7a): the page is evidence, never quoted in the message, and 64 KB is far more than any start page or error page needs. */
const MAX_ERROR_BODY_BYTES = 64 * 1024;

/**
 * The error a 2xx answer whose text is not JSON throws (lib-unifi#63 step 7a): the route spoke, its answer is just not the API's. It
 * carries the route (`route`, tagged by the caller), the status, and a `bodyKind` (`html` or `other`). The answer rides on the
 * hidden-fields map (#68's mechanism — an own property, even a non-enumerable one, shows in a `showHidden` inspect), behind the
 * `body` getter, cut at {@link MAX_ERROR_BODY_BYTES} with `bodyCut` saying so; the message names the shape without quoting any of it.
 * @param {string} what "answered 200"-style context
 * @param {string} text the answer's text
 * @param {number} status the 2xx status the answer came with
 * @returns {TransportError}
 */
function bodyNotJsonError(what, text, status) {
	const kind = text.trimStart().startsWith("<") ? "html" : "other";
	const bytes = Buffer.byteLength(text);
	const error = new TransportError("TRANSPORT_BODY_NOT_JSON", `${what} with ${kind} instead of JSON`);
	error.status = status;
	error.bodyKind = kind;
	// The cut is in BYTES (lib-unifi#63 step 7a S7-6): a `text.slice` cuts characters and can keep about three times the limit in
	// multibyte text, and it can split a surrogate pair. The cut steps back to a UTF-8 boundary (r2 L1) — a lead byte starts a
	// sequence, a continuation byte never does — so the stored string is exactly `bodyCut.kept` bytes, with no replacement character
	// at the edge. The answer rides on the hidden-fields map like `TRANSPORT_BODY_UNPARSEABLE`'s raw text (lib-unifi#68's rule,
	// restored r2 H1): an own property, even a non-enumerable one, shows in a `showHidden` inspect, and the map does not.
	let kept = text;
	let cut = null;
	if (bytes > MAX_ERROR_BODY_BYTES) {
		const raw = Buffer.from(text, "utf8");
		let end = MAX_ERROR_BODY_BYTES;
		while (end > 0 && (raw[end] & 0xc0) === 0x80) end--;
		cut = end;
		kept = raw.subarray(0, end).toString("utf8");
	}
	setHiddenField(error, kept);
	Object.defineProperty(error, "bodyCut", {
		value: cut === null ? null : { bytes, kept: cut },
		enumerable: false
	});
	return error;
}

/**
 * Reads an async-iterable body (a Node `Readable`) as text under the same cap as the web-stream reader: past `limit` the stream is
 * destroyed and the read fails, or with `truncate` returns what was read.
 * @param {AsyncIterable<Uint8Array|string>} body
 * @param {number} limit bytes
 * @param {boolean} truncate
 * @param {() => Error} tooLarge
 * @returns {Promise<string>}
 */
async function readIterableText(body, limit, truncate, tooLarge) {
	const decoder = new TextDecoder();
	let text = "";
	let size = 0;
	const release = () => {
		try {
			body.destroy?.();
		} catch {
			// Nothing left to release.
		}
	};
	try {
		for await (const piece of body) {
			const value = typeof piece === "string" ? Buffer.from(piece) : piece;
			const room = limit - size;
			if (value.byteLength > room) {
				text += decoder.decode(value.subarray(0, room));
				release();
				if (truncate) return text;
				throw tooLarge();
			}
			size += value.byteLength;
			text += decoder.decode(value, { stream: true });
		}
	} catch (err) {
		release();
		throw err;
	}
	return text + decoder.decode();
}

/**
 * Reads a response body as text, at most `limit` bytes: a declared `Content-Length` over the limit fails before anything is read, and
 * a stream that grows past it is cancelled and fails. Both are a `TransportError` with code `TRANSPORT_BODY_TOO_LARGE`. A response with
 * no body stream (a fetch-like that only offers `text()`) is read through `text()` and checked afterwards: the limit cannot bound what
 * such a fetch buffers. The request's own timeout bounds how long the read can take.
 * @param {Response} res
 * @param {number} limit bytes
 * @param {{ truncate?: boolean }} [options] `truncate`: past the limit, cancel the rest and return what was read instead of failing
 * @returns {Promise<string>}
 * @throws {TransportError} TRANSPORT_BODY_TOO_LARGE
 */
async function readBodyText(res, limit, { truncate = false } = {}) {
	const tooLarge = () => new TransportError("TRANSPORT_BODY_TOO_LARGE", `response body is over ${limit} bytes`);
	const declared = Number(res.headers?.get?.("content-length"));
	if (!truncate && Number.isFinite(declared) && declared > limit) {
		dropBody(res);
		throw tooLarge();
	}
	const body = res.body;
	if (body && typeof body.getReader !== "function" && typeof body[Symbol.asyncIterator] === "function") {
		return readIterableText(body, limit, truncate, tooLarge);
	}
	if (!body || typeof body.getReader !== "function") {
		const text = typeof res.text === "function" ? String((await res.text()) ?? "") : "";
		if (Buffer.byteLength(text) > limit) {
			if (truncate) return text.slice(0, limit);
			throw tooLarge();
		}
		return text;
	}
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let text = "";
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		const room = limit - size;
		if (value.byteLength > room) {
			text += decoder.decode(value.subarray(0, room));
			reader.cancel().catch(() => {});
			if (truncate) return text;
			throw tooLarge();
		}
		size += value.byteLength;
		text += decoder.decode(value, { stream: true });
	}
	return text + decoder.decode();
}

/**
 * Builds the per-instance legacy auth closure.
 *
 * @param {{
 *   fetch: typeof fetch,
 *   credentials: { username: string|null, password: string|null },
 *   baseUrl: string, site: string,
 *   timeoutMs: number, loginTimeoutMs: number, userAgent: string,
 * }} auth
 * @returns {{
 *   call: (leafName: string, args?: object) => Promise<any>,
 *   close: () => void,
 * }}
 *   `call` answers the LEGACY_PLANS route-table names plus the reserved
 *   session/detection routes (`session.login`, `session.meta`,
 *   `session.setMeta`, `session.clearAll`, `detect.sysinfo`, `detect.sites`,
 *   `detect.bootstrap`, `detect.status`, `detect.host`). Everything else — the credentials, the session
 *   state, the login — is behind those route names inside this closure; the
 *   registered entry (src/lib/registry.mjs) carries the dispatches only.
 *   `close` is the shutdown's terminal step: the credentials and every
 *   session are dropped and the closure's `closed` flag goes up, so nothing
 *   here can authenticate afterwards — and an in-flight login, re-login or
 *   send is refused at every await boundary (r7 M-1).
 */
export function createLegacyAuth(auth) {
	// The secret state: the legacy account, and the per-site session (cookies,
	// CSRF token, the origin the login succeeded on) plus the detection metadata
	// the probe writes back.
	const sessions = new Map();

	// Set by `close()` (r7 M-1, the in-flight half): once true, every await
	// boundary in `login`, `send` and `call` refuses — a login or a 401
	// re-login already on the wire when the shutdown lands sends nothing
	// afterwards. `setSession` refuses too, so a boundary that is ever missed
	// cannot refill the cleared session map either.
	let closed = false;

	// The login epoch: bumped on every successful login (the first one and every re-login after a 401) and on `clearAll`. It only counts
	// sessions, for the reports that read `session.meta`; the row cache is NOT keyed to it (a re-login is the same connection to the same
	// controller, so it keeps the cache). A bare counter: it carries nothing about the session.
	let epoch = 0;

	const session = (siteKey) => sessions.get(siteKey || auth.site) ?? null;

	function setSession(siteKey, patch) {
		// r7 M-1 (the addendum): the closure ITSELF refuses — a late session
		// write (an in-flight login's answer that arrives after the shutdown)
		// can never refill the cleared map, even if a caller-side check were
		// ever missed.
		if (closed) throw shutdownRefusal();
		const key = siteKey || auth.site;
		sessions.set(key, { ...(sessions.get(key) ?? {}), ...patch });
	}

	/** The detection fields setMeta may write — everything else is refused. */
	const DETECTION_FIELDS = ["endpointType", "endpointVersion", "version", "hostname", "name", "deviceType"];

	/**
	 * Ends a site's login and keeps what the probe detected about the controller: a re-login is the same connection, so the version read
	 * before it still stands. The cookie, the CSRF token, the origin and the login type all go. `detectedAs` remembers the login type the
	 * fields were detected under (see `startSession`).
	 */
	function endSession(key) {
		const state = sessions.get(key);
		if (!state) return;
		const kept = Object.fromEntries(DETECTION_FIELDS.filter((field) => field in state).map((field) => [field, state[field]]));
		if (Object.keys(kept).length === 0) sessions.delete(key);
		else sessions.set(key, { ...kept, detectedAs: state.loginType ?? state.detectedAs });
	}

	/** Stores a new login. One of another type than the kept fields were detected under is a different controller, so those fields go. */
	function startSession(key, patch) {
		const detectedAs = sessions.get(key)?.detectedAs;
		if (detectedAs !== undefined && detectedAs !== patch.loginType) sessions.delete(key);
		setSession(key, { ...patch, detectedAs: undefined });
	}

	/**
	 * Logs the legacy account in and stores the session for the site. The two
	 * login variants are the drivers' own (lib-unifi#63 step 6): the UniFi OS
	 * console's attempt (on the baseUrl's own port — 443 by default) runs
	 * first, and on failure the standalone controller's attempt on `:8443`.
	 * Both URLs are built by the attempts from the configured `baseUrl` with
	 * `new URL()` — there is no host override, so the credentials can only be
	 * sent to the configured origin. The closure runs them and stores what
	 * they return; nothing here builds a login URL itself. Both attempts
	 * failing throws AuthError("AUTH_LOGIN_FAILED").
	 */
	async function login(siteKey) {
		// The `closed` check (r7/r8 M-1) comes FIRST: after a shutdown a login
		// attempt is refused with the shutdown refusal — never AUTH_NO_CREDENTIALS —
		// because `close()` has already nulled the credentials (r6 M-1/M-3 refuses
		// it here, never sent). Checked ahead of the credentials read so the
		// refusal is the answer even for the closed instance's own null state.
		if (closed) throw shutdownRefusal();
		const { username, password } = auth.credentials ?? {};
		if (!username || password === null || password === undefined) {
			throw new AuthError("AUTH_NO_CREDENTIALS", "legacy login requested but no legacy username/password was given to createUnifi");
		}

		const key = siteKey || auth.site;
		const startedAt = Date.now();
		// The attempt is frozen (step 6 review N6-2): the object holds the password and goes to both drivers, so a driver cannot
		// retarget step 2 by mutating it.
		const attempt = Object.freeze({
			fetch: auth.fetch,
			baseUrl: auth.baseUrl,
			username,
			password,
			loginTimeoutMs: auth.loginTimeoutMs,
			userAgent: auth.userAgent
		});

		// --- Step 1: the UniFi OS console driver's login (the baseUrl's own port, 443 by default) ---
		const os = await consoleLoginAttempt(attempt);
		// r7 M-1, the step-1 await boundary: the shutdown landed while the UniFi OS login was on the wire — the attempt has resolved, and
		// nothing of it is kept. Checked BEFORE the session write, so the refusal is login's own boundary (the sweep pins that frame) and
		// never a late session write's — and step 2, the password body POST to :8443, never runs.
		if (closed) throw shutdownRefusal();
		if (os.session) {
			startSession(key, os.session);
			epoch += 1;
			// The answer is a summary (review M-1): the cookies and the CSRF
			// token live in the session state and are never returned.
			return { loginType: "unifi_os" };
		}
		const osError = os.error;
		// A pin mismatch in step 1 is remembered: step 2 still tries (it sends nothing unless that port's key is pinned too),
		// and if neither step succeeds the mismatch is thrown, not an AuthError that reads as a refused password.
		const osPinError = os.pinError ?? null;

		// --- Step 2: the standalone driver's login on :8443 ---
		const legacy = await standaloneLoginAttempt(attempt);
		// r7 M-1, the step-2 await boundary: the shutdown landed while the
		// legacy attempt was on the wire — the attempt has resolved and nothing
		// of it is kept. This very throw is the answer, never AUTH_LOGIN_FAILED.
		if (closed) throw shutdownRefusal();
		if (legacy.session) {
			startSession(key, legacy.session);
			epoch += 1;
			// A summary here too — the unifises cookie stays in the session.
			return { loginType: "legacy" };
		}
		endSession(key);
		const pinFailure = osPinError ?? findTlsPinError(legacy.error);
		if (pinFailure) throw pinFailure;
		throw new AuthError("AUTH_LOGIN_FAILED", `login failed after ${Date.now() - startedAt}ms total (UniFi OS + legacy attempts)`, {
			attempts: [osError?.message, legacy.error?.message].filter(Boolean)
		});
	}

	/** True when the site has a usable legacy session (cookie present). */
	function hasSession(siteKey) {
		const state = session(siteKey);
		return Boolean(state?.loggedIn && state.cookies);
	}

	/** Builds the request headers for a legacy call from the session state. */
	function legacyHeaders(state, hasBody) {
		return {
			"Accept": "application/json",
			...(hasBody ? { "Content-Type": "application/json" } : {}),
			...(state?.cookies ? { "Cookie": state.cookies } : {}),
			...(state?.csrfToken ? { "X-Csrf-Token": state.csrfToken } : {}),
			"User-Agent": auth.userAgent
		};
	}

	/** Builds the site data the URL resolver works from. */
	function siteDataFor(site) {
		const state = session(site) ?? {};
		return {
			host_url: state.hostUrl ?? auth.baseUrl,
			site,
			api: {
				prefix: state.apiPrefix ?? (state.loginType === "legacy" ? LEGACY_PREFIX : UNIFI_OS_PREFIX),
				endpointType: state.endpointType ?? "network",
				// The probe's setMeta refines this; a login-only session (the exfil
				// closure tests) still resolves the right table: a UniFi OS login
				// serves the v2 surface, a standalone :8443 login the legacy one.
				endpointVersion: state.endpointVersion ?? (state.loginType === "legacy" ? "legacy" : "unifi_os_v2")
			}
		};
	}

	/**
	 * The request URL for a plan: a row plan (`plan.path`, a template relative to the session prefix) fills its own slots, an old
	 * route-table plan resolves its endpoint key through the compat view.
	 */
	function urlFor(site, plan, id) {
		if (plan.path !== undefined) return joinSiteUrl(siteDataFor(site), fillTemplate(plan.path, { site, id }));
		return resolveUrl(siteDataFor(site), plan.endpoint, { id });
	}

	/**
	 * Sends one route-table request on the session origin. The URL is rebuilt
	 * from the CURRENT session state (a re-login can move the origin from the
	 * UniFi OS port to the legacy fallback port).
	 */
	async function send(site, plan, args, relogin) {
		// r7 M-1: an in-flight send is refused at every await boundary once the
		// instance is shut down — before the fetch (a retry's own top), after
		// the fetch (before a re-login), and after the re-login (before the
		// retry).
		if (closed) throw shutdownRefusal();
		const requestUrl = urlFor(site, plan, args.id);
		// r8 M-1 (the mid-dispatch half): the body is serialized into a local
		// FIRST — JSON.stringify is the one place caller code runs inside a
		// send (a hostile body `toJSON`), and it may drive the terminal
		// shutdown. The `closed` check below then refuses before any credential
		// (the session's Cookie and CSRF token) is read into the headers, and
		// only internal state is read between that check and the `auth.fetch`
		// member read — no caller code in between (the tailscale r3
		// member-read lesson: the fetch reference itself is read at the last
		// caller-code-free point, after the body serialization, not before it).
		const bodyText = args.data !== null && args.data !== undefined ? JSON.stringify(args.data) : undefined;
		if (closed) throw shutdownRefusal();
		let res;
		try {
			res = await auth.fetch(requestUrl, {
				method: plan.method,
				headers: legacyHeaders(session(site), bodyText !== undefined),
				body: bodyText,
				signal: AbortSignal.timeout(auth.timeoutMs),
				// The cookie and CSRF token must never ride a redirect (M-A).
				redirect: "manual"
			});
		} catch (err) {
			// A pin mismatch is not a transport failure: it is thrown as it is, never retried or wrapped.
			const pinFailure = findTlsPinError(err);
			if (pinFailure) throw pinFailure;
			throw new TransportError("TRANSPORT_REQUEST_FAILED", `${plan.method} ${requestUrl} failed: ${err?.message ?? err}`);
		}

		// r7 M-1, the fetch boundary: nothing further — least of all a
		// re-login with the credentials — runs once the instance is closed. The request was already dispatched, so the refusal says so.
		if (closed) {
			dropBody(res);
			throw shutdownRefusal({ dispatchedRoute: plan.routeId });
		}
		// The response's real status goes to the walk's status box (see answer-status.mjs) before the body is read: an answered request's
		// status (a 201, a 204) is what the walk reports, not the classifier's own 200.
		noteAnswerStatus(args, res.status);

		if (res.status === 401 && relogin) {
			// The expired answer's body is never read.
			dropBody(res);
			// Session expired mid-flight: clear it, log in again, retry once.
			endSession(site);
			await login(site);
			// r7 M-1, the re-login boundary: the retry (a Cookie GET) never
			// goes out after a shutdown.
			if (closed) throw shutdownRefusal();
			return send(site, plan, args, false);
		}

		// The status is read before the body is parsed (lib-unifi#63 step 7a): a 404 whose body is a page is a 404, not an unreadable
		// body. The body text is read once, and an error body is parsed only to enrich the message — a page enriches nothing and is never
		// quoted.
		const text = await readBodyText(res, MAX_BODY_BYTES);
		if (!res.ok) {
			let body = null;
			if (text.trim() !== "") {
				try {
					body = JSON.parse(text);
				} catch {
					// A non-2xx answer whose body is not JSON is still an unreadable body (lib-unifi#68, kept): the raw text rides the
					// error on the hidden-fields map, so `radius.users.sync.apply` can report the console's answer, and the status rides
					// on the error (the status was read before the body, lib-unifi#63 step 7a). The message quotes nothing — a proxy or
					// login page is not the console's own error text (r2 M2); the classifier reads the status (r2 H2).
					const error = new TransportError(
						"TRANSPORT_BODY_UNPARSEABLE",
						`${plan.method} ${requestUrl} answered ${res.status} with a body that is not JSON`
					);
					error.status = res.status;
					error.method = plan.method;
					error.url = requestUrl;
					throw tagRoute(setHiddenField(error, text), plan.routeId);
				}
			}
			const message = body?.meta?.msg ?? body?.message ?? `${res.status} ${res.statusText ?? ""}`.trim();
			// A /v2/api/ error body carries the controller's code in `code` (`api.err.NoPermission`) and a numeric `errorCode`.
			const v2 = requestUrl.includes("/v2/api/") ? v2CodesOf(body) : { controllerCode: null, v2ErrorCode: null };
			const shaped = typeof body?.code === "string" && v2.controllerCode === body.code ? body.code : null;
			throw tagRoute(
				Object.assign(
					new ApiError(res.status, body?.meta?.msg ?? shaped, `${plan.method} ${requestUrl} answered ${res.status}: ${message}`, {
						method: plan.method,
						url: requestUrl,
						body
					}),
					{ v2ErrorCode: v2.v2ErrorCode }
				),
				plan.routeId
			);
		}
		if (text.trim() === "") return null;
		let body;
		try {
			body = JSON.parse(text);
		} catch {
			// A 2xx whose text is not JSON: the answer rides on the error, the message names the shape and quotes nothing. The error carries
			// the row's route (the walk tells the row's own request apart by it) and the status.
			throw tagRoute(bodyNotJsonError(`${plan.method} ${requestUrl} answered ${res.status}`, text, res.status), plan.routeId);
		}
		// A 2xx answer whose envelope says `meta.rc: "error"` is still a failure
		// (the controller reports some rejected writes and reads this way).
		if (body?.meta?.rc === "error") {
			const message = body.meta.msg ?? "meta.rc error";
			throw tagRoute(
				new ApiError(
					res.status,
					body.meta.msg ?? null,
					`${plan.method} ${requestUrl} answered ${res.status} with meta.rc error: ${message}`,
					{
						method: plan.method,
						url: requestUrl,
						body
					}
				),
				plan.routeId
			);
		}
		// The v2 API reports some failures as a 2xx body carrying an errorCode
		// (the Art-of-WiFi client treats a /v2/api/ body with errorCode as a failure).
		if (requestUrl.includes("/v2/api/") && body && typeof body === "object" && !Array.isArray(body) && body.errorCode != null) {
			const { controllerCode, v2ErrorCode } = v2CodesOf(body);
			// A v2 errorCode of 401 (or the LoginRequired code) is an expired session, like an HTTP 401: one re-login and one replay.
			if ((v2ErrorCode === 401 || controllerCode === "api.err.LoginRequired") && relogin) {
				endSession(site);
				await login(site);
				if (closed) throw shutdownRefusal();
				return send(site, plan, args, false);
			}
			throw tagRoute(
				Object.assign(
					new ApiError(
						res.status,
						controllerCode,
						`${plan.method} ${requestUrl} answered ${res.status} with errorCode ${body.errorCode}: ${body.message ?? ""}`.trimEnd(),
						{ method: plan.method, url: requestUrl, body }
					),
					{ v2ErrorCode }
				),
				plan.routeId
			);
		}
		return body;
	}

	/**
	 * Runs one route-table request for the legacy transport: the leaf name
	 * decides the endpoint and method (the route table lives here), the id
	 * slots are validated here, and the dry-run gate is answered here without
	 * sending anything. Callers never pass a URL, a method or a path template.
	 *
	 * @param {string} leafName a LEGACY_PLANS key
	 * @param {{ id?: unknown, data?: object|any[]|null, siteKey?: string, relogin?: boolean, dryRun?: boolean }} [args]
	 * @returns {Promise<any>} the dry-run plan, or the parsed response body
	 */
	/**
	 * The reserved session/detection routes — the operations the probe needs,
	 * answered BY NAME so none of them is a property on any handed-out object
	 * (review M-1). `session.login`'s answer is a summary (never the cookies,
	 * never the CSRF token); the `detect.*` routes build FIXED paths — there is
	 * no caller-path surface at all (the r4 review's `check('../../../…')`).
	 */
	// NULL-PROTOTYPE: a prototype name must not resolve as a reserved route (r6 nit).
	const RESERVED_ROUTES = Object.assign(Object.create(null), {
		"session.login": ({ siteKey } = {}) => login(siteKey),
		"session.meta": ({ siteKey } = {}) => meta(siteKey),
		"session.setMeta": ({ siteKey, patch } = {}) => (setMeta(siteKey, patch), meta(siteKey)),
		"session.clearAll": () => (clearAll(), null),
		// The fixed paths are the drivers' own (lib-unifi#63 step 6): the sysinfo and sites checks the Network base's, the bootstrap
		// Protect's — the site segment is percent-encoded here (review S-B), the paths are never a caller's.
		"detect.sysinfo": ({ siteKey } = {}) =>
			detectCheck(
				SYSINFO_PATH.replace("{site}", () => siteSegment(siteKey)),
				siteKey
			),
		"detect.sites": ({ siteKey } = {}) => detectCheck(SITES_PATH, siteKey),
		// The Protect bootstrap: Protect is its own application on a UniFi OS console, so this one check is sent under `/proxy/protect/`, not
		// under the Network prefix; a standalone controller answers it at `/api/bootstrap`. The prefix is fixed here, never a caller's.
		"detect.bootstrap": ({ siteKey } = {}) => detectCheck(BOOTSTRAP_PATH, siteKey, { protect: true }),
		// The status document: `/status` on a standalone controller, `/proxy/network/status` on a UniFi OS console (the session's prefix decides).
		"detect.status": ({ siteKey } = {}) => detectCheck("status", siteKey),
		"detect.host": ({ siteKey } = {}) => detectHost(siteKey)
	});

	/**
	 * Encodes the site path segment of a fixed detection path (review S-B): an
	 * empty, `.` or `..` site is refused, anything else is percent-encoded so
	 * it stays inside its one segment.
	 * @param {string|undefined|null} siteKey
	 * @returns {string}
	 */
	function siteSegment(siteKey) {
		const raw = siteKey === undefined || siteKey === null ? auth.site : String(siteKey);
		if (raw.trim() === "" || raw === "." || raw === "..") {
			throw new ValidationError("VALIDATION_ID_REQUIRED", `the site path segment refuses ${JSON.stringify(raw)}`);
		}
		return encodeURIComponent(raw);
	}

	async function call(leafName, args = {}) {
		const name = String(leafName ?? "");
		const reserved = RESERVED_ROUTES[name];
		if (reserved) return reserved(args ?? {});
		// A dispatch that names a row (`args.row`, a row id of this leaf on this lane) sends that row's own route; without one the
		// leaf's bucket route through the compat view answers, as before. Only the row's own request is tagged `route`.
		const rowArg = args?.row;
		const row = rowArg === undefined || rowArg === null ? null : rowFor(name, rowArg, "legacy");
		if (row && row.prefix !== "session") {
			throw new ValidationError("VALIDATION_ROW", `no sendable legacy row of ${JSON.stringify(name)} answers that row id`);
		}
		const plan = row
			? { method: row.method, path: row.path, routeId: row.id, needsId: row.path.includes("{id}") ? "id" : null }
			: LEGACY_PLANS[name];
		if (!plan) {
			throw new ValidationError(
				"VALIDATION_ROUTE",
				`no legacy route table entry for ${JSON.stringify(name)} — the transport answers route-table leaf names only`
			);
		}
		const { data = null, siteKey, relogin = true, dryRun = false } = args ?? {};
		// The id slot is coerced to a string ONCE (review M-4): the refusal and
		// every later read — the template substitution, the dry-run plan, the
		// send — use this one copy.
		const id = coerceId(args?.id);
		const site = siteKey || auth.site;
		if (plan.needsId) requireId(name, plan.needsId, id);
		if (dryRun) {
			const requestUrl = urlFor(site, plan, id);
			return { dryRun: true, capability: "legacy", request: { method: plan.method, url: requestUrl, body: data } };
		}
		if (!hasSession(site)) {
			await login(site);
			// r7 M-1: the shutdown landed while the login was on the wire — the
			// call stops here; nothing is sent.
			if (closed) throw shutdownRefusal();
		}
		// The walk's status box (see answer-status.mjs) rides the send args: the send writes the response's real status onto it.
		const sendArgs = { id, data };
		if (args?.[ANSWER_STATUS_BOX]) sendArgs[ANSWER_STATUS_BOX] = args[ANSWER_STATUS_BOX];
		return send(site, plan, sendArgs, relogin);
	}

	/**
	 * One detection check (unifi-cli's `tryCheck` shape): fetch a FIXED path on
	 * the session origin with the session's headers — the paths are the
	 * closure's own (the r4 review: `check` never takes a caller path), and the
	 * session's Cookie and CSRF token never leave the configured origin (M-A).
	 * Returns { data, body } on success, null on failure. A refusal of any status (a 401 or 403 from Protect included) is a null answer:
	 * the check goes through `auth.fetch` directly, so it never drops the session, never logs in again and never retries.
	 * `protect` sends the check under the Protect prefix on a UniFi OS console (the bootstrap check only).
	 */
	async function detectCheck(fixedPath, siteKey, { protect = false } = {}) {
		const state = session(siteKey) ?? {};
		const origin = new URL(state.hostUrl ?? auth.baseUrl).origin;
		const sessionPrefix = state.apiPrefix ?? (state.loginType === "legacy" ? LEGACY_PREFIX : UNIFI_OS_PREFIX);
		// A UniFi OS check for Protect goes under the Protect prefix; every other check, and a standalone controller, uses the session's own.
		const prefix = protect && sessionPrefix === UNIFI_OS_PREFIX ? PROTECT_PREFIX : sessionPrefix;
		const target = new URL(`${origin.replace(/\/+$/, "")}${prefix.replace(/\/+$/, "")}/${fixedPath.replace(/^\/+/, "")}`);
		// r8 N-1: the shutdown can land mid-dispatch on the way here — the
		// detection route builds its fixed path with `siteSegment(siteKey)`, and
		// `String(siteKey)` is caller code inside the dispatch (a hostile siteKey
		// whose `toString` runs the terminal close). The check fires after the
		// path is built and before anything is sent — the same boundary `send`
		// has — so a detect dispatch after the shutdown sends nothing at all,
		// not even uncredentialed (a post-close dispatch answers the refusal
		// here too; `detectCheck` catches everything below, so the refusal must
		// be thrown OUTSIDE the try, before the fetch).
		if (closed) throw shutdownRefusal();
		try {
			const res = await auth.fetch(target.toString(), {
				headers: {
					...(state.cookies ? { "Cookie": state.cookies } : {}),
					...(state.csrfToken ? { "X-Csrf-Token": state.csrfToken } : {})
				},
				signal: AbortSignal.timeout(auth.timeoutMs),
				redirect: "manual"
			});
			if (!res.ok) {
				dropBody(res);
				return null;
			}
			const body = JSON.parse(await readBodyText(res, MAX_BODY_BYTES));
			return { data: body?.data?.[0] ?? null, body };
		} catch (err) {
			const pinFailure = findTlsPinError(err);
			if (pinFailure) throw pinFailure;
			return null;
		}
	}

	/**
	 * unifi-cli's `detectDeviceType`, reshaped onto the shared UniFi OS application rules (lib-unifi#62, the rules of #59): three
	 * uncredentialed GETs on FIXED paths of the session origin (or the configured origin before a login) — `/proxy/network/api`, the
	 * control (`/proxy/no-such-app/api`, a name that cannot exist), then `/proxy/protect/api` — one after the other, stopping as soon as
	 * the device kind is clear. A 404 whose body carries `Cannot GET /api` anywhere — unifi-cli's old signal, matched in every form the old
	 * check accepted: the text, a JSON error, a plain HTML page, a trailing slash — gives Network `udm` at once and Protect `nvr`; the probe's
	 * own loose form, beside the shared rules. Network `found` — a 401 with a JSON `error` object while the control answered the start page —
	 * is `udm` after the control. Otherwise the shared rules decide: Protect `found` beside a Network that is `not-found` (the recorder
	 * pattern) is `nvr`, and anything else is `unknown`: a plain 2xx is no longer a match, because a console that answers the application
	 * `not-found` answers its path with the start page, and a Network that answered a 401 without the JSON error, a 403, a redirect to a
	 * login page, a 429, a 5xx, or nothing at all is never a match. An answer from a fetch that followed a redirect anyway is discarded, as
	 * `identifyController` discards one: it says nothing about the address being asked. The fetch and the timeout are the ones captured at
	 * compose time, like every other request this closure sends; a call context cannot swap either. Only a controller's own failure (the
	 * fetch rejecting, the signal firing, an unreadable body) counts as "not that device"; the shutdown refusal is thrown, never swallowed.
	 * @param {string|undefined|null} siteKey
	 * @returns {Promise<"udm"|"nvr"|"unknown">}
	 */
	async function detectHost(siteKey) {
		const state = session(siteKey) ?? {};
		const hostUrl = String(state.hostUrl ?? auth.baseUrl).replace(/\/$/, "");
		/**
		 * One detection answer, in the shape the shared rules read. The body is read up to the limit and the rest dropped; a fetch that
		 * rejected, a fired signal, an unreadable body, or one that followed a redirect anyway (the answer would be another address's) is a
		 * failed answer, its body released.
		 * @param {string} path the fixed path to ask
		 * @returns {Promise<import("./drivers/unifi-os/console.mjs").Answer>}
		 */
		const answerOf = async (path) => {
			if (closed) throw shutdownRefusal();
			// Built outside the try: the timeout was validated at compose time, so
			// this cannot throw — and if it ever did, that is a bug to see, not a
			// controller answer to swallow.
			const signal = AbortSignal.timeout(auth.timeoutMs);
			const requestUrl = `${hostUrl}${path}`;
			try {
				// Detection fetches carry no credentials, and a redirect must not be
				// followed off the controller either.
				const res = await auth.fetch(requestUrl, { signal, redirect: "manual" });
				// A fetch that followed the redirect anyway answers for another address (or, in a browser, hides the redirect entirely), so
				// what it returned says nothing about the one being asked: discard it, as `identifyController` does.
				if (res.redirected === true || res.type === "opaqueredirect") {
					dropBody(res);
					return { failed: true, status: null, text: "", contentType: null, loginRedirect: false };
				}
				const text = await readBodyText(res, MAX_DETECT_BODY_BYTES, { truncate: true });
				return {
					failed: false,
					status: res.status,
					text,
					contentType: res.headers?.get?.("content-type") ?? null,
					loginRedirect: isLoginRedirect(res.status, res.headers?.get?.("location"), requestUrl)
				};
			} catch (err) {
				// A pin mismatch ends the detection; any other failure only means "not this device type".
				const pinFailure = findTlsPinError(err);
				if (pinFailure) throw pinFailure;
				return { failed: true, status: null, text: "", contentType: null, loginRedirect: false };
			}
		};
		const network = await answerOf(PROXY_NETWORK_PATH);
		if (!network.failed && isProxyNotFoundAnywhere(network.status, network.text)) return "udm";
		const control = await answerOf(CONTROL_PATH);
		if (appState(network, control, false).state === "found") return "udm";
		const protect = await answerOf(PROXY_PROTECT_PATH);
		if (!protect.failed && isProxyNotFoundAnywhere(protect.status, protect.text)) return "nvr";
		if (appState(protect, control, false).state === "found" && appState(network, control, true).state === "not-found") return "nvr";
		return "unknown";
	}

	/**
	 * The non-secret session/detection metadata, for the probe and reports.
	 * Never carries the cookies or the credentials.
	 */
	function meta(siteKey) {
		const state = session(siteKey) ?? {};
		return {
			epoch,
			loggedIn: Boolean(state.loggedIn && state.cookies),
			loginType: state.loginType ?? null,
			hostUrl: state.hostUrl ?? null,
			prefix: state.apiPrefix ?? (state.loginType === "legacy" ? LEGACY_PREFIX : UNIFI_OS_PREFIX),
			endpointType: state.endpointType ?? null,
			endpointVersion: state.endpointVersion ?? null,
			version: state.version ?? null,
			hostname: state.hostname ?? null,
			name: state.name ?? null,
			deviceType: state.deviceType ?? null
		};
	}

	/**
	 * Writes detection metadata into the site's session state. Only the
	 * detection fields are taken: the session origin, the cookie, the CSRF
	 * token and the login type are written by `login` alone (M-A — the r3
	 * review's setMeta route rewrote the session origin through this path).
	 */
	function setMeta(siteKey, patch) {
		const filtered = {};
		if (patch && typeof patch === "object") {
			for (const field of DETECTION_FIELDS) {
				if (field in patch) filtered[field] = patch[field];
			}
		}
		setSession(siteKey, filtered);
	}

	/** Forgets every site's session (used before a re-probe). */
	function clearAll() {
		epoch += 1;
		sessions.clear();
	}

	/**
	 * The terminal step of a genuine shutdown (r6 M-1/M-3; r7 M-1 the
	 * in-flight half, r8 M-1 the mid-dispatch half): the credentials and every
	 * session are dropped, and the closure's `closed` flag goes up — `login`,
	 * `send`, `call` and `setSession` refuse at every await boundary, so a
	 * login or a 401 re-login already on the wire when this runs sends nothing
	 * afterwards (no session refill, no step-2 password POST, no re-login, no
	 * retry), and a dispatch whose caller code (a hostile body `toJSON`) runs
	 * this very shutdown mid-flight is refused after the body serialization,
	 * before the session is read into the headers. The factory's `revoke`
	 * calls it once; the entry's `closed` flag refuses the dispatches
	 * themselves.
	 */
	function close() {
		closed = true;
		sessions.clear();
		auth.credentials = null;
	}

	// The handed-out surface: the route dispatch and the shutdown teardown.
	// login, meta, setMeta, clearAll and the detection checks answer through
	// RESERVED_ROUTES (M-1).
	return { call, close };
}

/**
 * Builds the per-instance official Integration API transport closure.
 *
 * @param {{
 *   fetch: typeof fetch,
 *   apiKey: string|null,
 *   baseUrl: string, officialBase: string, site: string,
 *   timeoutMs: number, userAgent: string,
 * }} transport
 * @returns {{
 *   call: (leafName: string, args?: object) => Promise<any>,
 *   page: (leafName: string, args?: object) => Promise<any>,
 *   close: () => void,
 * }}
 *   `close` is the shutdown's terminal step (r6 M-1/M-3; r8 M-1 the
 *   mid-dispatch half): the API key and the cached site id are dropped and
 *   the closure's `closed` flag goes up, so nothing here can send a
 *   credentialed request afterwards — a dispatch whose caller code ran the
 *   shutdown mid-flight is refused before the key is read into the headers.
 */
export function createOfficialTransport(transport) {
	/** The site UUID, resolved once per instance from the sites collection. */
	let cachedSiteId = null;

	// Set by `close()` (r8 M-1, the mid-dispatch half): once true, `send`
	// refuses — a hostile query value or request body whose caller code (a
	// `toString`, a `toJSON`) runs the terminal shutdown mid-dispatch is
	// refused before the API key is read into the headers, and nothing goes
	// out after the shutdown.
	let closed = false;

	/**
	 * Validates one path-substitution slot for an official route.
	 * @param {string} leafName
	 * @param {string} slot
	 * @param {unknown} value
	 */
	const requireSlot = (leafName, slot, value) => requireId(leafName, slot, value);

	/**
	 * Builds a site-scoped official path, path-escaping every id segment —
	 * `/sites/{siteId}/<relative>`. An empty, `.` or `..` substitution is
	 * refused (an unrefused `..` normalizes onto the parent resource); a
	 * slash-carrying substitution is PERCENT-ENCODED, so it stays inside the
	 * one segment it was given for and never resolves onto a neighbouring path
	 * (review nit: the comment used to say slash ids were refused).
	 * @param {string} siteId
	 * @param {string} relative e.g. "firewall/policies" or "firewall/policies/{id}"
	 * @param {Record<string, string>} vars {id} substitutions
	 * @returns {string}
	 */
	function siteScopedPath(siteId, relative, vars, leafName) {
		const segments = ["sites", siteId, ...relative.split("/")].map((segment) => {
			if (/^\{.+\}$/.test(segment)) {
				const key = segment.slice(1, -1);
				requireSlot(leafName, key, vars[key]);
				return encodeURIComponent(String(vars[key]));
			}
			return segment;
		});
		return `/${segments.join("/")}`;
	}

	/**
	 * Resolves the site reference (internalReference or id, case-insensitive)
	 * to the site UUID the site-scoped official endpoints take.
	 * @returns {Promise<string>} the site UUID
	 * @throws {ApiError} 404-shaped when no site matches
	 */
	async function siteId() {
		if (cachedSiteId) return cachedSiteId;
		const items = [];
		for (let offset = 0; ; offset = items.length) {
			const body = await send("GET", "/sites", { offset, limit: PAGE_LIMIT });
			if (!body || typeof body !== "object" || !Array.isArray(body.data) || typeof body.totalCount !== "number") {
				throw new TransportError("TRANSPORT_PAGE_INCOMPLETE", `sites page at offset ${offset} has no data/totalCount`);
			}
			items.push(...body.data);
			if (items.length >= body.totalCount) break;
		}
		const ref = String(transport.site ?? "default");
		const match = items.find((s) => s?.id?.toLowerCase() === ref.toLowerCase() || s?.internalReference === ref);
		if (!match) {
			const available = items
				.map((s) => s?.internalReference)
				.filter(Boolean)
				.join(", ");
			throw new ApiError(404, null, `no site matching ${JSON.stringify(ref)} on the official API; have ${available || "(none)"}`);
		}
		cachedSiteId = match.id;
		return cachedSiteId;
	}

	/**
	 * Sends one official request and parses the answer.
	 * @param {string} method
	 * @param {string} path path under the Integration API root
	 * @param {Record<string, string|number>|null} [query]
	 * @param {object|null} [body]
	 * @param {string|null} [routeId] the row id to tag an API refusal with: set only for the row's own request, never for the site-id lookup
	 * @param {object|null} [statusBox] the walk's status box (see answer-status.mjs): the response's real status is written onto it before
	 *   the body is read, so an answered request's status (a 201, a 204) is what the walk reports, not the classifier's own 200
	 * @returns {Promise<any>} parsed JSON, or null for an empty body
	 */
	async function send(method, path, query = null, body = null, routeId = null, statusBox = null) {
		const base = `${transport.baseUrl}${transport.officialBase}`;
		// r8 M-1 (the mid-dispatch half): the query string and the body are
		// serialized into locals FIRST — `String(v)` (a hostile page offset's
		// `toString`) and `JSON.stringify` (a hostile body's `toJSON`) are the
		// two places caller code runs inside a send, and either may drive the
		// terminal shutdown. The `closed` check below then refuses before the
		// API key is read into the headers, and only internal state is read
		// between that check and the `transport.fetch` member read — no caller
		// code in between (the tailscale r3 member-read lesson: the fetch
		// reference itself is read at the last caller-code-free point, after
		// the serialization, not before it).
		const qs = encodeQuery(query);
		const bodyText = body !== null && body !== undefined ? JSON.stringify(body) : undefined;
		if (closed) throw shutdownRefusal();
		if (!transport.apiKey) {
			throw new CapabilityError("OFFICIAL_NO_API_KEY", "the official Integration API path needs `credentials.apiKey` in createUnifi", {
				capability: "official",
				hint: "create an API key on the console (Settings › Control Plane › Integrations) or pass credentials.legacy for the legacy path"
			});
		}
		const url = qs ? `${base}${path}?${qs}` : `${base}${path}`;
		let res;
		try {
			res = await transport.fetch(url, {
				method,
				headers: {
					"X-API-KEY": transport.apiKey,
					"Accept": "application/json",
					...(bodyText !== undefined ? { "Content-Type": "application/json" } : {}),
					"User-Agent": transport.userAgent
				},
				body: bodyText,
				signal: AbortSignal.timeout(transport.timeoutMs),
				// The API key must never ride a redirect (M-A).
				redirect: "manual"
			});
		} catch (err) {
			const pinFailure = findTlsPinError(err);
			if (pinFailure) throw pinFailure;
			throw new TransportError("TRANSPORT_REQUEST_FAILED", `${method} ${url} failed: ${err?.message ?? err}`);
		}

		// r8 M-1, the fetch boundary: an official answer that arrives after the
		// shutdown stops here — no page walk, site-id walk or retry continues
		// on it (the same boundary the legacy send has had since r7). The request was already dispatched, so the refusal says so.
		if (closed) {
			dropBody(res);
			throw shutdownRefusal({ dispatchedRoute: routeId });
		}
		// The response's real status goes to the walk's status box (see answer-status.mjs) before the body is read.
		if (statusBox) statusBox.status = res.status;
		const text = await readBodyText(res, MAX_BODY_BYTES);
		if (!res.ok) {
			// The status is read before the body is parsed (lib-unifi#63 step 7a): an error page is that status. The body is parsed only to
			// enrich the message — the console's own error text stays in it, a page is never quoted.
			const parsed = parseOfficialError(text);
			throw tagRoute(
				new ApiError(
					res.status,
					parsed.code,
					parsed.message ? `${method} ${url} answered ${res.status}: ${parsed.message}` : `${method} ${url} answered ${res.status}`,
					{
						method,
						url
					}
				),
				routeId
			);
		}
		if (text.trim() === "") return null;
		try {
			return JSON.parse(text);
		} catch {
			// A 2xx whose text is not JSON: the answer rides on the error, the message names the shape and quotes nothing. The error carries
			// the row's route (when the request was the row's own) and the status.
			throw tagRoute(bodyNotJsonError(`${method} ${url} answered ${res.status}`, text, res.status), routeId);
		}
	}

	/**
	 * The plan for a dispatch: the leaf's own route-table entry, or, when the dispatch names a row (`args.row`, a row id of this leaf on
	 * the official lane), that row's route. The row's `official-root` prefix is the old `topLevel`.
	 * @param {string} name the leaf name
	 * @param {unknown} rowArg
	 * @returns {{ relative: string, method: string, topLevel?: boolean, needsId?: boolean, needsPort?: boolean, routeId?: string }}
	 */
	function planFor(name, rowArg) {
		if (rowArg !== undefined && rowArg !== null) {
			const row = rowFor(name, rowArg, "official");
			if (row.prefix !== "official-site" && row.prefix !== "official-root") {
				throw new ValidationError("VALIDATION_ROW", `no sendable official row of ${JSON.stringify(name)} answers that row id`);
			}
			return {
				relative: row.path,
				method: row.method,
				topLevel: row.prefix === "official-root",
				needsId: row.path.includes("{id}"),
				needsPort: row.path.includes("{portIdx}"),
				routeId: row.id
			};
		}
		const plan = OFFICIAL_PLANS[name];
		if (!plan) {
			throw new ValidationError(
				"VALIDATION_ROUTE",
				`no official route table entry for ${JSON.stringify(name)} — the transport answers route-table leaf names only`
			);
		}
		return plan;
	}

	/**
	 * Resolves a plan to its full path and validates its id slots. The leaf
	 * name decides the path template and method (the route table lives here);
	 * callers never pass a URL, a method or a path template.
	 * @param {string} name
	 * @param {{ relative: string, topLevel?: boolean, needsId?: boolean, needsPort?: boolean }} plan
	 * @param {{ id?: unknown, portIdx?: unknown }} vars
	 * @returns {Promise<string>} the path under the Integration API root
	 */
	async function resolvePath(name, plan, vars) {
		const substitutions = {};
		if (plan.needsId) {
			requireSlot(name, "id", vars.id);
			substitutions.id = vars.id;
		}
		if (plan.needsPort) {
			requireSlot(name, "portIdx", vars.portIdx);
			substitutions.portIdx = vars.portIdx;
		}
		if (plan.topLevel) return `/${plan.relative}`;
		return siteScopedPath(await siteId(), plan.relative, substitutions, name);
	}

	/**
	 * Runs one route-table request for the official transport: the leaf name
	 * decides the path and method, the id slots are validated here, and the
	 * dry-run gate is answered here without sending anything.
	 *
	 * @param {string} leafName an OFFICIAL_PLANS key
	 * @param {{ id?: unknown, portIdx?: unknown, body?: object|null, dryRun?: boolean }} [args]
	 *   No `query` — the official routes take none from the caller (r6 S-2: the
	 *   last caller-chosen input on the entry; the paged reads take offset and
	 *   limit through `page`). A route that REQUIRES query parameters names them in
	 *   `OFFICIAL_QUERY_SLOTS` (`rows/plans.mjs`) and the dispatch carries each as an
	 *   argument of that name (`sourceFirewallZoneId`, ...): the closure builds the
	 *   query from the route's own names, never from keys the caller chose.
	 * @returns {Promise<any>} the dry-run plan, or the parsed response body
	 */
	async function call(leafName, args = {}) {
		const name = String(leafName ?? "");
		const plan = planFor(name, args?.row);
		const { body = null, dryRun = false } = args ?? {};
		// The id slots are coerced to strings ONCE (review M-4) — the refusal
		// and the template substitution read this one copy, so an id whose
		// `toString` changes between reads cannot pass as one value and reach
		// the wire as another.
		const id = coerceId(args?.id);
		const portIdx = coerceId(args?.portIdx);
		// The route's required query slots: each coerced ONCE and validated like an id slot, before the site lookup, so a missing or
		// bad value sends nothing. The query is built from the route's own slot names, never from keys the caller passed.
		const query = {};
		for (const slot of OFFICIAL_QUERY_SLOTS[name] ?? []) {
			const value = coerceId(args?.[slot]);
			requireSlot(name, slot, value);
			query[slot] = value;
		}
		const hasQuery = Object.keys(query).length > 0;
		const path = await resolvePath(name, plan, { id, portIdx });
		if (dryRun) {
			const url = `${transport.baseUrl}${transport.officialBase}${path}${hasQuery ? `?${encodeQuery(query)}` : ""}`;
			return { dryRun: true, capability: "official", request: { method: plan.method, url, body } };
		}
		return send(plan.method, path, hasQuery ? query : null, body, plan.routeId ?? null, args?.[ANSWER_STATUS_BOX] ?? null);
	}

	/**
	 * Reads ONE page of an official list route (the list walker in
	 * src/lib/transport/official.mjs pages through and sanity-checks).
	 * @param {string} leafName an OFFICIAL_PLANS key naming a collection
	 * @param {{ offset?: number, limit?: number, row?: string, pageNumber?: number }} [args] `row` names a row of this leaf; `pageNumber`
	 *   is the 1-based page of a paged read. An API refusal of page 1 is tagged with the row (the row is what refused); a later page's error
	 *   carries `page` and no `route`, because the route has already answered.
	 * @returns {Promise<any>} the page envelope
	 */
	async function page(leafName, args = {}) {
		const name = String(leafName ?? "");
		const plan = planFor(name, args?.row);
		const { offset = 0, limit = PAGE_LIMIT } = args ?? {};
		const pageNumber = Number.isInteger(args?.pageNumber) && args.pageNumber > 0 ? args.pageNumber : 1;
		const path = plan.topLevel ? `/${plan.relative}` : siteScopedPath(await siteId(), plan.relative, {}, name);
		if (pageNumber === 1) return send("GET", path, { offset, limit }, null, plan.routeId ?? null);
		try {
			return await send("GET", path, { offset, limit });
		} catch (error) {
			if (plan.routeId && error && typeof error === "object") error.page = pageNumber;
			throw error;
		}
	}

	/**
	 * The terminal step of a genuine shutdown (r6 M-1/M-3; r8 M-1 the
	 * mid-dispatch half): the API key and the cached site id are dropped and
	 * the closure's `closed` flag goes up — every send afterwards answers the
	 * shutdown refusal instead of carrying the key anywhere, including one
	 * whose caller code (a hostile `toString` or `toJSON`) ran this very
	 * shutdown mid-dispatch. The factory's `revoke` calls it once; the entry's
	 * `closed` flag refuses the dispatches themselves.
	 */
	function close() {
		closed = true;
		transport.apiKey = null;
		cachedSiteId = null;
	}

	return { call, page, close };
}

/**
 * Parses an Integration API error body into { code, message }. Understands
 * both the Integration API shape and the UniFi OS proxy shape. A body that is
 * not JSON — an HTML page, a proxy banner — enriches nothing: the answer is
 * never quoted in an error's message (lib-unifi#63 step 7a), so the fallback
 * is an empty message and the caller's own context (method, url, status)
 * carries the report.
 * @param {string} raw
 * @returns {{ code: string|null, message: string|null }}
 */
export function parseOfficialError(raw) {
	try {
		const body = JSON.parse(raw);
		if (body && typeof body === "object" && !Array.isArray(body)) {
			if (typeof body.message === "string") {
				return { code: typeof body.code === "string" ? body.code : null, message: body.message };
			}
			if (body.error && typeof body.error === "object" && typeof body.error.message === "string") {
				return {
					code: typeof body.error.code === "number" ? String(body.error.code) : (body.error.code ?? null),
					message: body.error.message
				};
			}
		}
	} catch {
		/* not JSON — nothing of the answer is quoted */
	}
	return { code: null, message: null };
}
