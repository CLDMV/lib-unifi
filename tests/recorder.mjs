/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/recorder.mjs
 *	@Date: 2026-11-28T04:47:33-08:00 (1795870053)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T16:57:51-08:00 (1797123471)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The fixture recorder (PLAN §6.2, "Fixtures") — MAINTAINER ONLY.
 *
 * It reads the controller endpoints the committed fixtures document (plus the ones the open "verify against a capture"
 * issues need: the v2 devices, device, clients/active, clients/history and stat/alluser reads #49, the pre-v2 static-dns collection #10, the admin reads #11, the version fields #12, the forward-domain
 * records #13 and the gateway rows #25), scrubs every name, MAC, IP, id and token out of each answer
 * (tests/helpers/scrub.mjs, against that endpoint's allow-list) and writes the scrubbed JSON to `tmp/fixtures-recorded/`,
 * a gitignored scratch directory. Nothing recorded is ever committed: the committed fixtures stay hand-written; the
 * recorded output exists so the maintainer can eyeball real response shapes (field presence, envelope variants) against
 * the hand-written ones. `index.json` in the same directory lists every read with `recorded`, `failed`, `skipped` or `stopped` (and why).
 *
 * The Protect-only mode (`--protect`, lib-unifi#69) runs the same tool against a console whose Network application is not found: it
 * logs in once, asks a frozen list of reads, and writes no answer values at all — per read the HTTP status, the media type, whether
 * the answer is the start page, whether it equals the control answer, and for JSON the field names and types, versions excepted.
 * `recordProtectOnly()` is its entry, `protectSender()` the one place its requests go out from, `summarizeAnswer()` the summarizer.
 *
 * The two lanes authenticate separately (a console answers a request carrying both the session and the API key with a 401): legacy
 * reads send only the cookie and CSRF token, official reads only X-API-KEY, and without an API_KEY the official reads are skipped.
 *
 * The recorder sends GETs and the one login POST (`/api/auth/login`), and nothing else. It never writes to the controller;
 * it does not send the `cmd/sitemgr` get-admins command, which is a POST. Every read is a fixed path from the table in
 * `record()`; the only values taken from an answer are the first row's id for the detail reads, and only when it is a
 * plain path segment.
 *
 * Usage (maintainer, from a lib-unifi dev checkout on a host that can reach the controller):
 *
 *   npm run record                      # reads ~/.config/lib-unifi/recorder.env (override: LIB_UNIFI_RECORDER_ENV=<file>)
 *   npm run record -- --site <site>     # a site other than "default"
 *
 * The env file holds BASE_URL, UNIFI_USERNAME, PASSWORD, UNIFI_SPKI_PIN and (for the official reads) API_KEY, one `NAME=value` per line.
 * BASE_URL is an IP address or a name, with a port if needed, or http(s)://host[:port]; `consoleAddress` builds the address from it,
 * and a terminal is shown it before any login is sent.
 * BASE_URL and SITE may also arrive as --base-url / --site arguments; the credentials come from the environment ONLY,
 * never argv, where they would show in `ps` (review N-B). They are used in memory only.
 *
 * TLS trust. The console's certificate is self-signed, so the connection is pinned to its key, not to a CA chain. UNIFI_SPKI_PIN is
 * one pin or a comma-separated list (any spelling `createPinnedFetch` accepts); with it, every request goes through the library's
 * pinned fetch, and a key that matches no pin exits 3 with one line naming the presented key (never the host) before any credential
 * is sent. First run, with no pin yet:
 *
 *   1. `npm run record` with no UNIFI_SPKI_PIN: the recorder reads the key the console presents (a handshake only: no HTTP request,
 *      the credentials are never looked at), prints the pin, the certificate fingerprint and the line to add, and exits 2.
 *   2. Compare the fingerprint with the certificate the console itself shows, out of band.
 *   3. Add `UNIFI_SPKI_PIN=sha256/...` to the env file.
 *   4. `npm run record` again: it records.
 *
 * `--insecure-skip-pin` (command line only, never an environment variable) skips the check for one run: a warning is printed on
 * every run and the connection uses a recorder-local https.Agent with certificate checks off, so the process-wide TLS settings and
 * the global fetch are untouched. It is refused when UNIFI_SPKI_PIN is also set. Prefer the pin.
 *
 * `record()` is exported for the tests: it takes the `fetch` to use, so the suite drives it with a mock and never
 * reaches a network.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import https from "node:https";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createScrubber, scrub } from "./helpers/scrub.mjs";
import { findTlsPinError } from "../src/lib/errors.mjs";
import { versionReadings } from "../src/lib/controller.mjs";
import { CONTROL_PATH, isStartPage } from "../src/lib/drivers/unifi-os/console.mjs";
import { createHttpsFetch } from "../src/lib/tls/https-fetch.mjs";
import { createPinnedFetch } from "../src/lib/tls/pinned-fetch.mjs";
import { readSpkiPin } from "../src/lib/tls/read-pin.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The provenance marker every written file carries. */
const SOURCE_MARKER = "recorded from a live controller by the maintainer and scrubbed (tests/recorder.mjs); never committed";

/** The provenance marker the Protect-only mode's index.json carries: it writes no answer value at all. */
const PROTECT_SOURCE_MARKER =
	"recorded from a live controller by the maintainer (tests/recorder.mjs, Protect-only mode); no answer value is written; never committed";

/**
 * An error whose message the recorder wrote itself, so it can be printed as it is (it never carries a host, a URL or an answer).
 * @param {string} message
 * @param {string} [name]
 * @returns {Error}
 */
function fixedError(message, name = "Error") {
	const err = new Error(message);
	err.name = name;
	err.safe = true;
	return err;
}

/** An error name as it is written: letters only, at most 40 of them — anything else was planted, and becomes `Error`. */
export const errorNameOf = (err) => (typeof err?.name === "string" && /^[A-Za-z]{1,40}$/.test(err.name) ? err.name : "Error");

/**
 * The line printed for a failed run: the error's name and code and a fixed reason, never its message (a connection error's message
 * can carry the console's address). The recorder's own fixed messages are printed as they are.
 * @param {unknown} err
 * @returns {string}
 */
export function describeError(err) {
	if (err?.safe === true && typeof err.message === "string") return err.message;
	const name = errorNameOf(err);
	const raw = err?.code ?? err?.cause?.code;
	const code = typeof raw === "string" && /^[A-Z0-9_]{2,40}$/.test(raw) ? raw : null;
	return `${name}${code ? ` (${code})` : ""}: the request failed; no address or detail is printed`;
}

/** A value that is safe as one URL path segment: no slash, no query, not `.` or `..`. */
const SAFE_SEGMENT = /^[A-Za-z0-9:._-]+$/;

/**
 * Returns the value when it is a plain path segment, else null.
 * @param {unknown} value
 * @returns {string|null}
 */
function segment(value) {
	if (typeof value !== "string" && typeof value !== "number") return null;
	const text = String(value);
	return SAFE_SEGMENT.test(text) && text !== "." && text !== ".." ? text : null;
}

/**
 * The rows of a controller answer: the bare array, or the `data` array of the envelope.
 * @param {any} raw
 * @returns {any[]}
 */
function rowsOf(raw) {
	if (Array.isArray(raw)) return raw;
	return Array.isArray(raw?.data) ? raw.data : [];
}

/** The JSON type name of a parsed value: the shape walker's leaf readings. */
function typeOf(value) {
	if (value === null) return "null";
	if (Array.isArray(value)) return "array";
	return typeof value === "object" ? "object" : typeof value;
}

/** A field-name-shaped key: letters first, then letters, digits and underscores. A hyphen, dot, space, colon or leading digit is data. */
const FIELD_NAME_KEY = /^[A-Za-z][A-Za-z0-9_]*$/;
/** Keys that are ids: a 12- or 24-character hex string, or a uuid. */
const ID_KEY = /^(?:[0-9a-f]{12}|[0-9a-f]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
/** A version key: its name carries "version". */
const VERSION_KEY = /version/i;
/** A version value: two or three dotted parts — a four-part value is an IPv4 shape (which the recorder's own scrubber treats as an address) and a bare number is a build id, not a version. */
const VERSION_VALUE = /^\d+\.\d+(?:\.\d+)?$/;

/** True when a key is used as data (an id, a MAC, a name) rather than naming a field. */
function isDataKey(key) {
	return typeof key !== "string" || !FIELD_NAME_KEY.test(key) || ID_KEY.test(key);
}

/**
 * The shape of one parsed JSON value: field names and types, no values — except a version field's value, and only when it is digits
 * and dots. An object whose values are all containers (objects, arrays or null) is keyed by data, whatever the keys and whatever the
 * rows' shapes (lib-unifi#69 r2 R1): one `{key}` carrying every distinct child shape, deduplicated (lib-unifi#69 r3 S2-c) — an
 * envelope keeps its `data` shape beside its `meta` shape, and no child key is shown; more than one shape is marked `{shapes}` so
 * the form cannot be mistaken for one array shape, and a `check` path into it names the shape it means (`{key}.{shapes}[1]`,
 * lib-unifi#69 r3 nits). A null carries no shape, so an all-null map is
 * `{key}: "null"`. That over-hides pure containers like `{ports, system}` — the safe side. The keys of an object of primitive fields
 * are field names (a flat row such as sysinfo's), so they stay; a map keyed by names whose values are primitives or null, in any
 * mix, is the thing no shape rule can tell from field names (lib-unifi#69 r3 W1), so its path goes to the summary's `check` list
 * (lib-unifi#69 r2 S-a) for the owner to look at by hand.
 * @param {any} value
 * @param {string|undefined} key the key the value sits under (the version rule reads it)
 * @param {string} path the path so far, relative to the answer's fields (`users.{key}.aliases`)
 * @param {string[]|null} check where the possible name maps are collected (null when the caller does not want them)
 * @returns {unknown}
 */
function shapeValue(value, key, path = "", check = null) {
	if (value === null || typeof value !== "object") {
		if (typeof value === "string" && key !== undefined && VERSION_KEY.test(key) && VERSION_VALUE.test(value)) return value;
		return typeOf(value);
	}
	// An array's element at the root is the root itself — the fields value IS the array — so its path stays empty; deeper in, the
	// `[]` marker marks it (lib-unifi#69 r2: a check path never starts with a dot or a bracket).
	if (Array.isArray(value)) return value.length === 0 ? [] : [shapeValue(value[0], undefined, path ? `${path}[]` : "", check)];
	const keys = Object.keys(value);
	// Every value a container — objects, arrays and null, no primitive among them: the keys are data, whatever their key sets.
	if (keys.length > 0 && keys.every((k) => value[k] === null || typeof value[k] === "object")) {
		// At the root the collapsed child is named {key} outright; deeper in it hangs off the parent's path. Each non-null child is
		// visited once, its shape kept when it is the first of its kind (lib-unifi#69 r3 S2-c) — the comparison is on the shape's
		// text, so two rows of one answer whose keys sit in a different order count as two shapes: more shown, never less. When
		// more than one shape survives, they are marked {shapes} so the form cannot be mistaken for one array shape, and a check
		// path into it names the shape it means (lib-unifi#69 r3 nits).
		const childBase = path ? `${path}.{key}` : "{key}";
		const children = keys.map((k) => value[k]).filter((row) => row !== null);
		const distinct = [];
		for (const row of children) {
			// The dedupe key carries the row's own check result (lib-unifi#69 dev2-nits F1): a primitive-or-null name map can share
			// its shape text with a mixed row, and dropping it as a duplicate would drop its check pointer with it.
			const local = [];
			const text = JSON.stringify([shapeValue(row, undefined, "", local), local]);
			if (!distinct.some((entry) => entry.text === text)) distinct.push({ text, row });
		}
		if (children.length === 0) return { "{key}": "null" };
		if (distinct.length === 1) return { "{key}": shapeValue(distinct[0].row, undefined, childBase, check) };
		return {
			"{key}": {
				"{shapes}": distinct.map((entry, index) => shapeValue(entry.row, undefined, `${childBase}.{shapes}[${index}]`, check))
			}
		};
	}
	// Every value a primitive or null, in any mix — a possible name→value map, which no shape rule can tell from a flat row of
	// fields (lib-unifi#69 r3 W1).
	if (check !== null && keys.length > 0 && keys.every((k) => value[k] === null || typeof value[k] !== "object")) {
		const own = path || "(root)";
		if (!check.includes(own)) check.push(own);
	}
	const out = {};
	let dataSeen = false;
	for (const k of keys) {
		const childPath = path ? `${path}.${k}` : k;
		if (isDataKey(k)) {
			// More than one data key collapses into one `{key}` entry: their names are values, and only the first shape is kept.
			if (!dataSeen) {
				dataSeen = true;
				out["{key}"] = shapeValue(value[k], undefined, path ? `${path}.{key}` : "{key}", check);
			}
		} else out[k] = shapeValue(value[k], k, childPath, check);
	}
	return out;
}

/** The media types a console really sends; anything else in the header is text the console planted, and becomes `other` (lib-unifi#69 r2 S-c). */
const MEDIA_TYPES = new Set(["application/json", "text/html", "text/plain", "application/octet-stream", "application/problem+json"]);

/**
 * One answer's summary for the Protect-only mode (lib-unifi#69): the HTTP status, the media type's first type, whether the answer is
 * the UniFi OS start page, whether it equals the control answer's body, and — for JSON — the field names and types. No answer value
 * is written; versions are the one exception, and only when they are digits and dots.
 * @param {{ status: number, contentType: string|null, text: string, controlText?: string|null }} answer
 * @returns {{ http: number, media: string|null, matches: { start: boolean, control: boolean|null }, fields: unknown|null, check: string[] }}
 */
export function summarizeAnswer({ status, contentType, text, controlText = null }) {
	const media = (() => {
		if (contentType === null || contentType === undefined || contentType === "") return null;
		const raw = String(contentType).split(/[;,]/)[0].trim().toLowerCase();
		return MEDIA_TYPES.has(raw) ? raw : "other";
	})();
	let fields = null;
	const check = [];
	if (typeof text === "string" && text.trim() !== "") {
		try {
			fields = shapeValue(JSON.parse(text), undefined, "", check);
		} catch {
			fields = null;
		}
	}
	return {
		http: status,
		media,
		matches: {
			start: isStartPage(status, contentType, typeof text === "string" ? text : ""),
			control: controlText === null ? null : text === controlText
		},
		fields,
		check
	};
}

/** The account roles a recording names, mapped from the stat/sites row's `role`; anything else is `unknown`. The role's own name is never written. */
const ROLES = {
	admin: "admin",
	"super admin": "admin",
	"read only": "view-only",
	"view only": "view-only",
	"view-only": "view-only",
	readonly: "view-only",
	viewer: "view-only"
};

/**
 * What both recorder modes say about the run itself: the Network version, digits and dots only, read by the library's own precedence
 * (`versionReadings`: the official info, sysinfo, the stat/sites row, the status document), and the account's role from the
 * stat/sites row's `role` — the read that shows which account the recording is from.
 * @param {{ sysinfo?: unknown, official?: unknown, sites?: unknown, status?: unknown }} answers the raw answers the meta reads come
 *   from (sysinfo and sites in their envelope or bare-array shape; status the status document's `meta`)
 * @returns {{ network: { version: string }, role: "view-only"|"admin"|"unknown" }}
 */
function indexMeta({ sysinfo = null, official = null, sites = null, status = null } = {}) {
	const readings = versionReadings({ sysinfo: rowsOf(sysinfo)[0] ?? null, official, sites: rowsOf(sites)[0] ?? null, status });
	const networkVersion = Object.entries(readings).find(([from]) => from.startsWith("network@"))?.[1] ?? "unknown";
	const siteRow = rowsOf(sites)[0];
	const roleWord = String(siteRow?.role ?? "")
		.trim()
		.toLowerCase();
	return {
		// A version must be its shape (two or three dotted parts): a four-part value is an address shape and a bare number a build id (lib-unifi#69 N2, N3).
		network: { version: VERSION_VALUE.test(networkVersion) ? networkVersion : "unknown" },
		// Own-property lookup: a role of `__proto__` or `constructor` must not reach the map's prototype (lib-unifi#69 r2 N-a).
		role: Object.hasOwn(ROLES, roleWord) ? ROLES[roleWord] : "unknown"
	};
}

/**
 * The address a run talks to, built from what was entered (both modes, and the pin read): `<scheme>://<host>[:port]` and nothing else.
 * A path, a query, a fragment and a login in the value are dropped: never used, never printed. Without a scheme it is https, and the
 * host must then be an IP address, `localhost` or a name with a dot — a single bare word (a password pasted by mistake, say) is
 * refused before anything is looked up. The refusal is a fixed message: the value is never echoed.
 * @param {unknown} value what was entered
 * @returns {string} the origin
 * @throws {Error} when the value holds no usable host, or a scheme other than http or https
 */
export function consoleAddress(value) {
	const parse = (candidate) => {
		try {
			return new URL(candidate);
		} catch {
			return null;
		}
	};
	// A name with a dot: text on both sides of it.
	const dotted = (name) => /[^.]\.[^.]/.test(name);
	const text = String(value ?? "")
		.replace(/[\t\n\r]/g, "")
		.trim();
	const typed = /^[a-z][a-z0-9+.-]*:[\\/]{2}/i.test(text);
	const url = parse(typed ? text : `https://${text}`);
	// The host as it was typed, read under a scheme that leaves it alone: `12345` under https is an IPv4 address.
	const host = typed ? "" : (parse(`x://${text.replaceAll("\\", "/").replace(/^\/+/, "")}`)?.hostname ?? "");
	// Dotted both as typed and as read: an invisible character after the last dot is gone once it is read.
	const isHost = typed || host.startsWith("[") || /^localhost\.?$/i.test(host) || (dotted(host) && dotted(url?.hostname ?? ""));
	// A host called `http` or `https` is a scheme typed twice.
	if (!url || !isHost || !/^https?:$/.test(url.protocol) || /^https?$/.test(url.hostname) || url.port === "0")
		throw fixedError("BASE_URL is not a valid http(s) URL (expected https://host[:port])");
	return url.origin;
}

/**
 * Shows the address a run is about to connect to, on a terminal only: a redirected or piped run writes nothing, so the address never
 * lands in a file.
 * @param {string} address from `consoleAddress`
 * @param {{ isTTY?: boolean, write: (text: string) => unknown }} terminal
 */
function showAddress(address, terminal) {
	if (terminal.isTTY) terminal.write(`recorder: the console address is ${address}\n`);
}

/**
 * One request with a time limit: aborts the fetch and rejects with a TimeoutError (a fixed message, never the URL) when it takes too
 * long, so one read that never answers cannot stop the run. The body read shares the limit.
 * @param {typeof fetch} send
 * @param {number} timeoutMs
 */
function limiter(send, timeoutMs) {
	return async (url, init, work) => {
		const controller = new AbortController();
		let timer;
		const timeout = new Promise((_resolve, reject) => {
			timer = setTimeout(() => {
				controller.abort();
				reject(fixedError("request timed out", "TimeoutError"));
			}, timeoutMs);
		});
		try {
			return await Promise.race([(async () => work(await send(url, { ...init, signal: controller.signal })))(), timeout]);
		} finally {
			clearTimeout(timer);
		}
	};
}

/** The response's session cookies as one header value (`name=value; ...`), or "" when it set none. */
function sessionCookieOf(response) {
	return (
		typeof response.headers.getSetCookie === "function"
			? response.headers.getSetCookie()
			: [response.headers.get("set-cookie")].filter(Boolean)
	)
		.map((cookie) => cookie.split(";")[0].trim())
		.filter(Boolean)
		.join("; ");
}

/**
 * Runs the recorder: logs in, sends the fixed list of reads, scrubs and writes each answer.
 * @param {object} options
 * @param {typeof fetch} options.fetch the fetch to send with (a mock in the tests)
 * @param {string} options.baseUrl the console's address, in any form `consoleAddress` takes
 * @param {string} [options.site] the legacy site name (default `default`)
 * @param {{ username: string, password: string, apiKey?: string|null }} options.credentials
 * @param {string} options.outDir where the scrubbed answers are written
 * @param {number} [options.timeoutMs] how long one request (the login and every read) may take before it is given up on (default 30000)
 * @param {(line: string) => void} [options.log] progress lines (never carry a URL, an id or an answer)
 * @param {{ isTTY?: boolean, write: (text: string) => unknown }} [options.terminal] where the address is shown, if it is a terminal (default stderr)
 * @returns {Promise<{ method: string, lane: "login"|"legacy"|"official", pattern: string, url: string }[]>} every request sent, in order
 * @throws {Error} on bad arguments or a failed login (before any read)
 */
export async function record({
	fetch: send,
	baseUrl,
	site = "default",
	credentials,
	outDir,
	timeoutMs = 30000,
	log = console.log,
	terminal = process.stderr
}) {
	if (typeof send !== "function") throw fixedError("record() needs a fetch");
	if (!baseUrl || !credentials?.username || !credentials?.password)
		throw fixedError("record() needs baseUrl and credentials.username/password");
	const base = consoleAddress(baseUrl);
	const siteSegment = segment(site);
	if (!siteSegment) throw fixedError("record() needs a site that is a plain name");
	showAddress(base, terminal);
	const limited = limiter(send, timeoutMs);
	const scrubber = createScrubber();
	const requests = [];
	const index = [];
	const written = [];
	// The answers the index's meta reads from, captured as the run goes.
	let sysinfoRaw = null;
	let sitesRaw = null;
	let statusRaw = null;
	let infoRaw = null;

	// --- UniFi OS login (the recorder's only non-read) ---
	const loginUrl = `${base}/api/auth/login`;
	requests.push({ method: "POST", lane: "login", pattern: "api/auth/login", url: loginUrl });
	const loginRes = await limited(
		loginUrl,
		{
			method: "POST",
			headers: { "Content-Type": "application/json", "Accept": "application/json" },
			body: JSON.stringify({ username: credentials.username, password: credentials.password }),
			redirect: "manual"
		},
		(res) => res
	);
	if (!loginRes.ok) throw fixedError(`login failed: ${loginRes.status}`);
	const cookies = sessionCookieOf(loginRes);
	const csrfToken = loginRes.headers.get("x-csrf-token");
	// The two lanes authenticate differently and must not be mixed: the console answers an official read that carries the
	// session cookie and CSRF token next to the API key with a 401. A legacy read sends the session only, an official read the key only.
	const headersByLane = {
		legacy: {
			"Accept": "application/json",
			...(cookies ? { "Cookie": cookies } : {}),
			...(csrfToken ? { "X-Csrf-Token": csrfToken } : {})
		},
		official: { "Accept": "application/json", ...(credentials.apiKey ? { "X-API-KEY": credentials.apiKey } : {}) }
	};
	/** Where a lane's paths start, for the console lines (the origin is never printed). */
	const shownPrefix = { legacy: "/proxy/network/", official: "/proxy/network/integration/v1/" };

	/**
	 * One read: GET, parse JSON, scrub against `name`'s allow-list, write `<name>.json`. A read that fails is listed as
	 * failed in index.json and the run goes on. Returns the raw (unscrubbed, in-memory only) answer, or null.
	 */
	async function read(name, lane, pattern, path, shown = shownPrefix[lane]) {
		const url = `${base}${path}`;
		requests.push({ method: "GET", lane, pattern, url });
		const entry = { name, method: "GET", lane, pattern, status: "failed" };
		index.push(entry);
		let raw = null;
		try {
			const outcome = await limited(url, { method: "GET", headers: headersByLane[lane], redirect: "manual" }, async (res) => {
				if (!res.ok) return { reason: `http ${res.status}` };
				const text = await res.text();
				return text.trim() === "" ? { reason: "empty body" } : { raw: JSON.parse(text) };
			});
			if (outcome.reason) entry.reason = outcome.reason;
			else raw = outcome.raw;
		} catch (err) {
			// A key that does not match the pin ends the run: it is not one more failed read.
			if (findTlsPinError(err)) {
				entry.status = "stopped";
				entry.reason = "tls pin";
				throw err;
			}
			// Only the error's class, never its message: a message can carry the URL or a controller answer.
			entry.reason = err instanceof SyntaxError ? "not json" : `error ${errorNameOf(err)}`;
		}
		if (raw === null) {
			log(`read failed (${entry.reason ?? "no answer"}): <controller>${shown}${pattern}`);
			return null;
		}
		const stats = {};
		const scrubbed = scrub(raw, scrubber, name, stats);
		entry.droppedTopLevelKeys = stats.droppedTopLevelKeys ?? 0;
		mkdirSync(outDir, { recursive: true });
		// A top-level array stays an array, each element scrubbed (its provenance is index.json's); an object carries the marker.
		const body = Array.isArray(scrubbed) ? scrubbed : { _source: SOURCE_MARKER, ...scrubbed };
		writeFileSync(join(outDir, `${name}.json`), `${JSON.stringify(body, null, "\t")}\n`);
		written.push(`${name}.json`);
		entry.status = "recorded";
		log(`wrote ${name}.json`);
		return raw;
	}

	/**
	 * Writes index.json: the read list with status, no answers, no resolved paths — plus what the run is from (CLDMV/lib-unifi#69):
	 * the Network version, the account's role, and the files this run wrote, so a run as another account cannot mix silently with
	 * older files in the same directory.
	 */
	function writeIndex() {
		mkdirSync(outDir, { recursive: true });
		const meta = indexMeta({ sysinfo: sysinfoRaw, official: infoRaw, sites: sitesRaw, status: statusRaw?.meta ?? null });
		writeFileSync(
			join(outDir, "index.json"),
			`${JSON.stringify({ _source: SOURCE_MARKER, ...meta, files: [...written, "index.json"], reads: index }, null, "\t")}\n`
		);
	}

	try {
		// --- legacy reads (UniFi OS: /proxy/network/<path>) ---
		const legacy = (name, pattern, detail) => {
			const filled = pattern.replace("{site}", siteSegment);
			return read(name, "legacy", pattern, `/proxy/network/${detail === undefined ? filled : filled.replace(/\{(mac|id)\}/, detail)}`);
		};
		sysinfoRaw = await legacy("legacy-sysinfo", "api/s/{site}/stat/sysinfo");
		sitesRaw = await legacy("legacy-sites", "api/stat/sites");
		const devices = await legacy("legacy-devices", "api/s/{site}/stat/device");
		const deviceMac = segment(String(rowsOf(devices)[0]?.mac ?? "").toLowerCase());
		if (deviceMac) await legacy("legacy-device-detail", "api/s/{site}/stat/device/{mac}", deviceMac);
		await legacy("legacy-clients", "api/s/{site}/stat/sta");
		await legacy("legacy-user-records", "api/s/{site}/rest/user");
		await legacy("legacy-networkconf", "api/s/{site}/rest/networkconf");
		await legacy("legacy-portconf", "api/s/{site}/rest/portconf");
		await legacy("legacy-static-dns", "v2/api/site/{site}/static-dns");
		await legacy("legacy-static-dns-v1", "api/s/{site}/rest/static-dns");
		await legacy("legacy-radius-users", "v2/api/site/{site}/radius/users");
		const admins = await legacy("legacy-admins", "v2/api/site/{site}/user");
		const adminRow = rowsOf(admins)[0];
		const adminId = segment(adminRow?._id ?? adminRow?.id);
		if (adminId) await legacy("legacy-admin-detail", "v2/api/site/{site}/user/{id}", adminId);
		await legacy("legacy-admins-rest", "api/s/{site}/rest/admin");
		await legacy("legacy-admins-stat", "api/stat/admin");
		// The Protect bootstrap is served by the Protect application, under /proxy/protect/ (lib-unifi#57); same session, same GET.
		await read("legacy-bootstrap", "legacy", "api/bootstrap", "/proxy/protect/api/bootstrap", "/proxy/protect/");
		// The reads of the v2 and stat rows beyond the main reads (lib-unifi#49): the singular `device` and `clients/active` rows are ready
		// (they are the fallbacks behind stat/device and stat/sta), the plural `devices`, `clients/history` and `stat/alluser` are not. GET only,
		// no query string, each under its own name. A refusal
		// is one more failed read, like any other. The v2 client PATCH (the fixed-IP write) is never sent: it is captured from the UI.
		await legacy("legacy-v2-devices", "v2/api/site/{site}/devices");
		// The same table's other row is the singular `device` (the plural answered 404 on a real console); asked for under its own name.
		await legacy("legacy-v2-device", "v2/api/site/{site}/device");
		await legacy("legacy-v2-clients-active", "v2/api/site/{site}/clients/active");
		await legacy("legacy-v2-clients-history", "v2/api/site/{site}/clients/history");
		await legacy("legacy-clients-alluser", "api/s/{site}/stat/alluser");
		// The status document through the console's proxy for the version question (#54); the table has no row for the proxied status path yet, #54 adds it.
		// `stat/sites` is the `legacy-sites` read above: its allow-list now keeps the version fields.
		statusRaw = await legacy("legacy-status", "status");

		// --- official reads (X-API-KEY) ---
		if (!credentials.apiKey) {
			index.push({ name: "official", method: "GET", lane: "official", pattern: "*", status: "skipped", reason: "no API_KEY" });
			log("no API_KEY: the official reads are skipped");
			return requests;
		}
		const official = (name, pattern, siteId, id) => {
			const filled = pattern.replace("{siteId}", siteId ?? "").replace("{id}", id ?? "");
			return read(name, "official", pattern, `/proxy/network/integration/v1/${filled}`);
		};
		infoRaw = await official("official-info", "info");
		const sites = await official("official-sites", "sites");
		const siteRows = rowsOf(sites);
		const matched = siteRows.find((row) => row?.internalReference === site || row?.name === site);
		if (!matched && siteRows.length > 0) log("no official site matches --site; the first official site is used");
		const siteRow = matched ?? siteRows[0];
		const siteId = segment(siteRow?.id);
		await official("official-pending-devices", "pending-devices");
		await official("official-dpi-applications", "dpi/applications");
		await official("official-dpi-categories", "dpi/categories");
		await official("official-countries", "countries");
		if (!siteId) {
			log("no official site id resolved: the site-scoped official reads are skipped");
			return requests;
		}
		/** A site list read, then (when `detail` names a pattern) the detail read of its first row. */
		const listAndDetail = async (name, pattern, detail) => {
			const list = await official(name, pattern, siteId);
			const id = segment(rowsOf(list)[0]?.id);
			if (detail && id) {
				const [detailName, detailPattern] = detail;
				const detailRead = await official(detailName, detailPattern, siteId, id);
				return { id, detailRead };
			}
			return { id, detailRead: null };
		};
		await listAndDetail("official-networks", "sites/{siteId}/networks", ["official-network-detail", "sites/{siteId}/networks/{id}"]);
		await listAndDetail("official-clients", "sites/{siteId}/clients", ["official-client-detail", "sites/{siteId}/clients/{id}"]);
		const { id: deviceId } = await listAndDetail("official-devices", "sites/{siteId}/devices", [
			"official-device-detail",
			"sites/{siteId}/devices/{id}"
		]);
		if (deviceId) await official("official-device-statistics", "sites/{siteId}/devices/{id}/statistics/latest", siteId, deviceId);
		await official("official-device-tags", "sites/{siteId}/device-tags", siteId);
		await official("official-dns-policies", "sites/{siteId}/dns/policies", siteId);
		await official("official-firewall-policies", "sites/{siteId}/firewall/policies", siteId);
		const zones = await official("official-firewall-zones", "sites/{siteId}/firewall/zones", siteId);
		// The policy ordering is per zone pair: both ids are required query parameters. The pair is the first two zones, or the same zone
		// twice when there is only one. The ids ride in the request only: the pattern (index.json, console lines) carries placeholders.
		const zoneIds = rowsOf(zones)
			.map((row) => segment(row?.id))
			.filter(Boolean);
		const orderingPattern =
			"sites/{siteId}/firewall/policies/ordering?sourceFirewallZoneId={sourceZoneId}&destinationFirewallZoneId={destinationZoneId}";
		if (zoneIds.length > 0) {
			const [sourceZone, destinationZone = sourceZone] = zoneIds;
			await read(
				"official-firewall-policy-ordering",
				"official",
				orderingPattern,
				`/proxy/network/integration/v1/sites/${siteId}/firewall/policies/ordering?sourceFirewallZoneId=${encodeURIComponent(sourceZone)}&destinationFirewallZoneId=${encodeURIComponent(destinationZone)}`
			);
		} else {
			index.push({
				name: "official-firewall-policy-ordering",
				method: "GET",
				lane: "official",
				pattern: orderingPattern,
				status: "skipped",
				reason: "no usable zone id from the zones read"
			});
			log("no usable zone id from the zones read: the firewall policy ordering read is skipped");
		}
		await official("official-acl-rules", "sites/{siteId}/acl-rules", siteId);
		await official("official-acl-ordering", "sites/{siteId}/acl-rules/ordering", siteId);
		await official("official-traffic-matching-lists", "sites/{siteId}/traffic-matching-lists", siteId);
		await listAndDetail("official-wifi-broadcasts", "sites/{siteId}/wifi/broadcasts", [
			"official-wifi-broadcast-detail",
			"sites/{siteId}/wifi/broadcasts/{id}"
		]);
		await official("official-radius-profiles", "sites/{siteId}/radius/profiles", siteId);
		await official("official-hotspot-vouchers", "sites/{siteId}/hotspot/vouchers", siteId);
		await listAndDetail("official-switching-lags", "sites/{siteId}/switching/lags", [
			"official-lag-detail",
			"sites/{siteId}/switching/lags/{id}"
		]);
		await listAndDetail("official-switch-stacks", "sites/{siteId}/switching/switch-stacks", [
			"official-switch-stack-detail",
			"sites/{siteId}/switching/switch-stacks/{id}"
		]);
		await listAndDetail("official-mc-lag-domains", "sites/{siteId}/switching/mc-lag-domains", [
			"official-mc-lag-detail",
			"sites/{siteId}/switching/mc-lag-domains/{id}"
		]);
		await official("official-vpn-servers", "sites/{siteId}/vpn/servers", siteId);
		await official("official-vpn-tunnels", "sites/{siteId}/vpn/site-to-site-tunnels", siteId);
		await official("official-wans", "sites/{siteId}/wans", siteId);
		return requests;
	} finally {
		writeIndex();
	}
}

// --- The Protect-only mode (lib-unifi#69) ---
//
// A mode for a console whose Network application is not found: it asks a frozen list of reads first without a login, logs in once,
// then asks the same reads with the session, and writes no answer values — statuses, media types, start-page and equals-control
// facts, and JSON field names and types, with versions as the one exception. It ends normally when every Network read is refused.
// Like `record()`, it is the maintainer's tool and is never run by the suite; the tests drive it with a mock.

/** The Protect-only mode's login: the one POST a run sends, exactly once. Frozen (lib-unifi#69 S2). */
export const PROTECT_LOGIN = Object.freeze({ name: "login", method: "POST", path: "/api/auth/login", lane: "login" });

/**
 * The Protect-only mode's frozen read list: the reads a run asks, each with its own method and path. Every read is a GET; the paths
 * are fixed here and never taken from outside. The brief's list: the control path and the two application probes, the Network reads,
 * and the Protect bootstrap. The list, its entries and the login are frozen (lib-unifi#69 S2).
 */
export const PROTECT_READS = Object.freeze(
	[
		{ name: "control-path", method: "GET", path: CONTROL_PATH, lane: "probe" },
		{ name: "network-api", method: "GET", path: "/proxy/network/api", lane: "probe" },
		{ name: "protect-api", method: "GET", path: "/proxy/protect/api", lane: "probe" },
		{ name: "network-sysinfo", method: "GET", path: "/proxy/network/api/s/{site}/stat/sysinfo", lane: "legacy" },
		{ name: "network-sites", method: "GET", path: "/proxy/network/api/stat/sites", lane: "legacy" },
		{ name: "network-devices", method: "GET", path: "/proxy/network/api/s/{site}/stat/device", lane: "legacy" },
		{ name: "network-status", method: "GET", path: "/proxy/network/status", lane: "legacy" },
		{ name: "network-info", method: "GET", path: "/proxy/network/integration/v1/info", lane: "official" },
		{ name: "protect-bootstrap", method: "GET", path: "/proxy/protect/api/bootstrap", lane: "legacy" }
	].map(Object.freeze)
);

/** The most requests one run sends after its login (lib-unifi#69). */
const PROTECT_BUDGET = 12;

/** The credential variants a read is asked with. */
const PROTECT_VARIANTS = new Set(["no-login", "session", "key"]);

/**
 * The one place a Protect-only run's requests go out from. The name must be in the frozen list (or the login), the method must be the
 * entry's own, and the variant must be one the read's lane carries — anything else throws before anything is sent. The login is sent
 * once per run; no ask is retried. After the login a run sends at most `PROTECT_BUDGET` requests.
 * @param {object} options
 * @param {typeof fetch} options.fetch the fetch to send with (a mock in the tests)
 * @param {string} options.baseUrl the console's address, in any form `consoleAddress` takes
 * @param {string} [options.site] the legacy site name (default `default`)
 * @param {{ username: string, password: string, apiKey?: string|null }} [options.credentials]
 * @param {number} [options.timeoutMs]
 * @returns {(name: string, options?: { method?: string, variant?: "no-login"|"session"|"key" }) => Promise<{ response: Response, text: string }>} the response with its body text already read — under the request's shared time limit (lib-unifi#69 M1)
 * @throws {Error} on a name, method or variant outside the frozen rules, a second login, a without-login ask after the login or a second one for the same read, a session or key ask before the login, or over the request budget — always before anything is sent
 */
export function protectSender({ fetch: send, baseUrl, site = "default", credentials = {}, timeoutMs = 30000 }) {
	if (typeof send !== "function") throw fixedError("protectSender() needs a fetch");
	const base = consoleAddress(baseUrl);
	const siteSegment = segment(site);
	if (!siteSegment) throw fixedError("protectSender() needs a site that is a plain name");
	const limited = limiter(send, timeoutMs);
	const state = { cookie: "", csrfToken: "", tokenInBody: false };
	// The run's guards: the login once, and the request budget after it.
	const loginOnce = { sent: false };
	const afterLogin = { count: 0 };
	// The reads asked without a login so far: once per read, before the login (lib-unifi#69 r2 S-d).
	const noLoginAsked = new Set();
	const noLoginSent = [];
	const headersFor = (variant) => {
		if (variant === "no-login") return { "Accept": "application/json" };
		if (variant === "key") return { "Accept": "application/json", ...(credentials.apiKey ? { "X-API-KEY": credentials.apiKey } : {}) };
		return {
			"Accept": "application/json",
			...(state.cookie ? { "Cookie": state.cookie } : {}),
			...(state.csrfToken ? { "X-Csrf-Token": state.csrfToken } : {})
		};
	};
	async function ask(name, { method = "GET", variant = "session" } = {}) {
		const entry = name === PROTECT_LOGIN.name ? PROTECT_LOGIN : PROTECT_READS.find((read) => read.name === name);
		if (!entry) throw fixedError("only the frozen read list's reads can be asked");
		if (method !== entry.method) throw fixedError(`${entry.name} is a ${entry.method}; a run never sends ${method}`);
		if (!PROTECT_VARIANTS.has(variant)) throw fixedError("a variant outside the mode's own list cannot be sent");
		if (entry === PROTECT_LOGIN) {
			if (loginOnce.sent) throw fixedError("the login is sent once per run");
			loginOnce.sent = true;
		} else if (variant === "no-login") {
			// The without-login asks go before the login — the comparison with the session asks is the point — once per read
			// (lib-unifi#69 r2 S-d). After the login they are refused: the sender is the guard, not the run's plan.
			if (loginOnce.sent) throw fixedError("the without-login asks go before the login");
			if (noLoginAsked.has(entry.name)) throw fixedError(`${entry.name} is asked without a login once per run`);
			noLoginAsked.add(entry.name);
			// What was actually sent, for the index's asked list (lib-unifi#69 r3): a run that stops part-way does not claim the
			// reads it never asked.
			noLoginSent.push(entry.name);
		} else {
			if (variant === "key" && entry.lane !== "official") throw fixedError("only an official read carries the API key");
			if (!loginOnce.sent) throw fixedError("the session and key reads are asked after the login");
			if (afterLogin.count >= PROTECT_BUDGET) throw fixedError(`a run sends at most ${PROTECT_BUDGET} requests after the login`);
			afterLogin.count += 1;
		}
		const url = `${base}${entry.path.replace("{site}", siteSegment)}`;
		// The body read shares the request's time limit: headers arriving alone do not end it, so a console that stalls the body
		// cannot hang the run (lib-unifi#69 M1).
		const { response, text } = await limited(
			url,
			entry === PROTECT_LOGIN
				? {
						method: "POST",
						headers: { "Content-Type": "application/json", "Accept": "application/json" },
						body: JSON.stringify({ username: credentials.username, password: credentials.password }),
						redirect: "manual"
					}
				: { method, headers: headersFor(variant), redirect: "manual" },
			async (res) => ({ response: res, text: await res.text() })
		);
		if (entry === PROTECT_LOGIN) {
			// What the login gave (lib-unifi#39): a session cookie, a token in its body, or both. The token itself is never kept.
			state.cookie = sessionCookieOf(response);
			state.csrfToken = response.headers.get("x-csrf-token") ?? "";
			try {
				const parsed = JSON.parse(text);
				state.tokenInBody = typeof parsed?.access_token === "string" && parsed.access_token !== "";
			} catch {
				state.tokenInBody = false;
			}
		}
		return { response, text };
	}
	// The login's outcome, for the run's index: what the login gave, never the token itself. The without-login asks that actually
	// went out, as a copy, for the index's asked list (lib-unifi#69 r3).
	ask.state = state;
	ask.noLoginSent = () => [...noLoginSent];
	return ask;
}

/**
 * Runs the Protect-only mode (lib-unifi#69): asks every read once without a login — the comparison with the session asks is the
 * point — then logs in once, then asks every read with the session, the official reads also with the API key when there is one. The
 * request budget (12) counts the requests after the login only; the without-login asks go before the login, once per read, and are
 * never dropped for it. No answer values are written; the possible name→value maps are listed in `check` for the owner to look at
 * by hand. It ends normally when every Network read is refused (a start-page answer or one that equals the control answer counts as
 * refused too) — the note then says the Protect bootstrap's field names still need the owner's look.
 * @param {object} options
 * @param {typeof fetch} options.fetch the fetch to send with (a mock in the tests)
 * @param {string} options.baseUrl the console's address, in any form `consoleAddress` takes
 * @param {string} [options.site] the legacy site name (default `default`)
 * @param {{ username: string, password: string, apiKey?: string|null }} options.credentials
 * @param {string} options.outDir where index.json is written
 * @param {number} [options.timeoutMs] how long one request may take before it is given up on (default 30000)
 * @param {(line: string) => void} [options.log] progress lines (never carry a URL, an id or an answer)
 * @param {{ isTTY?: boolean, write: (text: string) => unknown }} [options.terminal] where the address is shown, if it is a terminal (default stderr)
 * @returns {Promise<{ method: string, lane: string, pattern: string, url: string }[]>} every request sent, in order
 * @throws {Error} on bad arguments or a failed login (before any read)
 */
export async function recordProtectOnly({
	fetch: send,
	baseUrl,
	site = "default",
	credentials,
	outDir,
	timeoutMs = 30000,
	log = console.log,
	terminal = process.stderr
}) {
	if (typeof send !== "function") throw fixedError("recordProtectOnly() needs a fetch");
	if (!baseUrl || !credentials?.username || !credentials?.password)
		throw fixedError("recordProtectOnly() needs baseUrl and credentials.username/password");
	const base = consoleAddress(baseUrl);
	const siteSegment = segment(site);
	if (!siteSegment) throw fixedError("recordProtectOnly() needs a site that is a plain name");
	const ask = protectSender({ fetch: send, baseUrl: base, site, credentials, timeoutMs });
	showAddress(base, terminal);
	const reads = [];
	const requests = [];
	// The plan: every read first without a login — the comparison with the session asks is the point — then the login, then every
	// read with the session; the official reads also with the API key when there is one. The budget counts the requests after the
	// login only (lib-unifi#69 S4): the without-login asks come before the login and are never dropped for it. A list whose
	// session-and-key asks did not fit the budget would be refused before anything is sent.
	const noLoginSteps = PROTECT_READS.map((read) => ({ read, variant: "no-login" }));
	const withLoginSteps = PROTECT_READS.flatMap((read) => {
		const steps = [{ read, variant: "session" }];
		if (read.lane === "official" && credentials.apiKey) steps.push({ read, variant: "key" });
		return steps;
	});
	if (withLoginSteps.length > PROTECT_BUDGET)
		throw fixedError(`the frozen read list does not fit the ${PROTECT_BUDGET}-request budget after the login; nothing was sent`);
	// The answers the index's meta reads from.
	const raws = { sysinfo: null, sites: null, status: null, info: null };
	// The possible name→value maps the owner should look at, as paths into `reads` (lib-unifi#69 r2 S-a).
	const checks = [];
	let controlText = null;
	let note = null;
	const parse = (text) => {
		try {
			return JSON.parse(text);
		} catch {
			return null;
		}
	};

	/** Writes index.json: the reads' summaries, the login outcome, the meta and the budget's answer — no answer values anywhere. */
	function writeIndex() {
		mkdirSync(outDir, { recursive: true });
		const meta = indexMeta({ sysinfo: raws.sysinfo, official: raws.info, sites: raws.sites, status: raws.status?.meta ?? null });
		const body = {
			_source: PROTECT_SOURCE_MARKER,
			mode: "protect-only",
			network: meta.network,
			role: meta.role,
			files: ["index.json"],
			login: { cookie: ask.state.cookie !== "", token: ask.state.tokenInBody },
			asked: { "no-login": ask.noLoginSent() },
			// The possible name→value maps, by their path in `reads`, for the owner to look at by hand (lib-unifi#69 r2 S-a).
			check: checks,
			...(note ? { note } : {}),
			reads
		};
		writeFileSync(join(outDir, "index.json"), `${JSON.stringify(body, null, "\t")}\n`);
	}

	/** One ask of a read, recorded: the request, the entry in `reads`, and the answer's summary or the failure's class. */
	async function askRead(read, variant) {
		const lane = read.lane;
		const url = `${base}${read.path.replace("{site}", siteSegment)}`;
		requests.push({ method: "GET", lane, pattern: read.path, url });
		const entry = { name: read.name, variant, method: "GET", lane, pattern: read.path, status: "failed" };
		const entryIndex = reads.length;
		reads.push(entry);
		try {
			const { response, text } = await ask(read.name, { variant });
			if (read.name === "control-path") controlText = text;
			const { check: checkPaths, ...summary } = summarizeAnswer({
				status: response.status,
				contentType: response.headers.get("content-type"),
				text,
				controlText
			});
			// The possible name maps go to the index's top-level `check` list only (lib-unifi#69 r3): the per-entry copy is not kept.
			for (const path of checkPaths) checks.push(`reads[${entryIndex}].fields.${path}`);
			Object.assign(entry, {
				status: "recorded",
				...summary
			});
			if (read.name === "network-sysinfo") raws.sysinfo = parse(text);
			else if (read.name === "network-sites") raws.sites = parse(text);
			else if (read.name === "network-status") raws.status = parse(text);
			else if (read.name === "network-info") raws.info = parse(text);
		} catch (err) {
			// A key that does not match the pin ends the run: it is not one more failed read.
			if (findTlsPinError(err)) {
				entry.status = "stopped";
				entry.reason = "tls pin";
				throw err;
			}
			// Only the error's class, never its message: a message can carry the URL or a controller answer.
			entry.reason = err instanceof SyntaxError ? "not json" : `error ${errorNameOf(err)}`;
		}
	}

	try {
		// --- every read without a login, one after the other (the comparison with the session asks is the point) ---
		for (const { read, variant } of noLoginSteps) await askRead(read, variant);
		// --- the login, once ---
		requests.push({ method: "POST", lane: "login", pattern: PROTECT_LOGIN.path, url: `${base}${PROTECT_LOGIN.path}` });
		const login = await ask("login", { method: "POST" });
		if (!login.response.ok) throw fixedError(`login failed: ${login.response.status}`);
		// --- the reads with the session (and the key on the official reads), one after the other ---
		// The comparison resets per pass: if the session control-path ask throws, the session reads must not compare against the
		// without-login control text (lib-unifi#69 r2 N-c).
		controlText = null;
		for (const { read, variant } of withLoginSteps) await askRead(read, variant);
		// Every Network read refused: the run ends normally, and the output says plainly that nothing in it needs checking for
		// values — and still asks the owner to look. A start-page answer, or one that equals the control answer's body, is not a
		// Network answer either (lib-unifi#69 S3).
		const networkReads = new Set(["network-api", "network-sysinfo", "network-sites", "network-devices", "network-status", "network-info"]);
		const refused = (entry) =>
			entry.status === "failed" ||
			(typeof entry.http === "number" && (entry.http < 200 || entry.http >= 300)) ||
			entry.matches?.start === true ||
			entry.matches?.control === true;
		if (reads.filter((entry) => networkReads.has(entry.name)).every(refused)) {
			// The values are absent, but the Protect bootstrap's field names still need the owner's look (lib-unifi#69 r2 S-b).
			note =
				"every Network read was refused; no answer values are in this output, but the Protect bootstrap's field names still need the owner's look";
			log(note);
		}
		return requests;
	} finally {
		writeIndex();
	}
}

/** Parses --flag value / --flag=value arguments over environment defaults. */
function arg(name, envName) {
	const argv = process.argv.slice(2);
	const flag = `--${name}`;
	const index = argv.indexOf(flag);
	if (index !== -1) return argv[index + 1];
	const withEquals = argv.find((a) => a.startsWith(`${flag}=`));
	if (withEquals) return withEquals.slice(flag.length + 1);
	return process.env[envName];
}

/** The options the CLI takes: those with a value, and the two without. */
const VALUE_OPTIONS = new Set(["--site", "--base-url", "--out-dir"]);
const FLAG_OPTIONS = new Set(["--insecure-skip-pin", "--protect"]);

/**
 * Checks the command line: only the known options, each value option followed by a value that is not itself an option, and the
 * flag without a value. Nothing else is taken from argv.
 * @param {string[]} argv the arguments after the script
 * @returns {string|null} the first offending option's name (never its value), or null
 */
export function badArgument(argv) {
	for (let i = 0; i < argv.length; i++) {
		const [name, ...rest] = argv[i].split("=");
		if (FLAG_OPTIONS.has(name)) {
			if (rest.length > 0) return name;
		} else if (VALUE_OPTIONS.has(name)) {
			if (rest.length === 0) {
				const value = argv[i + 1];
				if (value === undefined || value.startsWith("--")) return name;
				i++;
			}
		} else {
			// Echo only what is plainly an option name: anything else could be a value (a host name, say).
			return /^--[a-z][a-z-]{0,31}$/.test(name) ? name : "(unknown option)";
		}
	}
	return null;
}

/** The pins in `UNIFI_SPKI_PIN`: one, or a comma-separated list, in any spelling the library accepts. */
function pinsOf(env) {
	return String(env?.UNIFI_SPKI_PIN ?? "")
		.split(",")
		.map((pin) => pin.trim())
		.filter(Boolean);
}

/** A fetch that also carries the `close()` that ends its connections. */
function closable(send, close) {
	const wrapped = (input, init) => send(input, init);
	wrapped.close = close;
	return wrapped;
}

/**
 * The one place the CLI's fetch comes from.
 *
 * - `UNIFI_SPKI_PIN` set: the library's pinned fetch. It connects only to a key one of the pins names, and checks it before
 *   one byte of a request is written.
 * - `insecure`: a recorder-local `https.Agent` with `rejectUnauthorized: false` behind the same fetch adapter. Nothing
 *   process-wide changes: the global agent and the global fetch keep checking certificates.
 * - Neither: the global fetch (the CLI never gets here without a pin or the insecure flag).
 *
 * The result may carry a `close()` that ends its connections.
 * @param {Record<string, string|undefined>} [env] the environment the CLI was started with
 * @param {{ insecure?: boolean }} [options] `insecure` comes from the command line only, never from the environment
 * @returns {typeof fetch & { close?: () => void }}
 * @throws {ConfigError} CONFIG_TLS_PINS_INVALID, CONFIG_TLS_PIN_INVALID: a pin the library cannot parse
 */
export function createFetch(env = process.env, { insecure = false } = {}) {
	if (insecure) {
		const agent = new https.Agent({ rejectUnauthorized: false, minVersion: "TLSv1.2", maxCachedSessions: 0 });
		const { fetch: insecureFetch } = createHttpsFetch(agent);
		return closable(insecureFetch, () => agent.destroy());
	}
	const spkiPins = pinsOf(env);
	if (spkiPins.length === 0) return globalThis.fetch;
	const pinned = createPinnedFetch({ spkiPins });
	return closable(pinned.fetch, pinned.close);
}

/**
 * The no-pin run: reads the key the console presents (a handshake only, no HTTP request, no credential) and prints what the
 * maintainer needs to pin it.
 * @param {string} baseUrl from `consoleAddress`
 * @param {{ isTTY?: boolean, write: (text: string) => unknown }} [terminal] where the address is shown, if it is a terminal (default stderr)
 * @returns {Promise<number>} the exit code: 2 once the key is printed, 1 when it could not be read
 */
export async function printObservedPin(baseUrl, terminal = process.stderr) {
	// The key to pin is this host's: the maintainer sees which before it is read.
	showAddress(baseUrl, terminal);
	let found;
	try {
		found = await readSpkiPin({ baseUrl });
	} catch (err) {
		// The code only: a message names the host.
		console.error(`could not read the console's TLS key (${err?.code ?? "error"}); nothing was sent`);
		return 1;
	}
	console.log("No UNIFI_SPKI_PIN is set, so nothing was sent. The console presents this key:");
	console.log(`  pin:         ${found.pin}`);
	console.log(`  fingerprint: ${found.fingerprint256}`);
	console.log("To pin it, add this line to the recorder env file and run again:");
	console.log(`UNIFI_SPKI_PIN=${found.pin}`);
	console.log("First compare the fingerprint with the certificate the console itself shows, out of band, not over this connection.");
	console.log('How to compare it, and what to do if it differs: README.md, "Checking the fingerprint".');
	return 2;
}

/** The CLI entry: only runs when invoked directly (never on import). */
async function main() {
	// The credentials come from the environment ONLY, never argv, where they would show in `ps` (review N-B).
	// UNIFI_USERNAME, not USERNAME: the latter is the OS account's env var on some systems and would silently answer
	// for the controller login.
	const baseUrl = arg("base-url", "BASE_URL");
	const username = process.env.UNIFI_USERNAME ?? null;
	const password = process.env.PASSWORD ?? null;
	const apiKey = process.env.API_KEY ?? null;
	// The command line only: no environment variable can switch the check off.
	const bad = badArgument(process.argv.slice(2));
	if (bad) {
		console.error(`unknown or malformed argument: ${bad}`);
		process.exit(1);
	}
	const insecure = process.argv.slice(2).includes("--insecure-skip-pin");
	const protect = process.argv.slice(2).includes("--protect");
	const usage = () => {
		console.error(
			"usage: BASE_URL=<address> UNIFI_USERNAME=<u> PASSWORD=<p> [API_KEY=<k>] [UNIFI_SPKI_PIN=<pin>] node tests/recorder.mjs [--site <s>] [--protect]"
		);
		console.error(
			"BASE_URL: an IP address or a name with a dot, with a port if needed (https), or http(s)://host[:port]; anything after the host is dropped"
		);
		console.error("or put those lines in the recorder env file and run `npm run record`");
		process.exit(1);
	};
	if (!baseUrl) usage();
	if (protect) {
		// The Protect-only mode's pin is required: the key check cannot be skipped for it, not even for one run.
		if (insecure) {
			console.error("--protect needs the pin: --insecure-skip-pin is not available in this mode");
			process.exit(1);
		}
	}
	// The address is built once, here, for the pin read and the run alike.
	let address;
	try {
		address = consoleAddress(baseUrl);
	} catch (err) {
		console.error(describeError(err));
		process.exit(1);
	}
	if (insecure) {
		if (pinsOf(process.env).length > 0) {
			console.error("--insecure-skip-pin and UNIFI_SPKI_PIN are both set; remove one");
			process.exit(1);
		}
		console.error(
			"WARNING: --insecure-skip-pin: the console's TLS certificate is NOT checked. Anyone on the path can read the login and the answers. Pin the key with UNIFI_SPKI_PIN instead."
		);
	} else if (pinsOf(process.env).length === 0) {
		// Before the credentials are even looked at: the answer is the key to pin, and no request goes out.
		process.exit(await printObservedPin(address));
	}
	if (!username || !password) usage();
	let send;
	try {
		send = createFetch(process.env, { insecure });
	} catch (err) {
		console.error(`UNIFI_SPKI_PIN is not a valid pin list (${err?.code ?? "error"})`);
		process.exit(1);
	}
	let exitCode = 0;
	try {
		const options = {
			fetch: send,
			baseUrl: address,
			site: arg("site", "SITE") || "default",
			credentials: { username, password, apiKey },
			outDir: arg("out-dir", "OUT_DIR") || join(root, "tmp", "fixtures-recorded")
		};
		await (protect ? recordProtectOnly(options) : record(options));
	} catch (err) {
		const pinError = findTlsPinError(err);
		if (pinError?.code === "TLS_PIN_MISMATCH") {
			// One line, the key that was presented and never the host: the key is public, the host is not.
			console.error(`TLS pin mismatch: the console presented ${pinError.observedPin ?? "no certificate"}`);
			exitCode = 3;
		} else if (pinError) {
			console.error(`TLS check failed (${pinError.code}); the run stopped`);
			exitCode = 1;
		} else {
			console.error(describeError(err));
			exitCode = 1;
		}
	} finally {
		send.close?.();
	}
	process.exit(exitCode);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	await main();
}
