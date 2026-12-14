/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui/mask.mjs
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
 * @fileoverview What the capture tool's page gets (DESIGN-70, "What the page gets", R4 and R5): secrets replaced with the type kept,
 * made-up rows that replace all real rows on the named list paths, client-shaped rows in unknown answers handed over empty, and the
 * made-up client whose fixed address sits inside its real network's subnet while the network's own id is kept. The session's values
 * are not held here: the gate hands over a check (`isSessionValue`) and the mask asks it (lib-unifi#70 r1 should-fix 7). Pure
 * functions over in-memory answers; nothing here reaches a console or a browser.
 */

import { REPLACED_LISTS, DEVICE_READS, MADE_UP_MACS, MADE_UP_NAME_PREFIX } from "./reads-data.mjs";

/** Keys whose string values are secrets in any spelling (the scrubber's rule, plus every `x_` key and every `private_key`). */
const SECRET_KEYS = /(token|cookie|csrf|secret|password|passwd|passphrase|psk|shadow|voucher|api.?key|authorization|session|credential)/i;
const SECRET_WORD_KEYS = /(?:^|[^a-z])(?:code|pin|serial)(?:[^a-z]|$)/i;

const splitCamelCase = (key) => String(key).replace(/([a-z0-9])([A-Z])/g, "$1 $2");

const isSecretKey = (key) =>
	String(key).startsWith("x_") ||
	String(key).includes("private_key") ||
	SECRET_KEYS.test(key) ||
	SECRET_WORD_KEYS.test(splitCamelCase(key));

/** The stand-ins a masked value keeps its type with. */
export const SECRET_STAND_IN = "replaced-secret";
const SECRET_STAND_IN_NUMBER = 0;

/** The made-up rows' known words: booleans and these words pass a made-up row unchanged. */
const KEPT_WORDS =
	/^(?:online|offline|wired|wireless|forward|a|aaaa|cname|txt|srv|mx|ns|udm|uap|usw|ugw|ucg|active|inactive|enabled|disabled)$/i;

function maskValue(value, key, isSessionValue, scrubSession, seen = new Set()) {
	if (typeof value === "string") {
		// A session value sitting inside a longer string is replaced in place (lib-unifi#70 r2 L6); a whole value that is one, or a
		// value under a secret key, is replaced with the stand-in.
		const scrubbed = scrubSession(value);
		if (scrubbed !== value) return scrubbed;
		if (isSessionValue(value)) return SECRET_STAND_IN;
		if (isSecretKey(key)) return SECRET_STAND_IN;
		return value;
	}
	if (typeof value === "number") {
		if (key === "pin" || key === "password") return SECRET_STAND_IN_NUMBER;
		return value;
	}
	if (value === null || typeof value !== "object") return value;
	if (seen.has(value)) return "[circular]";
	seen.add(value);
	const out = Array.isArray(value) ? [] : {};
	for (const [k, v] of Object.entries(value)) out[k] = maskValue(v, k, isSessionValue, scrubSession, seen);
	seen.delete(value);
	return out;
}

/** The named list paths, as the data file carries them. */
export const replacedListPaths = () => [...REPLACED_LISTS];

/**
 * One segment of a template against one segment of the path, the way discovery accepts paths (lib-unifi#70 r2 M1): the letter
 * case is folded, and the `/s/` marker matches `/site/` either way — discovery lets a path use either word, so a template must
 * not miss the path because of which one it carries. The `{id}` and `{mac}` placeholders match anything left.
 */
const segmentMatches = (templateSegment, pathSegment) => {
	const a = templateSegment.toLowerCase();
	const b = pathSegment.toLowerCase();
	if (a === "{id}" || a === "{mac}") return true;
	if ((a === "s" || a === "site") && (b === "s" || b === "site")) return true;
	return a === b;
};

/** True when the path is one of the named list paths, with the chosen site filled in. */
export function isReplacedListPath(path, site) {
	return REPLACED_LISTS.some((template) => {
		const pattern = template.split("/").map((segment) => (segment === "{site}" ? site : segment));
		if (pattern.length !== path.split("/").length) return false;
		return pattern.every((segment, i) => segmentMatches(segment, path.split("/")[i]));
	});
}

/** True when the read is one of the device reads: a client-shaped row there keeps its shape. */
export function isDeviceReadPath(path, site) {
	return DEVICE_READS.some((template) => {
		const pattern = template.split("/").map((segment) => (segment === "{site}" ? site : segment));
		if (pattern.length !== path.split("/").length) return false;
		return pattern.every((segment, i) => segmentMatches(segment, path.split("/")[i]));
	});
}

/** A list whose rows carry a `mac` plus one of the client marks (DESIGN-70 R4's second rule). */
const isClientShapedRow = (row) =>
	row !== null &&
	typeof row === "object" &&
	!Array.isArray(row) &&
	typeof row.mac === "string" &&
	["hostname", "oui", "user_id", "is_wired", "use_fixedip"].some((mark) => mark in row);

/** A made-up name: the prefix and eight hex digits, different every call. */
const madeUpName = () =>
	`${MADE_UP_NAME_PREFIX}${[...crypto.getRandomValues(new Uint8Array(4))].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;

/** An address inside the network's real subnet: the first three octets, a host octet well inside the range. */
function insideSubnet(ipSubnet, index) {
	const [network] = String(ipSubnet ?? "").split("/");
	const octets = network.split(".");
	if (octets.length !== 4) return "192.0.2.50";
	return `${octets[0]}.${octets[1]}.${octets[2]}.${50 + (index % 100)}`;
}

/** Builds one made-up row from a real row (or from nothing): names, hosts, MACs, ids, addresses, free text and counters replaced; booleans and known words kept; times are now. */
function madeUpFrom(realRow, { index = 0, mac, networks = [] } = {}) {
	const network = networks.find((entry) => entry && entry._id && realRow?.network_id === entry._id) ?? networks[0];
	const row = {};
	for (const [key, value] of Object.entries(realRow ?? {})) {
		if (typeof value === "boolean") {
			row[key] = value;
		} else if (typeof value === "string" && KEPT_WORDS.test(value)) {
			row[key] = value;
		} else if (/^(?:last_seen|first_seen|seen_time|connected_at|created_at)$/.test(key)) {
			row[key] = new Date().toISOString();
		} else if (key === "network_id" && network) {
			row[key] = network._id;
		} else if (key === "fixed_ip" || key === "use_fixedip") {
			// Set below, from the made-up client's own rules.
		} else if (typeof value === "number") {
			row[key] = 0;
		} else if (typeof value === "string") {
			row[key] = madeUpName();
		} else if (value !== null && typeof value === "object") {
			row[key] = maskValue(value, key, () => false);
		} else {
			row[key] = value;
		}
	}
	row.mac = mac ?? madeUpName();
	row.name = row.name?.startsWith?.(MADE_UP_NAME_PREFIX) ? row.name : madeUpName();
	if (row._id !== undefined) row._id = madeUpName();
	if (row.id !== undefined) row.id = madeUpName();
	if (row.vlan !== undefined) row.vlan = 0;
	row.use_fixedip = mac === MADE_UP_MACS[1];
	if (row.use_fixedip) row.fixed_ip = insideSubnet(network?.ip_subnet, index);
	return row;
}

/**
 * The made-up rows for one list: two clients (the second with a fixed IP inside its network's real subnet), or one RADIUS user, or
 * one Forward Domain — all named with the made-up prefix. The shape comes from a real row in memory, or from nothing when the list
 * was empty.
 * @param {{ kind: "clients"|"radius"|"dns", real?: unknown[], networks?: { _id: string, ip_subnet: string }[] }} input
 * @returns {{ rows: unknown[] }}
 */
export function buildMadeUpRows({ kind, real = [], networks = [] }) {
	const shape = Array.isArray(real) ? real.find((row) => row !== null && typeof row === "object") : null;
	if (kind === "clients") {
		return {
			rows: [madeUpFrom(shape, { mac: MADE_UP_MACS[0], networks }), madeUpFrom(shape, { mac: MADE_UP_MACS[1], index: 1, networks })]
		};
	}
	return { rows: [madeUpFrom(shape ?? {}, { networks })] };
}

/**
 * One answer, as the page gets it. The body is masked in place's stead: secrets replaced with the type kept, any text equal to the
 * session cookie, its token or the csrf token replaced, and on a named list path every real row replaced with the made-up ones —
 * the run's own rows, passed in `madeUpRows`, so the page and the run see the same made-up clients. An unknown answer whose rows
 * look like clients is handed over empty. A single-record request for a real id on a replaced list path is refused; one for a
 * made-up id is answered by the tool with that very row.
 * @param {unknown} body the parsed answer, in memory only
 * @param {{ path?: string, site?: string, isSessionValue?: (text: string) => boolean, networks?: { _id: string, ip_subnet: string }[], madeUpIds?: string[], madeUpRows?: { clients?: unknown[], radius?: unknown[], dns?: unknown[] } }} context
 * @returns {{ body: unknown, rows?: unknown[] }}
 */
export function maskForPage(
	body,
	{ path = "", site = "", isSessionValue = () => false, scrubSession = (text) => text, networks = [], madeUpIds = [], madeUpRows = {} } = {}
) {
	const replacedList = isReplacedListPath(path, site);
	const list = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : null;
	const single =
		list || body === null || typeof body !== "object"
			? null
			: body.data !== undefined && body.data !== null && !Array.isArray(body.data) && typeof body.data === "object"
				? body.data
				: body;

	if (replacedList && single) {
		// A single record: our own rows are answered by the tool; a real id is refused.
		const id = String(single.mac ?? single._id ?? single.id ?? "");
		if (madeUpIds.includes(id) || MADE_UP_MACS.includes(id)) {
			const own = [...(madeUpRows.clients ?? []), ...(madeUpRows.radius ?? []), ...(madeUpRows.dns ?? [])].find((row) =>
				[row?.mac, row?._id, row?.id, row?.name].some((value) => value !== undefined && String(value) === id)
			);
			const row = own
				? maskValue(own, "", isSessionValue, scrubSession)
				: madeUpFrom(single, { mac: MADE_UP_MACS.includes(id) ? id : undefined, networks });
			return { body: singleReplace(body, row), rows: [row] };
		}
		throw new Error("a single record for a real id on a replaced list path is refused; the tool answers its own rows only");
	}

	if (replacedList) {
		const kind = kindOf(path);
		const rows = madeUpRows[kind] ?? buildMadeUpRows({ kind, real: list ?? [], networks }).rows;
		const counts = { ...body };
		if (!Array.isArray(body)) {
			for (const key of ["count", "totalCount"]) if (typeof counts[key] === "number") counts[key] = rows.length;
			counts.data = rows;
		}
		return { body: Array.isArray(body) ? rows : counts, rows };
	}

	// A client-shaped list somewhere else is handed over empty, except in the known device reads.
	if (list && !isDeviceReadPath(path, site) && list.some((row) => isClientShapedRow(row))) {
		const counts = { ...body };
		if (!Array.isArray(body)) {
			for (const key of ["count", "totalCount"]) if (typeof counts[key] === "number") counts[key] = 0;
			counts.data = [];
		}
		return { body: Array.isArray(body) ? [] : counts, rows: [] };
	}

	return { body: maskValue(body, "", isSessionValue, scrubSession), rows: list ?? undefined };
}

/** Which kind of made-up row a replaced list path wants. */
function kindOf(path) {
	if (/radius|account/i.test(path)) return "radius";
	if (/static-dns/i.test(path)) return "dns";
	return "clients";
}

/** The single-record form with its row replaced, keeping the envelope's other keys. */
function singleReplace(body, row) {
	if (Array.isArray(body)) return row;
	const out = { ...body };
	if (out.data !== undefined) out.data = row;
	else return row;
	return out;
}
