/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/identify.mjs
 *	@Date: 2026-12-09T13:56:12-08:00 (1796853372)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T20:21:03-08:00 (1797135663)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A credential-free check that an address looks like a UniFi controller, and which
 * kind. It runs before `createUnifi` (which sends the API key or the login on its first request),
 * so a caller can confirm a guess from `detectController`, or an address a user typed, before any
 * credential goes to it. Like `detectController` it is a named export of the entry, not an api leaf.
 *
 * Every request is a bare `GET` with `redirect: "manual"`, a timeout and no credential: no cookie,
 * no `X-API-KEY`, no `Authorization`, no CSRF token. Response bodies are read through a size limit,
 * and the wait for the response and each body read are tied to the timeout. The fetch is injected (or, with `tls.spkiPins`, built here on `node:https` and closed when the check ends).
 *
 * The paths are the surfaces' own (lib-unifi#63 step 6): the proxy paths and `/api/system` are the console driver's
 * (`drivers/unifi-os/console.mjs`), `/status` and `/manage` the standalone driver's (`drivers/unifi-os/standalone.mjs`) — asked by
 * name; the request order and the evidence records are this check's own and stay.
 *
 * Request order, fewest requests first, at most four:
 *
 * 1. `GET /`. A UniFi OS console answers 200 with its start page — a page that has to be HTML,
 *    carrying `UNIFI_OS_MANIFEST` or `<title>UniFi OS</title>` (seen without a login on a UniFi OS
 *    6.0 console, lib-unifi#59);
 *    that ends the check after one request: unifi-os. A standalone Network application answers a
 *    redirect to `/manage` (and, while it starts, a 200 status page whose `<base href="/manage/">`
 *    names it). A 200 with that base href ends the check: standalone.
 * 2. A 200 root without either mark could be anything (an ISP router answers 200 too), so the
 *    console's own proxy paths decide: `GET /proxy/network/api`, then `GET /proxy/protect/api` only
 *    if the first did not match. A 404 whose body is `Cannot GET /api` (or Express's error page
 *    holding it in a `<pre>`) is a match: unifi-os. When neither matched — a console that answers
 *    both applications `not-found` answers both proxy paths with its start page and carries no such
 *    mark — `GET /api/system` is asked last: a 2xx JSON body with a non-empty text
 *    `hardware.shortname` is a console (lib-unifi#59, seen without a login).
 * 3. Any other root answer (a redirect, a 404, a 4xx) gets `GET /status`, the status document a
 *    standalone Network application serves without a login: `{ "meta": { "up": ... } }`.
 *
 * Signals and sources. The root and `/status` signals are what community clients rely on:
 * Kane610/aiounifi `connectivity.py` (`check_unifi_os`, `STANDALONE_PAGE_MARKER`),
 * unpoller/unifi `unifi.go` (`checkNewStyleAPI`: 200 for UniFi OS, 302 to /manage otherwise) and
 * `types.go` (`APIStatusPath`, `ServerStatus`: `meta.up`, `meta.server_version`, `meta.uuid`),
 * Art-of-WiFi/UniFi-API-client `Client.php` (`login`: a 200 at `/` means UniFi OS; `stat_status`:
 * `/status` needs no login on a standalone controller). The start page (`root-unifi-os`) and the
 * `/api/system` answer (`system-info`) come from answers seen on a real console (lib-unifi#59), so they are
 * `verified: true`. The `Cannot GET /api` answer of the proxy paths comes only from unifi-cli's own
 * detection (`detectDeviceType`, the requests `capabilities()` also makes after its login); no
 * community client or Ubiquiti document was found that states it, so those signals are reported as
 * `verified: false` and listed in the result's `unverified`. unifi-cli accepts any JSON body, or the
 * text, at any status; without a login that would match any catch-all site, so here only a 404 with
 * the console's own text matches. A console whose proxy answers these paths with a login wall
 * (401/403) goes on to `/api/system`, and when that refuses too (401/403/429/5xx) or does not
 * answer, the check reads as "unknown".
 *
 * Result kinds: "unifi-os" (a UniFi OS console), "standalone" (a standalone Network application),
 * "not-unifi" (the address answered over HTTP and nothing looked like UniFi), "unknown" (the answer
 * was inconclusive: a network failure or timeout, a server error, a 401/403/429 on the proxy paths
 * or on `/api/system`, a redirect to /manage that /status did not confirm, a fetch that followed a
 * redirect anyway). A network failure is `kind: "unknown"`, never
 * a throw; the only throws are typed configuration errors for bad input, before anything is sent, and, with `tls.spkiPins`, a `TlsPinError`
 * when the address's key matches none of the pins (a different host answering is not an answer about the address).
 * "not-unifi" is a judgement from absence: a console that is mid-restart answers 5xx and lands on
 * "unknown", not "not-unifi", but a console that hides these paths would read as not-unifi.
 */

import { resolveConfig } from "./config.mjs";
import { findTlsPinError } from "./errors.mjs";
import {
	isConsoleSystemInfo,
	isManagePage,
	isProxyNotFound,
	isStartPage,
	isStatusShape,
	PROXY_NETWORK_PATH,
	PROXY_PROTECT_PATH,
	SYSTEM_INFO_PATH
} from "./drivers/unifi-os/console.mjs";
import { MANAGE_PATH, STATUS_PATH } from "./drivers/unifi-os/standalone.mjs";
import { pinnedFetchFor } from "./tls/pinned-fetch.mjs";

/** The most bytes read from any one response body. */
const MAX_BODY_BYTES = 65536;
/** A failure name is echoed only when it is plain letters (it comes from the injected fetch, not the server). */
const SAFE_NAME = /^[A-Za-z]{1,64}$/;

/**
 * The failure class to report: the error's `name` when it is 1-64 plain letters, otherwise "Error".
 * (`discoverController` shares the request plumbing below — the same bounded reads, deadline races and
 * release discipline — so a check of one address answers the same way in both.)
 * @param {unknown} err
 * @returns {string}
 */
export function failureName(err) {
	const name = err?.name;
	return typeof name === "string" && SAFE_NAME.test(name) ? name : "Error";
}

/**
 * Releases a response body without waiting for it: the cancel is started in a microtask and any failure
 * (a locked stream, a cancel that throws, one that never settles) is dropped, so cleanup can neither
 * hang the probe nor replace a finished answer.
 * @param {{ cancel?: () => unknown, resume?: () => unknown } | null | undefined} target a stream, a reader or a Node stream
 */
export function release(target) {
	Promise.resolve()
		.then(() => {
			// A Node stream body (node-fetch v2, for one) has no cancel(): it is drained, so the underlying response can finish.
			if (typeof target?.cancel !== "function" && typeof target?.resume === "function") {
				// Nobody reads the stream any more: swallow an error it emits while draining, or it crashes the process.
				target.on?.("error", () => {});
				return target.resume();
			}
			return target?.cancel?.();
		})
		.catch(() => {});
}

/**
 * A promise that rejects with the abort reason when the signal fires (at once if it already has).
 * Racing a pending fetch or read against it ends the wait at the timeout even when the injected fetch
 * does not tie the signal to the request or the body. `dispose` removes the listener.
 * @param {AbortSignal} signal
 * @returns {{ promise: Promise<never>, dispose: () => void }}
 */
export function deadlineFor(signal) {
	let onAbort;
	const promise = new Promise((_resolve, reject) => {
		if (signal.aborted) return reject(signal.reason);
		onAbort = () => reject(signal.reason);
		signal.addEventListener("abort", onAbort, { once: true });
	});
	// The race loses on abort; this keeps the loser from becoming an unhandled rejection.
	promise.catch(() => {});
	return {
		promise,
		dispose() {
			if (onAbort) signal.removeEventListener("abort", onAbort);
		}
	};
}

/**
 * Reads a response body as text, at most `MAX_BODY_BYTES`: past the limit the stream is released. Each
 * `read()` is raced against the request's deadline, so a body that stalls, or trickles, after the
 * headers ends at the timeout even when the injected fetch does not tie the signal to the body; on abort
 * the reader is released and the abort reason is thrown. The release is never awaited. A response with
 * no body stream (a fetch-like that only offers `text()`) is read through `text()` and cut to the same
 * limit after it has been loaded whole: the limit cannot bound what such a fetch buffers. A response
 * with no body reads as an empty string.
 * @param {Response} response
 * @param {Promise<never>} deadline rejects when the request's timeout fires
 * @returns {Promise<string>}
 */
export async function readBounded(response, deadline) {
	const body = response.body;
	if (body && typeof body.getReader === "function") {
		const reader = body.getReader();
		const decoder = new TextDecoder();
		let text = "";
		let size = 0;
		try {
			while (size < MAX_BODY_BYTES) {
				const { done, value } = await Promise.race([reader.read(), deadline]);
				if (done) break;
				const room = MAX_BODY_BYTES - size;
				const chunk = value.byteLength > room ? value.subarray(0, room) : value;
				size += chunk.byteLength;
				text += decoder.decode(chunk, { stream: true });
			}
			text += decoder.decode();
		} finally {
			release(reader);
		}
		return text;
	}
	// A Node stream body (node-fetch v2, for one) has no getReader(): it is read under the same limit and the same deadline, and destroyed
	// past the limit.
	if (body && typeof body[Symbol.asyncIterator] === "function") {
		const iterator = body[Symbol.asyncIterator]();
		const decoder = new TextDecoder();
		let text = "";
		let size = 0;
		try {
			while (size < MAX_BODY_BYTES) {
				const { done, value } = await Promise.race([iterator.next(), deadline]);
				if (done) break;
				const piece = typeof value === "string" ? Buffer.from(value) : value;
				const room = MAX_BODY_BYTES - size;
				const chunk = piece.byteLength > room ? piece.subarray(0, room) : piece;
				size += chunk.byteLength;
				text += decoder.decode(chunk, { stream: true });
			}
			text += decoder.decode();
		} finally {
			// Destroyed whether the read finished, hit the limit or failed; a finished stream is already closed.
			try {
				body.destroy?.();
			} catch {
				// Nothing left to release.
			}
		}
		return text;
	}
	// A response with no body (a redirect, a 204) has nothing to read.
	if (body === null) return "";
	return typeof response.text === "function"
		? String((await Promise.race([response.text(), deadline])) ?? "").slice(0, MAX_BODY_BYTES)
		: "";
}

/**
 * Sends one credential-free GET. A failure is reported as `{ error }`; the only throw is a `TlsPinError`. The wait for the
 * response headers is raced against the timeout too, so a fetch that ignores the signal and never
 * answers ends as a `TimeoutError`; a response that arrives after that is released.
 * @param {Function} fetchFn
 * @param {string} origin
 * @param {string} path
 * @param {number} timeoutMs
 * @returns {Promise<{ status: number, response: Response, deadline: { promise: Promise<never>, dispose: () => void } } | { error: string }>}
 */
export async function send(fetchFn, origin, path, timeoutMs) {
	const signal = AbortSignal.timeout(timeoutMs);
	const deadline = deadlineFor(signal);
	let pending;
	try {
		pending = fetchFn(`${origin}${path}`, {
			method: "GET",
			// No cookie, no X-API-KEY, no Authorization, no CSRF token: the headers name only what is accepted.
			headers: { Accept: "text/html,application/json;q=0.9,*/*;q=0.8" },
			// A redirect is an answer to read, not one to follow off the address being checked.
			redirect: "manual",
			credentials: "omit",
			signal
		});
		const response = await Promise.race([pending, deadline.promise]);
		if (!response || typeof response.status !== "number") {
			release(response?.body);
			deadline.dispose();
			return { error: "InvalidResponse" };
		}
		// A fetch that followed the redirect anyway answers for another address (or, in a browser, hides
		// the redirect entirely), so what it returned says nothing about the one being checked.
		if (response.redirected === true || response.type === "opaqueredirect") {
			release(response.body);
			deadline.dispose();
			return { error: "Redirected" };
		}
		return { status: response.status, response, deadline };
	} catch (err) {
		deadline.dispose();
		// A pin mismatch is not an answer about the address: it ends the check (the caller gets the error).
		const pinFailure = findTlsPinError(err);
		if (pinFailure) throw pinFailure;
		// An answer that arrives after the timeout is not wanted: let its connection go.
		Promise.resolve(pending).then(
			(late) => release(late?.body),
			() => {}
		);
		return { error: failureName(err) };
	}
}

/**
 * Reads the body of a sent request through the size limit; a read failure is reported as `{ error }`.
 * @param {{ status: number, response: Response, deadline: { promise: Promise<never>, dispose: () => void } }} sent
 * @returns {Promise<{ text: string } | { error: string }>}
 */
export async function readText(sent) {
	try {
		return { text: await readBounded(sent.response, sent.deadline.promise) };
	} catch (err) {
		return { error: failureName(err) };
	} finally {
		sent.deadline.dispose();
	}
}

/**
 * True when a redirect's Location points at /manage on the same origin. (The Location is handed over
 * separately so a caller that already read the header need not hold the response.)
 * @param {string|undefined|null} location the answer's Location header, when it has one
 * @param {string} origin the origin the request was sent to, which a relative Location resolves against
 * @returns {boolean}
 */
export function redirectsToManage(location, origin) {
	if (typeof location !== "string" || location === "") return false;
	try {
		const target = new URL(location, origin);
		return target.origin === origin && (target.pathname === MANAGE_PATH || target.pathname.startsWith(`${MANAGE_PATH}/`));
	} catch {
		return false;
	}
}

/**
 * Checks, without sending any credential, whether an address looks like a UniFi controller and
 * which kind. See the file header for the request order and the evidence behind each signal.
 *
 * @param {{
 *   baseUrl: string,
 *   fetch?: typeof fetch,
 *   tls?: { spkiPins?: string[] },
 *   timeoutMs?: number,
 * }} options
 *   `baseUrl` — the address to check, validated like `createUnifi`'s (an https origin, no path, query
 *   or userinfo; a bare host gets https). `fetch` — the injected fetch, used for every request; or, instead of it, `tls.spkiPins`
 *   (as for `createUnifi`, never both): the check then runs on a fetch pinned to those keys, built here and closed when it ends. `timeoutMs` — per request: an integer from 1 to 2147483647 (milliseconds), default 10000; a non-number or a value <= 0 falls back to the default.
 *   Any other key (a `credentials` object a caller copied from its `createUnifi` config, say) is ignored and never sent.
 * @returns {Promise<{
 *   kind: "unifi-os" | "standalone" | "not-unifi" | "unknown",
 *   evidence: Array<{ signal: string, path: string, status: number | null, matched: boolean, verified: boolean, error?: string }>,
 *   unverified: string[],
 * }>} `evidence` lists every request made, in order, with the signal it tests, the HTTP status (null when
 *   no answer came; `error` then names the failure class), whether the signal matched, and whether the
 *   signal is backed by a community client, or by answers seen on a real console (lib-unifi#59)
 *   (`verified`). `unverified` lists the matched signals that are
 *   not: a result that rests on one is only as good as unifi-cli's behaviour. No body or header value is returned.
 * @throws {ConfigError} CONFIG_BASE_URL_REQUIRED, CONFIG_FETCH_REQUIRED, CONFIG_BASE_URL_INVALID,
 *   CONFIG_BASE_URL_USERINFO, CONFIG_BASE_URL_QUERY, CONFIG_BASE_URL_FRAGMENT, CONFIG_BASE_URL_SCHEME,
 *   CONFIG_BASE_URL_PATH, CONFIG_TIMEOUT_INVALID (a non-integer `timeoutMs`, or one above 2147483647), CONFIG_TLS_INVALID, CONFIG_TLS_PINS_INVALID,
 *   CONFIG_TLS_PIN_INVALID, CONFIG_TLS_PINS_WITH_FETCH; thrown before any request is sent
 * @throws {TlsPinError} TLS_PIN_MISMATCH when the address's key matches none of the pins, after the connection and before any request byte; any other failure is `kind: "unknown"`
 *
 * @example
 * // Confirm a guess before any credential goes to it.
 * const { baseUrl } = await detectController();
 * const found = await identifyController({ baseUrl, tls: { spkiPins } });
 * if (found.kind === "unifi-os" || found.kind === "standalone") {
 *   const unifi = await createUnifi({ baseUrl, tls: { spkiPins }, credentials });
 * }
 */
export async function identifyController(options = {}) {
	const { settings, spkiPins } = resolveConfig(options ?? {});
	const { origin, timeoutMs } = settings;
	// With `tls.spkiPins` the pinned fetch is built here, after the options are validated, and closed when the check ends.
	const pinned = spkiPins ? pinnedFetchFor(spkiPins, timeoutMs) : null;
	try {
		return await identify({ fetchFn: pinned?.fetch ?? settings.fetch, origin, timeoutMs });
	} finally {
		pinned?.close();
	}
}

/**
 * The request sequence of `identifyController`, over an already-built fetch.
 * @param {{ fetchFn: Function, origin: string, timeoutMs: number }} input
 */
async function identify({ fetchFn, origin, timeoutMs }) {
	const evidence = [];

	/**
	 * Sends one request and records its evidence entry; `test(text, status)` decides `matched` from the body text and the status.
	 * Returns the outcome for the caller's classification.
	 */
	async function check(signal, path, verified, test) {
		const sent = await send(fetchFn, origin, path, timeoutMs);
		if ("error" in sent) {
			evidence.push({ signal, path, status: null, matched: false, verified, error: sent.error });
			return { failed: true };
		}
		const read = await readText(sent);
		if ("error" in read) {
			evidence.push({ signal, path, status: sent.status, matched: false, verified, error: read.error });
			return { failed: true, status: sent.status };
		}
		const matched = test(read.text, sent.status);
		evidence.push({ signal, path, status: sent.status, matched, verified });
		return { failed: false, matched, status: sent.status };
	}

	const finish = (kind) => ({
		kind,
		evidence,
		unverified: [...new Set(evidence.filter((entry) => entry.matched && !entry.verified).map((entry) => entry.signal))]
	});

	// 1. The root.
	const rootPath = "/";
	const first = await send(fetchFn, origin, rootPath, timeoutMs);
	if ("error" in first) {
		evidence.push({ signal: "root-ok", path: rootPath, status: null, matched: false, verified: true, error: first.error });
		return finish("unknown");
	}
	const rootStatus = first.status;
	let rootIsManageRedirect = false;
	let rootIsOk = false;
	if (rootStatus === 200) {
		const read = await readText(first);
		if ("error" in read) {
			evidence.push({ signal: "root-ok", path: rootPath, status: rootStatus, matched: false, verified: true, error: read.error });
			return finish("unknown");
		}
		const rootContentType = first.response.headers?.get?.("content-type") ?? null;
		if (isManagePage(read.text)) {
			evidence.push({ signal: "root-manage-page", path: rootPath, status: rootStatus, matched: true, verified: true });
			return finish("standalone");
		}
		// The console's start page (lib-unifi#59): 200 HTML with either mark ends the check after one request.
		if (isStartPage(rootStatus, rootContentType, read.text)) {
			evidence.push({ signal: "root-unifi-os", path: rootPath, status: rootStatus, matched: true, verified: true });
			return finish("unifi-os");
		}
		rootIsOk = true;
		evidence.push({ signal: "root-ok", path: rootPath, status: rootStatus, matched: true, verified: true });
	} else {
		// The body is not needed: let it go without waiting for it.
		release(first.response.body);
		first.deadline.dispose();
		const redirected = rootStatus >= 300 && rootStatus <= 399;
		rootIsManageRedirect = redirected && redirectsToManage(first.response.headers?.get?.("location"), origin);
		evidence.push({
			signal: redirected ? "root-redirect-manage" : "root-ok",
			path: rootPath,
			status: rootStatus,
			matched: rootIsManageRedirect,
			verified: true
		});
	}

	// 2. A 200 root: the console's own proxy paths decide, then, when neither matched, /api/system (#61).
	if (rootIsOk) {
		let inconclusive = false;
		for (const [signal, path] of [
			["proxy-network-api", PROXY_NETWORK_PATH],
			["proxy-protect-api", PROXY_PROTECT_PATH]
		]) {
			const outcome = await check(signal, path, false, (text, status) => isProxyNotFound(status, text));
			if (outcome.matched) return finish("unifi-os");
			// A failure, a server error, or a login wall says nothing either way; a 429 counts the same from now on.
			if (outcome.failed || outcome.status >= 500 || outcome.status === 401 || outcome.status === 403 || outcome.status === 429) {
				inconclusive = true;
			}
		}
		// Neither proxy matched. A console that answers both applications `not-found` answers both proxy paths with its start page and carries no
		// `Cannot GET /api` mark, so the last word is its own system-info answer: a 2xx JSON body with a non-empty text `hardware.shortname`
		// is a console (lib-unifi#59, seen without a login). A failure, a 401, a 403, a 429 or a 5xx there is inconclusive, like on the
		// proxy paths.
		const system = await check("system-info", SYSTEM_INFO_PATH, true, (text, status) => isConsoleSystemInfo(status, text));
		if (system.matched) return finish("unifi-os");
		if (system.failed || system.status >= 500 || system.status === 401 || system.status === 403 || system.status === 429) {
			inconclusive = true;
		}
		return finish(inconclusive ? "unknown" : "not-unifi");
	}

	// 3. Any other root answer: the status document a standalone Network application serves without a login.
	const status = await check("status-meta", STATUS_PATH, true, (text) => {
		try {
			return isStatusShape(JSON.parse(text));
		} catch {
			return false;
		}
	});
	if (status.matched) return finish("standalone");
	if (status.failed || status.status >= 500 || rootStatus >= 500) return finish("unknown");
	// A redirect to /manage that /status did not confirm is a half signal, not a verdict.
	return finish(rootIsManageRedirect ? "unknown" : "not-unifi");
}
