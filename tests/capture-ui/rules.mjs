/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui/rules.mjs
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
 * @fileoverview The capture tool's request rules (DESIGN-70, must-fix 1 and 2, R2): the pure path, query and discovery rules the gate
 * applies directly before it sends. Nothing here imports a network module: rules over a URL string and the data file. The made-up
 * rows are recognised before every path rule, because a MAC may arrive percent-encoded. The raw path text is checked before the URL
 * parser normalises an empty or a dot segment away.
 */

import {
	EXACT_READS,
	DISCOVERY_EXACT,
	BAD_WORDS,
	FORBIDDEN_QUERY_WORDS,
	STATIC_EXTENSIONS,
	MADE_UP_MACS,
	MADE_UP_NAME_PREFIX
} from "./reads-data.mjs";

// The made-up rows' names belong to the data file; the rules re-export them so a caller needs one import.
export { MADE_UP_MACS, MADE_UP_NAME_PREFIX };

/** The id patterns a template's placeholder carries. */
const ID_PATTERNS = {
	mac: /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i,
	hex24: /^[0-9a-f]{24}$/i,
	uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
};

/** A plain word: letters, digits, `-` and `_` — a page address's words after the site. */
const PAGE_WORD = /^[A-Za-z0-9_-]+$/;

/** A static file's ending, for the one case a page address may not carry. */
const STATIC_ENDING = /\.(?:js|mjs|css|map|woff2?|ttf|otf|eot|svg|png|jpe?g|gif|ico|webp|json)$/i;

/** Lower-cases and removes `-` and `_`, the bad words' comparison form. */
const fold = (text) => String(text).toLowerCase().replace(/[-_]/g, "");

/** True when one of the bad words is part of the folded text. */
const hasBadWord = (text) => BAD_WORDS.some((word) => fold(text).includes(fold(word)));

function safeDecode(text) {
	try {
		return decodeURIComponent(text);
	} catch {
		return null;
	}
}

/** The made-up ids in their spellings: the two MACs (also `-` separated, upper case, percent-encoded) and the made-up names. */
export function isMadeUpId(text) {
	const decoded = safeDecode(String(text ?? "")) ?? String(text ?? "");
	const macish = decoded.replace(/-/g, ":").toLowerCase();
	if (MADE_UP_MACS.includes(macish)) return true;
	const name = decoded.toLowerCase();
	return name.startsWith(MADE_UP_NAME_PREFIX) && /^[0-9a-f]{8}$/.test(name.slice(MADE_UP_NAME_PREFIX.length));
}

/**
 * Classifies one request the page (or the run) wants sent, and says what the gate does with it. The made-up ids are recognised
 * first; then the raw path's characters (`%`, `\`, `;`, an empty or dot segment never pass — the parser would normalise them away);
 * then the mode's rules. `allowed` is what the gate sends; `listed` is the blocked list's word for a refusal worth naming.
 * @param {{ url: string, mode?: "exact"|"discover", site: string, method?: string }} request
 * @returns {{ allowed: boolean, kind?: "data"|"page"|"static", template?: string, listed?: string, madeUp?: boolean, reason?: string, url?: URL, path?: string, queryNames?: string[] }}
 */
export function classifyRequest({ url, mode = "exact", site, method = "GET" }) {
	const refused = (reason, listed) => ({ allowed: false, reason, ...(listed ? { listed } : {}) });
	if (typeof url !== "string" || url === "") return refused("no URL");
	let parsed;
	try {
		parsed = new URL(url, "https://capture.invalid");
	} catch {
		return refused("not a URL");
	}
	const segments = parsed.pathname.split("/").filter((segment) => segment !== "");
	const queryNames = [...new URLSearchParams(parsed.search).keys()];

	// Made-up rows first: a request for one of their ids is answered by the tool, never sent, whatever the path looks like.
	if (segments.some((segment) => isMadeUpId(segment)))
		return { allowed: true, madeUp: true, kind: "data", path: parsed.pathname, queryNames };

	// The raw path's characters, before the parser normalises anything away. Empty and dot segments are checked before any slash
	// is stripped (lib-unifi#70 r1 should-fix 3), so a second trailing slash cannot hide one; exactly one trailing slash is a page
	// address's shape, and never a data path's.
	const rawPath = url.split("?")[0].replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*\//i, "/");
	const hasTrailingSlash = rawPath.endsWith("/") && rawPath !== "/";
	const stripped = hasTrailingSlash ? rawPath.slice(0, -1) : rawPath;
	const rawSegments = stripped === "/" ? [] : stripped.replace(/^\/+/, "").split("/");
	if (/%|\\|;/.test(rawPath)) return refused("the path holds a %, a backslash or a semicolon");
	if (rawSegments.some((segment) => segment === "" || segment === "." || segment === ".."))
		return refused("the path has an empty or a dot segment");

	// The match runs on the stripped path, so a trailing slash on a data path is refused by name (lib-unifi#70 r1 should-fix 3).
	const exact = matchExact(stripped, site);
	if (exact?.siteMismatch) return refused("the site in the path is not the chosen one");
	if (exact) {
		if (method !== "GET") return refused("only a GET is sent", "possible read");
		if (hasTrailingSlash) return refused("a data path does not end in a slash");
		if (realIdIn(rawSegments)) return refused("the path carries a real id; only a made-up id is answered", "possible read");
		const listed = new Set(exact.read.queries);
		for (const name of queryNames) {
			if (!listed.has(name)) return refused(`a query name this read does not list`);
		}
		if (new Set(queryNames).size !== queryNames.length) return refused("a query name is given twice");
		return { allowed: true, kind: "data", template: exact.read.path, path: parsed.pathname, queryNames, url: parsed };
	}

	if (method !== "GET") return refused("only a GET is sent", "possible read");

	if (mode === "exact") return refused("the path is not on the exact list");

	// --- discovery mode: the wider rules of run 1 ---
	if (new Set(queryNames).size !== queryNames.length) return refused("a query name is given twice");
	for (const name of queryNames) {
		if (!queryNameAllowed(name)) return refused("the query name is not one discovery lets through");
		if (hasBadWord(name)) return refused("the query name holds a bad word");
	}

	// A page address: / or /network/{site}/ with plain words. The bad words count here too.
	if (isPagePath(parsed.pathname, site)) {
		if (hasBadWord(parsed.pathname)) return refused("the page address holds a bad word");
		return { allowed: true, kind: "page", path: parsed.pathname, queryNames, url: parsed };
	}

	// A static file: a static extension, no api or proxy segment in any letter case. Bad words do not count for file names.
	if (isStaticPath(segments)) {
		return { allowed: true, kind: "static", path: parsed.pathname, queryNames, url: parsed };
	}

	// Discovery's data reads: the two Network prefixes, with the chosen site after /s/ or /site/. A static extension there is an
	// api path pretending to be a file; it is refused, not served as a static file.
	if (isDiscoveryDataPath(parsed.pathname, segments, site)) {
		if (hasTrailingSlash) return refused("a data path does not end in a slash");
		if (realIdIn(rawSegments)) return refused("the path carries a real id; only a made-up id is answered", "possible read");
		// A user read's tail must look like an id (lib-unifi#70 r2 L5): a name after stat/user/, rest/user/ or user/ is refused here,
		// before anything is fetched — the mask's own refusal used to be the only one, and it came after the send.
		for (let i = 1; i < segments.length; i++) {
			if (segments[i - 1].toLowerCase() !== "user") continue;
			if (!Object.values(ID_PATTERNS).some((pattern) => pattern.test(segments[i])))
				return refused("a user id must look like an id", "possible read");
		}
		const last = segments.at(-1) ?? "";
		if (last.includes(".") && STATIC_EXTENSIONS.includes(last.split(".").pop()?.toLowerCase() ?? "")) {
			return refused("a static extension on an api path");
		}
		if (hasBadWord(parsed.pathname)) return refused("the path holds a bad word");
		return { allowed: true, kind: "data", path: parsed.pathname, queryNames, url: parsed };
	}

	return refused("the path is not on the exact list and not one discovery lets through");
}

