/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/discover.mjs
 *	@Date: 2026-12-13T00:00:00-08:00 (1765622400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-13T00:00:00-08:00 (1765622400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview `discoverController` (lib-unifi#59): what runs at one address, without a login. It asks the few requests the
 * design's answer rules can judge — never a credential — and reports the kind (a UniFi OS console, a standalone Network
 * application, not UniFi, or unknown), the applications of a console (`found` / `not-found` / `unknown` with a reason), the
 * certificate when the library read it itself, and the evidence of every request. The answer rules are the shared ones of
 * `src/lib/drivers/unifi-os/console.mjs`; the request plumbing is the same `identifyController` uses. Nothing here scans a
 * range, listens for broadcast discovery, or asks about an application beyond the five known paths.
 *
 * Request budget per port: a console costs 8 (`/`, `/api/system`, the control, the five applications), a standalone
 * controller or a not-UniFi address 2 (`/` and one of `/status` or `/api/system`). Without a port, 443, 8443 and 11443 are
 * tried in order, stopping at the first console or standalone controller — at most 12 requests. Each request gets
 * `timeoutMs` (default 3000) and the whole call 15 seconds: what was learned by then is returned and the rest is
 * `no-answer`. No retries. Bodies are read up to 64 KiB. Everything known about the answers was seen on real devices
 * without a login (one console and one recorder, UniFi OS 6.0); where nothing was measured the result is `unknown`, with
 * the two documented exceptions `not-unifi` (a judgement from absence) and `not-found` (which can also mean a stopped
 * application).
 */

import { ConfigError, findTlsPinError } from "./errors.mjs";
import { redactUserinfo } from "./redact.mjs";
import { normalizeTimeout } from "./config.mjs";
import { parseSpkiPin, readSpkiPinsOption } from "./tls/pins.mjs";
import { readSpkiPin } from "./tls/read-pin.mjs";
import { pinnedFetchFor } from "./tls/pinned-fetch.mjs";
import {
	CONTROL_PATH,
	appState,
	hasJsonError,
	isConsoleSystemInfo,
	isLoginRedirect,
	isManagePage,
	isStartPage,
	isStatusShape
} from "./drivers/unifi-os/console.mjs";
import { readText, redirectsToManage, send } from "./identify.mjs";
import { failureName } from "./safe-text.mjs";

/** The whole call's time limit: when it runs out, what was learned is returned and the rest is `no-answer`. */
const WHOLE_CALL_MS = 15000;
/** The default per-request timeout. */
const DEFAULT_TIMEOUT_MS = 3000;
/** The ports tried without one, in order; the first UniFi OS console or standalone controller stops the walk. */
const DEFAULT_PORTS = [443, 8443, 11443];
/** The applications asked on a console, in the design's order. Talk and Connect's paths were never seen on a real device. */
const APPS = ["network", "protect", "access", "talk", "connect"];
/** The applications whose paths no real device has answered: their states are never `verified`, and never `not-found`. */
const UNSEEN_APPS = new Set(["talk", "connect"]);

/** The proxy path of one application. */
const appPath = (app) => `/proxy/${app}/api`;

/**
 * True when a `/status` body has the status shape (the shared rule, over the body text).
 * @param {string} text
 * @returns {boolean}
 */
function statusShape(text) {
	try {
		return isStatusShape(JSON.parse(text));
	} catch {
		return false;
	}
}

/**
 * The model and name a console's `/api/system` body shows — `hardware.shortname` and the top-level `name`, and nothing
 * else: the MAC, the cloud domain and the SSO fields of that answer are never returned. Both are null when the body does
 * not show them.
 * @param {string} text
 * @returns {{ model: string|null, name: string|null }}
 */
function consoleIdentity(text) {
	try {
		const parsed = JSON.parse(text);
		const shortname = parsed?.hardware?.shortname;
		const name = parsed?.name;
		return {
			model: typeof shortname === "string" && shortname.trim() !== "" ? shortname : null,
			name: typeof name === "string" && name.trim() !== "" ? name : null
		};
	} catch {
		return { model: null, name: null };
	}
}

/**
 * The version a standalone controller's `/status` body shows, when it shows one.
 * @param {string} text
 * @returns {string|null}
 */
function standaloneVersion(text) {
	try {
		const version = JSON.parse(text)?.meta?.server_version;
		return typeof version === "string" && version.trim() !== "" ? version : null;
	} catch {
		return null;
	}
}

/**
 * Resolves `discoverController`'s own config. Unlike `resolveConfig` it allows plain http (only when the caller writes
 * `http://`), allows neither pins nor a fetch (the key is then read by handshake), and takes the port from the address:
 * a written port (including `:443`) is the only one asked, a bare host walks 443, 8443 and 11443. Any other option —
 * `credentials`, say — is ignored and never sent.
 * @param {{ baseUrl?: unknown, fetch?: unknown, tls?: { spkiPins?: unknown }, timeoutMs?: unknown }} raw
 * @returns {{ http: boolean, mode: "http"|"fetch"|"pins"|"read", fetchFn: typeof fetch, pins: Buffer[]|null,
 *   timeoutMs: number, origins: string[], ports: number[] }}
 * @throws {ConfigError} CONFIG_BASE_URL_REQUIRED, CONFIG_BASE_URL_INVALID, CONFIG_BASE_URL_USERINFO, CONFIG_BASE_URL_QUERY,
 *   CONFIG_BASE_URL_FRAGMENT, CONFIG_BASE_URL_SCHEME, CONFIG_BASE_URL_PATH, CONFIG_FETCH_REQUIRED, CONFIG_TLS_PINS_WITH_FETCH,
 *   CONFIG_TLS_PINS_WITH_HTTP, the `tls` codes of `readSpkiPinsOption`, CONFIG_TIMEOUT_INVALID — all before any connection
 */
function resolveDiscoverConfig(raw = {}) {
	if (typeof raw?.baseUrl !== "string" || raw.baseUrl.trim() === "") {
		throw new ConfigError("CONFIG_BASE_URL_REQUIRED", 'discoverController requires a `baseUrl`, e.g. "https://192.0.2.1"');
	}
	const written = raw.baseUrl.trim();
	// Plain http only when the caller wrote it: `http://` stays http, everything else is https. Any other
	// scheme is refused before it can be misread as a host name.
	const http = /^http:\/\//i.test(written);
	if (!/^https?:\/\//i.test(written) && /^[a-z][a-z0-9+.-]*:\/\//i.test(written)) {
		throw new ConfigError(
			"CONFIG_BASE_URL_SCHEME",
			`baseUrl must be https — http is only used when the caller writes http://: ${JSON.stringify(redactUserinfo(raw.baseUrl))}`
		);
	}
	const withScheme = /^https?:\/\//i.test(written) ? written : `https://${written.replace(/^\/+/, "")}`;
	let parsed;
	try {
		parsed = new URL(withScheme);
	} catch {
		throw new ConfigError("CONFIG_BASE_URL_INVALID", "baseUrl is not a usable URL (the value is not echoed: it may carry credentials)");
	}
	const shown = JSON.stringify(redactUserinfo(raw.baseUrl));
	if (parsed.username !== "" || parsed.password !== "") {
		throw new ConfigError(
			"CONFIG_BASE_URL_USERINFO",
			"baseUrl must not carry userinfo (op:password@host) — discoverController sends no credential at all (the value is not echoed)"
		);
	}
	if (parsed.search !== "") {
		throw new ConfigError("CONFIG_BASE_URL_QUERY", `baseUrl must be the origin only — a query is not supported: ${shown}`);
	}
	if (parsed.hash !== "") {
		throw new ConfigError("CONFIG_BASE_URL_FRAGMENT", `baseUrl must be the origin only — a fragment is not supported: ${shown}`);
	}
	if (parsed.protocol !== "https:" && !(http && parsed.protocol === "http:")) {
		throw new ConfigError("CONFIG_BASE_URL_SCHEME", `baseUrl must be https — http is only used when the caller writes http://: ${shown}`);
	}
	if (parsed.pathname !== "" && parsed.pathname !== "/") {
		throw new ConfigError("CONFIG_BASE_URL_PATH", `baseUrl must name the origin only — a path is not supported: ${shown}`);
	}
	const pins = readSpkiPinsOption(raw.tls);
	const callerFetch = typeof raw.fetch === "function" ? raw.fetch : null;
	if (raw.fetch !== undefined && raw.fetch !== null && callerFetch === null) {
		throw new ConfigError("CONFIG_FETCH_REQUIRED", "`fetch` must be a function");
	}
	if (pins !== null && callerFetch !== null) {
		throw new ConfigError(
			"CONFIG_TLS_PINS_WITH_FETCH",
			"`fetch` and `tls.spkiPins` cannot be given together: a caller's fetch would not be bound to the pins. Pass one of them"
		);
	}
	if (http && pins !== null) {
		throw new ConfigError(
			"CONFIG_TLS_PINS_WITH_HTTP",
			"http:// and `tls.spkiPins` cannot be given together: a pin authenticates TLS, and plain http has none"
		);
	}
	// A written port (including :443) is the only one asked; a bare host walks the design's three. Plain http does not
	// walk at all: only the written port, or the scheme's own 80.
	const writtenPort = parsed.port === "" ? null : Number(parsed.port);
	const defaultPort = parsed.protocol === "https:" ? 443 : 80;
	const ports = writtenPort !== null ? [writtenPort] : http ? [defaultPort] : [...DEFAULT_PORTS];
	const origins = ports.map((port) =>
		port === defaultPort ? `${parsed.protocol}//${parsed.hostname}` : `${parsed.protocol}//${parsed.hostname}:${port}`
	);
	return {
		http,
		mode: http ? "http" : callerFetch ? "fetch" : pins ? "pins" : "read",
		fetchFn: http ? (callerFetch ?? globalThis.fetch) : callerFetch,
		pins,
		timeoutMs: normalizeTimeout("timeoutMs", raw.timeoutMs, DEFAULT_TIMEOUT_MS),
		origins,
		ports
	};
}

/** An answer descriptor with no answer: the request failed before or without one. */
const noAnswer = (status, error) => ({ failed: true, status, text: "", contentType: null, location: null, loginRedirect: false, error });

/**
 * Sends one credential-free GET and reads its body through the size limit, as one answer descriptor the shared rules
 * read. The whole call's remaining time bounds every wait: a request that would start with none left is never sent, and
 * each request's own timeout is cut to the time that remains, so no answer can arrive after the whole call runs out. The
 * only throw is a `TlsPinError`, returned in the descriptor as `pinError` for the caller to judge.
 * @param {Function} fetchFn
 * @param {string} origin
 * @param {string} path
 * @param {number} timeoutMs
 * @param {number} wholeCallEnd
 * @returns {Promise<import("./drivers/unifi-os/console.mjs").Answer & { location: string|null, error?: string, pinError?: import("./errors.mjs").TlsPinError }>}
 */
async function askOne(fetchFn, origin, path, timeoutMs, wholeCallEnd) {
	const remaining = wholeCallEnd - Date.now();
	if (remaining <= 0) return noAnswer(null, "TimeoutError");
	let sent;
	try {
		sent = await send(fetchFn, origin, path, Math.min(timeoutMs, remaining));
	} catch (err) {
		const pinFailure = findTlsPinError(err);
		return { ...noAnswer(null, failureName(err)), ...(pinFailure ? { pinError: pinFailure } : {}) };
	}
	if ("error" in sent) return noAnswer(null, sent.error);
	const read = await readText(sent);
	if ("error" in read) return noAnswer(sent.status, read.error);
	const location = sent.response.headers?.get?.("location") ?? null;
	return {
		failed: false,
		status: sent.status,
		text: read.text,
		contentType: sent.response.headers?.get?.("content-type") ?? null,
		location,
		loginRedirect: isLoginRedirect(sent.status, location, `${origin}${path}`)
	};
}

/**
 * One port's request sequence and kind decision. At most two requests decide: the root, then the one follow-up the root
 * answer calls for (`/api/system` on a bare 200 root, `/status` on anything else). A console decided here still needs its
 * identity and application round, which the caller asks on the same fetch. In the pins mode a key that matches none of
 * the caller's pins refuses the port's first request before any byte goes out: the port is skipped, and the error is
 * returned in `pinRefused` for the caller to move on (or throw, when no port matched). A key that changes after that
 * first request refuses a later one — in the pins mode that is the caller's contract and it is thrown; in the read mode
 * it is an answer of `no-answer`, never a throw.
 * @param {{
 *   origin: string, port: number, fetchFn: Function, mode: "http"|"fetch"|"pins"|"read",
 *   timeoutMs: number, wholeCallEnd: number, evidence: object[]
 * }} input
 * @returns {Promise<{ kind: "unifi-os"|"standalone"|null, answered: boolean, inconclusive: boolean,
 *   systemAnswer?: object|null, statusAnswer?: object|null, fetchFn?: Function, pinRefused?: import("./errors.mjs").TlsPinError }>}
 */
async function probePort({ origin, port, fetchFn, mode, timeoutMs, wholeCallEnd, evidence }) {
	const answerOf = (path) => askOne(fetchFn, origin, path, timeoutMs, wholeCallEnd);
	const record = (signal, path, answer, matched, verified) => {
		evidence.push({
			signal,
			path,
			port,
			status: answer.failed ? null : answer.status,
			matched,
			verified,
			...(answer.error ? { error: answer.error } : {})
		});
	};

	const root = await answerOf("/");
	if (root.pinError && mode === "pins") return { kind: null, answered: false, inconclusive: false, pinRefused: root.pinError };
	let kind = null;
	let answered = false;
	let inconclusive = false;
	let systemAnswer = null;
	let statusAnswer = null;

	if (root.failed) {
		// No answer came: nothing about the address, and the port is inconclusive by the not-UniFi rule.
		record("root-ok", "/", root, false, true);
		return { kind, answered, inconclusive: true, systemAnswer, statusAnswer, fetchFn };
	}
	answered = true;
	if (isStartPage(root.status, root.contentType, root.text)) {
		record("root-unifi-os", "/", root, true, true);
		kind = "unifi-os";
	} else if (isManagePage(root.text)) {
		record("root-manage-page", "/", root, true, true);
		kind = "standalone";
	} else if (root.status === 200) {
		record("root-ok", "/", root, false, true);
		// A 200 root without either mark could be anything, so the console's own system-info answer decides (seen on a
		// real console without a login). /status is not asked here: the two-request budget for a port that is not a
		// console is spent, and a standalone controller's root does not answer a bare 200 — it goes to /manage.
		systemAnswer = await answerOf("/api/system");
		if (systemAnswer.pinError && mode === "pins") throw systemAnswer.pinError;
		const matched = isConsoleSystemInfo(systemAnswer.status, systemAnswer.text);
		record("system-info", "/api/system", systemAnswer, matched, true);
		if (matched) kind = "unifi-os";
		else if (
			systemAnswer.failed ||
			systemAnswer.status >= 500 ||
			systemAnswer.status === 401 ||
			systemAnswer.status === 403 ||
			systemAnswer.status === 429
		) {
			inconclusive = true;
		}
	} else {
		record("root-ok", "/", root, false, true);
		if (root.status >= 500 || root.status === 401 || root.status === 403 || root.status === 429) inconclusive = true;
		const redirected = root.status >= 300 && root.status <= 399;
		const toManage = redirected && redirectsToManage(root.location, origin);
		if (toManage) {
			// A standalone controller's root goes to /manage; /status confirms it. Unconfirmed, the redirect is a half
			// signal and the port is inconclusive, whatever /status answered.
			record("root-redirect-manage", "/", root, true, true);
			statusAnswer = await answerOf("/status");
			if (statusAnswer.pinError && mode === "pins") throw statusAnswer.pinError;
			const shape = !statusAnswer.failed && statusShape(statusAnswer.text);
			record("status-meta", "/status", statusAnswer, shape, true);
			if (shape) kind = "standalone";
			else inconclusive = true;
		} else {
			// Any other answer (a 404, a login wall, a redirect elsewhere): the status document a standalone Network
			// application serves without a login decides the standalone kind, else the port is conclusive or not.
			statusAnswer = await answerOf("/status");
			if (statusAnswer.pinError && mode === "pins") throw statusAnswer.pinError;
			const shape = !statusAnswer.failed && statusShape(statusAnswer.text);
			record("status-meta", "/status", statusAnswer, shape, true);
			if (shape) kind = "standalone";
			else if (
				statusAnswer.failed ||
				statusAnswer.status >= 500 ||
				statusAnswer.status === 401 ||
				statusAnswer.status === 403 ||
				statusAnswer.status === 429
			) {
				inconclusive = true;
			}
		}
	}
	return { kind, answered, inconclusive, systemAnswer, statusAnswer, fetchFn };
}

/**
 * Checks, without sending any credential, what runs at one address: which kind, and, on a UniFi OS console, the state of
 * each application. See the file header for the request budget, the ports and the time limits.
 *
 * @param {{
 *   baseUrl: string,
 *   fetch?: typeof fetch,
 *   tls?: { spkiPins?: string[] },
 *   timeoutMs?: number,
 * }} options
 *   `baseUrl` — a host, or an origin (a bare host gets https). `fetch` — the caller's fetch, used for every request; or,
 *   instead of it, `tls.spkiPins` (never both): the requests then run on a fetch pinned to those keys, built here. With
 *   neither, the key is read by handshake first (`readSpkiPin`) and the requests run on a fetch pinned to that key — a
 *   self-signed console is read on first contact, and `certificate.pinned` is false. `http://` is used only when the
 *   caller writes it, and never together with pins. `timeoutMs` — per request, default 3000. Any other key (a
 *   `credentials` object, say) is ignored and never sent.
 * @returns {Promise<{
 *   kind: "unifi-os"|"standalone"|"not-unifi"|"unknown",
 *   baseUrl: string,
 *   model: string|null,
 *   name: string|null,
 *   version: string|null,
 *   apps: Record<string, { state: "found"|"not-found"|"unknown", reason: string|null, version: string|null, verified?: boolean }>,
 *   certificate: { pin: string, fingerprint256: string, selfSigned: boolean, chainTrusted: boolean, pinned: boolean }|null,
 *   evidence: Array<{ signal: string, path: string, port: number, status: number|null, matched: boolean, verified: boolean, error?: string }>,
 * }>} `model` and `name` come from the console's `/api/system` (`hardware.shortname` and `name`, and nothing else of that
 *   answer). `version` is a standalone controller's `meta.server_version`, else null — the console answers seen do not
 *   show one. `apps` holds the five applications when the kind is `unifi-os` (each `found`, `not-found` or `unknown` with
 *   a reason; Talk and Connect carry `verified: false` when `found`, because their paths were never seen, and answer
 *   `path-unverified` instead of `not-found`), the Network application and four `not-asked` when it is `standalone`, and
 *   is empty otherwise. `certificate` is what the library read by its own handshake (never with the caller's fetch, pins
 *   or plain http, where it is null). `evidence` lists every request, with the port it went to. The result says what the
 *   address looks like, never that it is the right device.
 * @throws {ConfigError} CONFIG_BASE_URL_REQUIRED, CONFIG_BASE_URL_INVALID, CONFIG_BASE_URL_USERINFO, CONFIG_BASE_URL_QUERY,
 *   CONFIG_BASE_URL_FRAGMENT, CONFIG_BASE_URL_SCHEME, CONFIG_BASE_URL_PATH, CONFIG_FETCH_REQUIRED, CONFIG_TLS_PINS_WITH_FETCH,
 *   CONFIG_TLS_PINS_WITH_HTTP, the `tls` codes of `readSpkiPinsOption`, CONFIG_TIMEOUT_INVALID — before any connection
 * @throws {TlsPinError} with `tls.spkiPins`, when the address's key matches none of them (a mismatch on one port of a
 *   walk moves on to the next; the error is thrown only when no port matched) — or when a key that had matched stops
 *   matching partway through the call
 */
export async function discoverController(options = {}) {
	const config = resolveDiscoverConfig(options ?? {});
	const wholeCallEnd = Date.now() + WHOLE_CALL_MS;
	const evidence = [];
	const certificates = [];
	const closers = [];
	let sharedPinnedFetch = null;
	let lastPinRefusal = null;

	try {
		let decided = null;
		let answeredAny = false;
		let inconclusiveAny = false;

		for (let index = 0; index < config.origins.length; index++) {
			// No time left: what was learned is returned, and nothing further is asked.
			if (Date.now() >= wholeCallEnd) break;
			const origin = config.origins[index];
			const port = config.ports[index];
			let fetchFn;
			if (config.mode === "pins") {
				if (!sharedPinnedFetch) {
					sharedPinnedFetch = pinnedFetchFor(config.pins, config.timeoutMs);
					closers.push(sharedPinnedFetch.close);
				}
				fetchFn = sharedPinnedFetch.fetch;
			} else if (config.mode === "read") {
				// First contact with a self-signed console: the key is read by handshake only (no HTTP request), and the
				// port's requests then run on a fetch pinned to that key. A port whose key cannot be read is skipped —
				// it says nothing about the address.
				const remaining = wholeCallEnd - Date.now();
				if (remaining <= 0) break;
				let observed;
				try {
					observed = await readSpkiPin({ baseUrl: origin, timeoutMs: Math.min(config.timeoutMs, remaining) });
				} catch {
					continue;
				}
				certificates.push({
					origin,
					certificate: {
						pin: observed.pin,
						fingerprint256: observed.fingerprint256,
						selfSigned: observed.selfSigned,
						chainTrusted: observed.chainTrusted,
						pinned: false
					}
				});
				const pinned = pinnedFetchFor([parseSpkiPin(observed.pin)], config.timeoutMs);
				closers.push(pinned.close);
				fetchFn = pinned.fetch;
			} else {
				// Plain http, or the caller's own fetch: no handshake of the library's own.
				fetchFn = config.fetchFn;
			}

			const result = await probePort({ origin, port, fetchFn, mode: config.mode, timeoutMs: config.timeoutMs, wholeCallEnd, evidence });
			if (result.pinRefused) {
				// The port's key matches none of the caller's pins, before any request byte: move on to the next port.
				lastPinRefusal = result.pinRefused;
				continue;
			}
			if (result.kind) {
				decided = { ...result, origin, port };
				break;
			}
			answeredAny = answeredAny || result.answered;
			inconclusiveAny = inconclusiveAny || result.inconclusive;
		}

		if (!decided && lastPinRefusal && !answeredAny) {
			// Every port of the walk refused the caller's pins: no port matched, so the caller hears it.
			throw lastPinRefusal;
		}

		const kind = decided?.kind ?? (answeredAny && !inconclusiveAny ? "not-unifi" : "unknown");
		const baseUrl = decided?.origin ?? config.origins[0];
		const certificate = certificates.find((entry) => entry.origin === (decided?.origin ?? config.origins[0]))?.certificate ?? null;

		if (kind === "standalone") {
			// The other applications were not asked: an older device can run Protect on another port of the same address.
			const notAsked = { state: "unknown", reason: "not-asked", version: null };
			const version = decided.statusAnswer && !decided.statusAnswer.failed ? standaloneVersion(decided.statusAnswer.text) : null;
			return {
				kind,
				baseUrl,
				model: null,
				name: null,
				version,
				apps: {
					network: { state: "found", reason: null, version },
					protect: notAsked,
					access: notAsked,
					talk: notAsked,
					connect: notAsked
				},
				certificate,
				evidence
			};
		}

		if (kind === "unifi-os") {
			// The identity, when the root's start page decided the kind and /api/system has not been asked yet.
			let systemAnswer = decided.systemAnswer;
			if (!systemAnswer) {
				systemAnswer = await askOne(decided.fetchFn, decided.origin, "/api/system", config.timeoutMs, wholeCallEnd);
				if (systemAnswer.pinError && config.mode === "pins") throw systemAnswer.pinError;
				evidence.push({
					signal: "system-info",
					path: "/api/system",
					port: decided.port,
					status: systemAnswer.failed ? null : systemAnswer.status,
					matched: isConsoleSystemInfo(systemAnswer.status, systemAnswer.text),
					verified: true,
					...(systemAnswer.error ? { error: systemAnswer.error } : {})
				});
			}
			const { model, name } = consoleIdentity(systemAnswer.failed ? "" : systemAnswer.text);

			// The control and the five applications, all at once, on the deciding port's fetch. Whatever time is left
			// bounds the round: an answer that cannot start, or cannot finish, is `no-answer`.
			const answerOf = (path) => askOne(decided.fetchFn, decided.origin, path, config.timeoutMs, wholeCallEnd);
			const [control, ...appAnswers] = await Promise.all([answerOf(CONTROL_PATH), ...APPS.map((app) => answerOf(appPath(app)))]);
			for (const answer of [control, ...appAnswers]) {
				if (answer.pinError && config.mode === "pins") throw answer.pinError;
			}
			const controlStartPage = !control.failed && isStartPage(control.status, control.contentType, control.text);
			evidence.push({
				signal: "app-control",
				path: CONTROL_PATH,
				port: decided.port,
				status: control.failed ? null : control.status,
				matched: controlStartPage,
				verified: true,
				...(control.error ? { error: control.error } : {})
			});
			// An application is `not-found` only beside another one that answered `found` by rule 2: the console must
			// show that it tells names apart before a start-page answer means anything.
			const foundByRule2 = APPS.map(
				(_app, index) => controlStartPage && appAnswers[index].status === 401 && hasJsonError(appAnswers[index].text)
			);
			const apps = {};
			for (let index = 0; index < APPS.length; index++) {
				const app = APPS[index];
				const answer = appAnswers[index];
				const anotherFound = foundByRule2.some((found, other) => found && other !== index);
				const entry = appState(answer, control, anotherFound);
				const unseen = UNSEEN_APPS.has(app);
				evidence.push({
					signal: `app-${app}`,
					path: appPath(app),
					port: decided.port,
					status: answer.failed ? null : answer.status,
					matched: entry.state === "found" || entry.state === "not-found",
					verified: !unseen,
					...(answer.error ? { error: answer.error } : {})
				});
				if (unseen && entry.state === "found") {
					// Talk and Connect's paths were never seen on a real device, so their `found` is not verified.
					apps[app] = { state: "found", reason: null, version: null, verified: false };
				} else if (unseen && controlStartPage && !answer.failed && isStartPage(answer.status, answer.contentType, answer.text)) {
					// A start-page answer on an unverified path is never `not-found`: we do not know the path is right.
					apps[app] = { state: "unknown", reason: "path-unverified", version: null };
				} else {
					apps[app] = { state: entry.state, reason: entry.reason, version: null };
				}
			}
			return { kind, baseUrl, model, name, version: null, apps, certificate, evidence };
		}

		// not-unifi, or unknown: no application was asked.
		return { kind, baseUrl, model: null, name: null, version: null, apps: {}, certificate, evidence };
	} finally {
		for (const close of closers.splice(0)) close();
	}
}
