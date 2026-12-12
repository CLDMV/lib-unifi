/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/recorder.mjs
 *	@Date: 2026-11-28T04:47:33-08:00 (1795870053)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T19:36:25-08:00 (1797046585)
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
import { createHttpsFetch } from "../src/lib/tls/https-fetch.mjs";
import { createPinnedFetch } from "../src/lib/tls/pinned-fetch.mjs";
import { readSpkiPin } from "../src/lib/tls/read-pin.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The provenance marker every written file carries. */
const SOURCE_MARKER = "recorded from a live controller by the maintainer and scrubbed (tests/recorder.mjs); never committed";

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

/**
 * The line printed for a failed run: the error's name and code and a fixed reason, never its message (a connection error's message
 * can carry the console's address). The recorder's own fixed messages are printed as they are.
 * @param {unknown} err
 * @returns {string}
 */
export function describeError(err) {
	if (err?.safe === true && typeof err.message === "string") return err.message;
	const name = typeof err?.name === "string" && /^[A-Za-z]{1,40}$/.test(err.name) ? err.name : "Error";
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

/**
 * Runs the recorder: logs in, sends the fixed list of reads, scrubs and writes each answer.
 * @param {object} options
 * @param {typeof fetch} options.fetch the fetch to send with (a mock in the tests)
 * @param {string} options.baseUrl the console's origin, e.g. https://192.0.2.1
 * @param {string} [options.site] the legacy site name (default `default`)
 * @param {{ username: string, password: string, apiKey?: string|null }} options.credentials
 * @param {string} options.outDir where the scrubbed answers are written
 * @param {number} [options.timeoutMs] how long one request (the login and every read) may take before it is given up on (default 30000)
 * @param {(line: string) => void} [options.log] progress lines (never carry a URL, an id or an answer)
 * @returns {Promise<{ method: string, lane: "login"|"legacy"|"official", pattern: string, url: string }[]>} every request sent, in order
 * @throws {Error} on bad arguments or a failed login (before any read)
 */
export async function record({ fetch: send, baseUrl, site = "default", credentials, outDir, timeoutMs = 30000, log = console.log }) {
	if (typeof send !== "function") throw fixedError("record() needs a fetch");
	if (!baseUrl || !credentials?.username || !credentials?.password)
		throw fixedError("record() needs baseUrl and credentials.username/password");
	// A fixed message: undici's own "Failed to parse URL from ..." would echo the maintainer's value.
	const parsedBase = (() => {
		try {
			return new URL(String(baseUrl));
		} catch {
			return null;
		}
	})();
	if (!parsedBase || !/^https?:$/.test(parsedBase.protocol))
		throw fixedError("BASE_URL is not a valid http(s) URL (expected https://host[:port])");
	const siteSegment = segment(site);
	if (!siteSegment) throw fixedError("record() needs a site that is a plain name");
	const base = String(baseUrl).replace(/\/+$/, "");
	/**
	 * One request with a time limit: aborts the fetch and rejects with a TimeoutError (a fixed message, never the URL) when it takes too
	 * long, so one read that never answers cannot stop the run. The body read shares the limit.
	 */
	const limited = async (url, init, work) => {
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
	const scrubber = createScrubber();
	const requests = [];
	const index = [];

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
	const cookies = (
		typeof loginRes.headers.getSetCookie === "function"
			? loginRes.headers.getSetCookie()
			: [loginRes.headers.get("set-cookie")].filter(Boolean)
	)
		.map((cookie) => cookie.split(";")[0].trim())
		.join("; ");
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
			entry.reason = err instanceof SyntaxError ? "not json" : `error ${err?.name ?? "Error"}`;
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
		entry.status = "recorded";
		log(`wrote ${name}.json`);
		return raw;
	}

	/** Writes index.json: the read list with status, no answers, no resolved paths. */
	function writeIndex() {
		mkdirSync(outDir, { recursive: true });
		writeFileSync(join(outDir, "index.json"), `${JSON.stringify({ _source: SOURCE_MARKER, reads: index }, null, "\t")}\n`);
	}

	try {
		// --- legacy reads (UniFi OS: /proxy/network/<path>) ---
		const legacy = (name, pattern, detail) => {
			const filled = pattern.replace("{site}", siteSegment);
			return read(name, "legacy", pattern, `/proxy/network/${detail === undefined ? filled : filled.replace(/\{(mac|id)\}/, detail)}`);
		};
		await legacy("legacy-sysinfo", "api/s/{site}/stat/sysinfo");
		await legacy("legacy-sites", "api/stat/sites");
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
		await legacy("legacy-status", "status");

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
		await official("official-info", "info");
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

/** The options the CLI takes: those with a value, and the one without. */
const VALUE_OPTIONS = new Set(["--site", "--base-url", "--out-dir"]);
const FLAG_OPTIONS = new Set(["--insecure-skip-pin"]);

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
 * @param {string} baseUrl
 * @returns {Promise<number>} the exit code: 2 once the key is printed, 1 when it could not be read
 */
async function printObservedPin(baseUrl) {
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
	const usage = () => {
		console.error(
			"usage: BASE_URL=<url> UNIFI_USERNAME=<u> PASSWORD=<p> [API_KEY=<k>] [UNIFI_SPKI_PIN=<pin>] node tests/recorder.mjs [--site <s>]"
		);
		console.error("or put those lines in the recorder env file and run `npm run record`");
		process.exit(1);
	};
	if (!baseUrl) usage();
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
		process.exit(await printObservedPin(baseUrl));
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
		await record({
			fetch: send,
			baseUrl,
			site: arg("site", "SITE") || "default",
			credentials: { username, password, apiKey },
			outDir: arg("out-dir", "OUT_DIR") || join(root, "tmp", "fixtures-recorded")
		});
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