/** Matches the path against the exact templates, filling `{site}` with the chosen site and the ids with their patterns. A path whose only mismatch is the site's name is still named, so the refusal can say so. */
function matchExact(path, site) {
	const parts = path.split("/");
	for (const read of EXACT_READS) {
		const pattern = read.path.split("/").map((segment) => (segment === "{site}" ? site : segment));
		if (parts.length !== pattern.length) continue;
		let matched = true;
		let siteMismatch = false;
		for (let i = 0; i < parts.length && matched; i++) {
			if (pattern[i] === parts[i]) continue;
			if (read.path.split("/")[i] === "{site}") {
				siteMismatch = true;
				continue;
			}
			const placeholder = pattern[i].match(/^\{(\w+)\}$/);
			if (placeholder && ID_PATTERNS[read.id ?? placeholder[1]]?.test(parts[i])) continue;
			matched = false;
		}
		if (matched) return { read, siteMismatch };
	}
	return null;
}

/** A real id in the path: a segment shaped like a MAC, a 24-hex id or a UUID that is not one of the made-up rows'. The made-up
 * ids were recognised before this, so anything id-shaped left here is real, and it is refused before anything is sent (lib-unifi#70
 * r1 should-fix 4). */
const realIdIn = (segments) =>
	segments.some((segment) => Object.values(ID_PATTERNS).some((pattern) => pattern.test(segment)) && !isMadeUpId(segment));

/** The discovery query rules: letters first, then letters, digits and `_`, at most 40 characters, none of the forbidden words. */
export function queryNameAllowed(name) {
	if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(name)) return false;
	return !FORBIDDEN_QUERY_WORDS.some((word) => fold(name).includes(word));
}

/** A page address: `/`, or `/network/{site}` plus plain words. */
function isPagePath(path, site) {
	if (path === "/") return true;
	const segments = path.split("/").filter((segment) => segment !== "");
	if (segments[0] !== "network" || segments[1] !== site) return false;
	return segments.slice(2).every((segment) => PAGE_WORD.test(segment) && !STATIC_ENDING.test(segment));
}

/** A static file: the path ends in a static extension and no segment names the api or the proxy, in any letter case. */
function isStaticPath(segments) {
	const last = segments.at(-1) ?? "";
	if (!last.includes(".")) return false;
	if (!STATIC_EXTENSIONS.includes(last.split(".").pop()?.toLowerCase() ?? "")) return false;
	return !segments.some((segment) => segment.toLowerCase() === "api" || segment.toLowerCase() === "proxy");
}

/** Discovery's data reads: the two Network prefixes, the chosen site after /s/ or /site/, or the design's exact console reads. */
function isDiscoveryDataPath(path, segments, site) {
	if (DISCOVERY_EXACT.includes(path)) return true;
	if (segments[0] !== "proxy" || segments[1] !== "network") return false;
	let rest;
	if (segments[2] === "api") rest = segments.slice(3);
	else if (segments[2] === "v2" && segments[3] === "api") rest = segments.slice(4);
	else return false;
	// /s/ and /site/ are compared without regard to case (lib-unifi#70 r1 should-fix 3).
	if (["s", "site"].includes(String(rest[0] ?? "").toLowerCase())) {
		return rest[1] === site;
	}
	return true;
}
