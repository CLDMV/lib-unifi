/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/row.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T19:24:34-08:00 (1797132274)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The row builders every driver's `.routes.mjs` file shares: the row type, the `legacy()` constructor and the
 * evidence helpers the rows cite. This is the only non-`.routes.mjs` module in the table's import graph besides
 * `drivers/index.mjs` and `drivers/network/facts.mjs`, and it holds no driver logic — only what turns row fields into the frozen
 * row objects the table publishes. Rows are pure data: frozen, no functions. Builders and normalisers live in the drivers'
 * `<name>.mjs` files and are looked up by row id (DESIGN-63, steps 3-7).
 *
 * A range is a recorded fact about where a route is known to be served, never a guess made from a refusal. A refusal is kept as an
 * `evidence` entry on the row; a range changes only on a documented source or on a successful answer outside it.
 *
 * Confidence: rec = a recording, or an answer seen on a real console and cited on the row; doc = a release note or a community client documents it; cli = unifi-cli's own check; guess = unverified.
 *
 * @typedef {{ min: string|null, max: string|null }} Range inclusive min, exclusive max, dotted numeric; {min:null,max:null} = any version
 * @typedef {{ outcome: "answered"|"empty"|"refused"|"denied", status: number, surface: string, network: string, role?: string, ref: string }} Evidence
 * @typedef {object} Row
 * @property {string} id `<op>@<lane>:<slug>`
 * @property {string} op the route-table leaf name the row serves
 * @property {"legacy"|"official"} lane
 * @property {string} family rows that address the same collection share a family
 * @property {boolean} derived true = the row sends no request of its own (computed from another operation's rows) and has no path
 * @property {"read"|"read-command"|"create"|"update"|"delete"|"action"} kind
 * @property {"GET"|"POST"|"PUT"|"PATCH"|"DELETE"} method
 * @property {string|null} path template; null only while the row is not ready, or for a derived row
 * @property {"session"|"official-site"|"official-root"|"origin-root"} prefix
 * @property {"unifi-os"|"standalone"|"any"} surface
 * @property {Range|null} network null = unknown, never range-matched
 * @property {Range|null} os null = does not matter
 * @property {string[]} forms payload variant names in try order
 * @property {boolean} batch the builder may return more than one body
 * @property {"conclusive"|"inconclusive"} empty what an empty 2xx list means
 * @property {string} [listAt] present only on a row that says where its list is in the answer: `"$"` for the body itself (a bare array), else
 *   the key of an object body that holds it (`network_devices`). A body with no array there is no list read (the classifier counts it as
 *   empty and the walk moves on), while an empty array is an empty list
 * @property {boolean} [fallback] present (true) only on a row that is a fallback behind another row of the operation: the walk asks it only after the
 *   rows before it refused, and never remembers it as the row to start with, so the next call asks the main row first again
 * @property {boolean} ready false = held back, not sent yet
 * @property {string|null} blockedBy the issue that makes it ready
 * @property {"rec"|"doc"|"cli"|"guess"} confidence strongest source for the range
 * @property {string[]} sources citations
 * @property {boolean} verified true when a recording, or an answer seen on a real console and cited on the row, shows the row answering
 * @property {Evidence[]} evidence
 * @property {{ type: string, bucket: string, key: string }[]} compat where the row sat in the old endpoint table
 */

/** A route that answers on every version. */
export const ANY = { min: null, max: null };

/** The lib-unifi#1 recording, cited as evidence. */
export const REC = "lib-unifi#1 recording";
/** The console the answers of lib-unifi#59 were seen on: a UniFi OS 6.0 console, every request without a login. */
export const SEEN = "lib-unifi#59 (a UniFi OS 6.0 console, seen without a login)";

/** Citations of the public sources the ranges and shapes come from. */
export const UNIFIED = "unifi-cli lib/api/map/map.mjs";
export const PROBE_SCRIPT = "unifi-cli scripts/testCameras.mjs";
export const AOW = "Art-of-WiFi UniFi-API-client";

/** A recorded outcome on the #1 console (UniFi OS): the current recording is from Network 11.1.61 (a View Only account), the first ones were only checked as "10 or later", exact version unknown. */
export const RECORDED_NETWORK = "11.1.61";
export const OLDER_NETWORK = "unknown (10 or later)";

export const ev = (outcome, status, role, network) => {
	if (network === undefined) throw new Error("an evidence entry needs the Network version it was seen on");
	return {
		outcome,
		status,
		surface: "unifi-os",
		network,
		...(role ? { role } : {}),
		ref: REC
	};
};
/** An outcome seen without a login on the UniFi OS 6.0 console of lib-unifi#59; the answers do not show a Network version. */
export const seen = (outcome, status) => ({ outcome, status, surface: "unifi-os", network: "unknown", ref: SEEN });
export const answered = (role, network) => ev("answered", 200, role, network);
export const empty = (role, network) => ev("empty", 200, role, network);
export const refused = (status, role, network) => ev("refused", status, role, network);
export const denied = (status, role, network) => ev("denied", status, role, network);

export const KIND_BY_METHOD = { GET: "read", POST: "create", PUT: "update", PATCH: "update", DELETE: "delete" };

export const compatOf = (type, bucket, key) => ({ type, bucket, key });
export const LEGACY = (bucket, key) => compatOf("network", bucket, key);

/**
 * Builds one legacy row from the fields that differ; the rest take the legacy defaults.
 * @param {Partial<Row> & { id: string, op: string, family: string, method: Row["method"], path: string|null, sources: string[], confidence: Row["confidence"] }} f
 * @returns {Row}
 */
export function legacy(f) {
	return {
		lane: "legacy",
		kind: KIND_BY_METHOD[f.method],
		prefix: "session",
		surface: "any",
		network: ANY,
		os: null,
		forms: [],
		batch: false,
		empty: "conclusive",
		ready: true,
		blockedBy: null,
		derived: false,
		evidence: [],
		compat: [],
		...f
	};
}

/** The slug of an official path: slashes become dashes and slots lose their braces ("networks/{id}" -> "networks-id"). */
export const slugOf = (relative) => relative.replaceAll("{", "").replaceAll("}", "").replaceAll("/", "-");

/**
 * Bundles one driver's route data under its name: `<app>/<api>/<name>` when the driver has an API, `<app>/<name>` when it has none.
 * The driver's meta states the surface and version range its rows take by default; a route overrides either on its own row
 * (a route the folder cannot express as a driver-level default). `api: "integration"` rows are official, every other API's rows
 * are legacy.
 * @param {{ name: string, app: string, api: string|null, surface: "unifi-os"|"standalone"|"any"|null, versions: Range|null }} meta
 * @param {Row[]} rows
 * @returns {{ name: string, app: string, api: string|null, surface: "unifi-os"|"standalone"|"any"|null, versions: Range|null, rows: Row[] }}
 */
export function routes(meta, rows) {
	if (typeof meta?.name !== "string" || typeof meta?.app !== "string") {
		throw new Error("a driver needs a name and an app");
	}
	const lane = meta.api === "integration" ? "official" : "legacy";
	for (const row of rows) {
		if (row.lane !== lane) throw new Error(`driver ${meta.name}: row ${row.id} is ${row.lane}, the driver's api says ${lane}`);
	}
	return deepFreeze({
		...meta,
		name: meta.api ? `${meta.app}/${meta.api}/${meta.name}` : `${meta.app}/${meta.name}`,
		rows
	});
}

/** Freezes a value and everything reachable from it. */
export function deepFreeze(value) {
	if (value && typeof value === "object" && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const v of Object.values(value)) deepFreeze(v);
	}
	return value;
}
