/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/applications.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T18:52:16-08:00 (1797130336)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The capability report's `applications` block (lib-unifi#58): what runs on the console at `baseUrl`, per application —
 * `network`, `protect`, `access`, each `{ state, reason, from }`, in the states and reasons of the shared UniFi OS rules (#59), with `from`
 * naming where a `found` came from ("official", "sysinfo", "sites", "status" — the version source; "bootstrap" — the Protect bootstrap
 * read; null — the uncredentialed comparison round). The probe (src/lib/probe.mjs) gathers the inputs: one uncredentialed round asking the
 * control, Network, Protect and Access (never Talk and Connect), the Protect bootstrap read when the comparison leaves Protect unknown, and
 * what every Network read sent with the login or the API key got. Pure over those inputs: nothing here sends a request.
 *
 * The `not-found` verdict for Network (the Protect-only device) holds only when all four of these hold; anything else keeps it `unknown`
 * and the calls behave as they did before this block existed:
 *
 * 1. Protect is `found`, by the comparison or by its bootstrap;
 * 2. the comparison says Network is `not-found`;
 * 3. at least two Network reads were sent with the login or the API key, and every one got the start page, a 404 or a 405;
 * 4. no Network version has been read on this connection.
 */

import { CapabilityError } from "./errors.mjs";
import { appState, hasJsonError, hasStartPageMark } from "./drivers/unifi-os/console.mjs";

/** The applications the block reports, in report order. */
const APPS = Object.freeze(["network", "protect", "access"]);

/** The read outcomes that count as a refusal of an installed Network application (a stopped or updating app can look the same — the probe re-probes). */
const REFUSED_OUTCOMES = Object.freeze(new Set(["start-page", "404", "405"]));

/**
 * The three applications as one uncredentialed round judged them: each through the shared rules, where another application `found` by
 * rule 2 in the same round is what lets a start-page answer become `not-found` (rule 3). `from` is null — the round does not read versions.
 * @param {{ control: object, network: object, protect: object, access: object }|null} round the round's four answers, or null when it was not asked
 * @returns {{ network: object, protect: object, access: object }}
 */
export function roundVerdicts(round) {
	const notAsked = { state: "unknown", reason: "not-asked", from: null };
	if (!round) return { network: { ...notAsked }, protect: { ...notAsked }, access: { ...notAsked } };
	const answers = { network: round.network, protect: round.protect, access: round.access };
	const control = round.control;
	/** @type {Record<string, boolean>} who the round itself found by rule 2 (the control check lives in `appState`, which only reads
	 * `anotherFound` when the control answered the start page, and handles a failed answer before it) */
	const foundByRule2 = {};
	for (const name of APPS) {
		const answer = answers[name];
		foundByRule2[name] = answer.status === 401 && hasJsonError(answer.text);
	}
	const verdicts = {};
	for (const name of APPS) {
		const anotherFound = APPS.some((other) => other !== name && foundByRule2[other]);
		const { state, reason } = appState(answers[name], control, anotherFound);
		verdicts[name] = { state, reason, from: null };
	}
	return verdicts;
}

/**
 * A `found` Network application read with the login: the version's source names where it came from (`official.applicationVersion`,
 * `sysinfo.version`, `sites.server_version`, `status.server_version` — the first dotted segment is the read).
 * @param {string} from the `controller.network.from` of the version that was read
 * @returns {{ state: "found", reason: null, from: string }}
 */
export function foundFromVersion(from) {
	return { state: "found", reason: null, from: String(from ?? "").split(".")[0] || null };
}

/**
 * Whether the Protect bootstrap read found a recorder in it: the bootstrap answers `{ ..., nvr: { ... } }` (unifi-cli's
 * tryProtectBootstrap pick), and anything else — a refusal, a failed read, a body without a recorder — changes nothing. The bootstrap's
 * own version never becomes the Network version.
 * @param {{ got: string, body: unknown }|null|undefined} bootstrap the Protect bootstrap read's outcome, when it was sent
 * @returns {{ state: "found", reason: null, from: "bootstrap" }|null}
 */
export function protectFromBootstrap(bootstrap) {
	return bootstrap?.got === "json" && bootstrap?.body?.nvr ? { state: "found", reason: null, from: "bootstrap" } : null;
}

/**
 * The Protect-only verdict, all four conditions of the module overview (first match wins in the report, so a verdict that does not hold
 * leaves the comparison's own answer standing).
 * @param {{
 *   roundNotFound: boolean,   // the comparison said Network is `not-found` (rule 3, with another application found in the same round)
 *   protectFound: boolean,    // Protect is found, by the comparison or by its bootstrap
 *   reads: string[],          // what every Network read sent with the login or the API key got
 *   readVersion: boolean,     // this probe read a Network version
 *   previousVersion: boolean, // a Network version was read on this connection before this probe
 * }} input
 * @returns {boolean}
 */
export function isNetworkAbsent({ roundNotFound, protectFound, reads, readVersion, previousVersion }) {
	return (
		protectFound &&
		roundNotFound &&
		Array.isArray(reads) &&
		reads.length >= 2 &&
		reads.every((got) => REFUSED_OUTCOMES.has(got)) &&
		!readVersion &&
		!previousVersion
	);
}

/**
 * What one Network read sent with the login or the API key got, from the error the read ended with. `TRANSPORT_BODY_TOO_LARGE` means the
 * route answered (the body was only too big to buffer): `json`. A `TRANSPORT_BODY_UNPARSEABLE` message carries the first 120 characters
 * of the body, so a start page whose mark lies beyond that reads as `other` — unknown, never a refusal. An `ApiError` carries the status;
 * a request that never answered is `failed`.
 * @param {unknown} err the thrown error
 * @returns {"json"|"start-page"|"404"|"405"|"login-wall"|"5xx"|"failed"|"other"}
 */
export function classifyReadError(err) {
	if (err?.code === "TRANSPORT_BODY_UNPARSEABLE") return hasStartPageMark(err.message) ? "start-page" : "other";
	if (err?.code === "TRANSPORT_BODY_TOO_LARGE") return "json";
	if (typeof err?.status === "number") {
		if (err.status === 200) return "json"; // a meta.rc or v2 errorCode failure: the route answered JSON
		if (err.status === 404) return "404";
		if (err.status === 405) return "405";
		if (err.status === 401 || err.status === 403) return "login-wall";
		if (err.status >= 500) return "5xx";
		return "other";
	}
	return "failed";
}

/** The operation heads the gate covers: every call on the Network application's own surface. */
const NETWORK_HEADS = Object.freeze(new Set(["networks", "clients", "devices", "dns", "topology"]));

/**
 * The refusal a Network call meets on a Protect-only device: one check, before any lane is chosen, with the existing
 * `CAPABILITY_UNAVAILABLE` code and a message naming the reason — no message says an application is "not installed", because a stopped or
 * updating Network application looks the same and the probe probes again for it.
 * @param {object|null} report the probed report
 * @param {string} op the route-table leaf name, e.g. "networks.list"
 * @returns {CapabilityError|null} null when the report does not say `not-found`, or the operation is not a Network one
 */
export function networkRefusal(report, op) {
	if (report?.applications?.network?.state !== "not-found") return null;
	const head = String(op ?? "").split(".")[0];
	if (!NETWORK_HEADS.has(head)) return null;
	const capability =
		String(op ?? "")
			.split(".")
			.slice(0, -1)
			.join(".") || op;
	const error = new CapabilityError("CAPABILITY_UNAVAILABLE", "Protect was found on this device, but no Network application was found", {
		capability,
		hint: "a stopped or updating Network application can look the same; the probe asks again on the next call after a minute, so call this again then (or capabilities({ refresh: true }) once it is running)"
	});
	// The walk's own refusals carry the operation too (see `mapError` in crud.mjs); this one never reaches the walk.
	error.operation = op;
	return error;
}
