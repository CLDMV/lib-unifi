/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui/words.mjs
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
 * @fileoverview The capture tool's output words (DESIGN-70, "Output", lines 122-129): known words only — from the committed endpoint
 * table plus the reviewed additions below — anything else is `{field}`, `{segment}`, `{query}` or `{number}` with its type. Query
 * numbers only for `within`, `hours`, `limit` and `offset`, and the same mask covers the screen and JSON inside strings. The new-name
 * offers: path segments and query names (the exact list needs them, line 126), with the note on a word that is also a value (line
 * 127). Pure functions; nothing here reaches a console.
 */

import { EXACT_READS } from "./reads-data.mjs";
import { SCRUB_KEYS } from "../helpers/scrub.mjs";

/**
 * The committed known words. The endpoint table's own segments and query names come from `reads-data.mjs`; the field names and line
 * labels are the reviewed additions: the base answer keys, the role fields, the made-up rows' fields, and the run's own output
 * labels; and the scrub helper's own allow-list keys join them through its approved `SCRUB_KEYS` export (SIGNOFF-70).
 */
const KNOWN_FIELD_LIST = [
	// The base answer keys and the run's own labels.
	"_source",
	"data",
	"meta",
	"rc",
	"msg",
	"totalCount",
	"count",
	"offset",
	"limit",
	"body",
	"path",
	"query",
	"status",
	"step",
	"method",
	"madeUp",
	"list",
	"fields",
	"passed",
	"blocked",
	"proxy",
	"format",
	"login",
	"mode",
	"error",
	"note",
	// The fields the design's own sections name: role, made-up rows, device and client rows.
	"_id",
	"id",
	"mac",
	"name",
	"hostname",
	"ip",
	"oui",
	"type",
	"state",
	"role",
	"site_role",
	"is_admin",
	"readonly",
	"is_super",
	"isSuper",
	"isOwner",
	"version",
	"uuid",
	"uptime",
	"last_seen",
	"first_seen",
	"use_fixedip",
	"fixed_ip",
	"network_id",
	"blocked",
	"vlan",
	"record_type",
	"key",
	"value",
	"enabled",
	"username",
	"desc",
	"within",
	"hours"
];

const KNOWN_FIELDS = new Set([...KNOWN_FIELD_LIST, ...SCRUB_KEYS]);

/** The endpoint table's segments: the words a path on the exact list is made of. */
const KNOWN_SEGMENTS = new Set(
	EXACT_READS.flatMap((read) => read.path.split("/")).filter((segment) => segment !== "" && !/^\{\w+\}$/.test(segment))
);

/** The endpoint table's query names. */
const KNOWN_QUERIES = new Set(EXACT_READS.flatMap((read) => read.queries ?? []));

const WORD = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** JSON keys inside a string: `"name":` becomes `{field}:` when the name is not known. */
const maskJsonKeys = (text) =>
	String(text ?? "").replace(/"([A-Za-z_][A-Za-z0-9_]*)"\s*:/g, (match, key) => (KNOWN_FIELDS.has(key) ? match : "{field}:"));

/**
 * One output line. The word before the first colon is a field name or a label: known words pass, anything else is `{field}`. The
 * rest is masked the same way inside JSON strings, so a body's keys never reach the screen or the file.
 * @param {string} line
 * @returns {string}
 */
export function maskLine(line) {
	const text = String(line ?? "");
	const colon = text.indexOf(":");
	if (colon > 0) {
		const label = text.slice(0, colon);
		if (WORD.test(label)) return `${KNOWN_FIELDS.has(label) ? label : "{field}"}${maskJsonKeys(text.slice(colon))}`;
	}
	return maskJsonKeys(text);
}

/**
 * One name on its own, whatever characters it has: a known word passes, anything else — a MAC, a host name with dots, an address,
 * a name with spaces — is `{field}` (lib-unifi#70 r1 M3). The composition sites mask the name first, so a name that carries a
 * colon or a space cannot leak through a whole-line mask.
 * @param {string} name
 * @returns {string}
 */
export function maskName(name) {
	const text = String(name ?? "");
	return WORD.test(text) && KNOWN_FIELDS.has(text) ? text : "{field}";
}

/**
 * A request's path and query, as the output shows them. Known segments pass (the endpoint table's words, and the already-masked
 * `{site}`/`{mac}`/`{id}` placeholders); anything else is `{segment}`. A query name on the list passes; anything else is `{query}`.
 * A numeric value is `{number}`, any other value `{value}`.
 * @param {string} text
 * @returns {string}
 */
export function maskPath(text) {
	const [rawPath, rawQuery = ""] = String(text ?? "").split("?");
	const path = rawPath
		.split("/")
		.map((segment) => (segment === "" || /^\{(site|mac|id)\}$/.test(segment) || KNOWN_SEGMENTS.has(segment) ? segment : "{segment}"))
		.join("/");
	if (rawQuery === "") return path;
	const pairs = rawQuery.split("&").map((pair) => {
		const eq = pair.indexOf("=");
		const name = eq === -1 ? pair : pair.slice(0, eq);
		const value = eq === -1 ? "" : pair.slice(eq + 1);
		const shownName = KNOWN_QUERIES.has(name) ? name : "{query}";
		if (eq === -1) return shownName;
		const shownValue = /^\d+$/.test(value) ? "{number}" : value === "" ? "" : "{value}";
		return `${shownName}=${shownValue}`;
	});
	return `${path}?${pairs.join("&")}`;
}

/** True when a word looks like an id, a MAC, an address or a host name — never offered as a new name (DESIGN-70 line 127). */
export function neverOffered(value, site = "") {
	const text = String(value ?? "");
	if (site !== "" && text === site) return true;
	if (/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(text) || /^(?:[0-9a-f]{2}-){5}[0-9a-f]{2}$/i.test(text)) return true;
	if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(text)) return true;
	if (/^[0-9a-f]+:[0-9a-f:]+$/i.test(text) && text.includes("::")) return true;
	if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)) return true;
	if (/^[0-9a-f]{12,}$/i.test(text)) return true;
	return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(text);
}

/**
 * The run's new-name offers: path segments and query names the output had to mask, because the exact list needs them (DESIGN-70
 * line 126). A word that is also a value in an answer of this run is offered with the note saying so (line 127) — it is never
 * written without the owner's choice. Field names are never offered here: their offer sources are restricted to specific bodies
 * (line 125), which the run assembles itself.
 * @param {{ segments?: [string, boolean][], queries?: [string, boolean][], site?: string }} input
 * @returns {{ kind: "segment"|"query", value: string, note?: string }[]}
 */
export function newNames({ segments = [], queries = [], site = "" } = {}) {
	const offers = [];
	for (const [value, alsoValue] of segments) {
		if (neverOffered(value, site)) continue;
		offers.push({ kind: "segment", value, ...(alsoValue ? { note: "also appears as a value" } : {}) });
	}
	for (const [value, alsoValue] of queries) {
		if (neverOffered(value, site)) continue;
		offers.push({ kind: "query", value, ...(alsoValue ? { note: "also appears as a value" } : {}) });
	}
	return offers;
}
