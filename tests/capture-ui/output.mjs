/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui/output.mjs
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
 * @fileoverview The capture tool's output (DESIGN-70, "Output"): one JSON file, mode 600, in the clone's `tmp/capture-ui/`, also
 * shown on screen. Per request: step, method, path, query names, status or `aborted`, field names and types, list or one object,
 * whether from a made-up row — known words only, from the committed list; anything else is `{field}`, `{segment}`, `{query}` or
 * `{word}`. Plus the Network version, the role word, the reads that passed and were blocked, the dead proxy's count and a format
 * number. No HAR, no trace, no page console text, no Playwright error text: an error is its class and our own fixed sentence. The
 * new names are offered only after the logout, the browser is closed and the temp folder is gone, and only where they're needed;
 * without a terminal nothing new is written.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { maskLine, maskName, maskPath, newNames, neverOffered } from "./words.mjs";
import { ROLE_KNOWN_WORDS } from "./reads-data.mjs";

/** The output's format number: bumped when the shape changes. */
const FORMAT = 1;

/**
 * Builds the output object from the run's records. Everything that leaves the tool goes through the known-words mask here.
 * @param {{
 *   mode: "exact"|"discover",
 *   site: string,
 *   roleWord: string,
 *   version: string,
 *   answers: { step: number, url: string, status: number, fields: { name: string, type: string }[], list: boolean, madeUp?: boolean }[],
 *   blocked: { method: string, url: string, reason: string, fields?: string[] }[],
 *   proxyCount: number
 * }} input
 */
export function buildOutput({ mode, roleWord, version, answers, blocked, proxyCount }) {
	const requests = answers.map((answer) => {
		const url = new URL(answer.url, "https://capture.invalid");
		return {
			step: answer.step,
			method: "GET",
			path: maskPath(`${url.pathname}${url.search}`),
			status: answer.status,
			fields: answer.fields.map((field) => `${maskName(field.name)}: ${field.type}`),
			shape: answer.list ? "list" : "one object",
			...(answer.madeUp ? { madeUp: true } : {})
		};
	});
	const refusals = blocked.map((entry) => {
		const url = new URL(entry.url, "https://capture.invalid");
		return {
			method: entry.method,
			path: maskPath(`${url.pathname}${url.search}`),
			reason: maskLine(entry.reason),
			...(entry.fields ? { fields: entry.fields.map((field) => `${maskName(field)}: (a write's field name)`) } : {})
		};
	});
	return {
		format: FORMAT,
		mode,
		// The role prints only as a known word, else {word} (lib-unifi#70 r1 M3).
		role: ROLE_KNOWN_WORDS.includes(String(roleWord).toLowerCase()) ? roleWord : "{word}",
		version: maskLine(`version: ${version}`).replace(/^version: /, ""),
		requests,
		blocked: refusals,
		proxy: { connections: proxyCount },
		newNames: []
	};
}

/**
 * Writes the output file, mode 600, and returns its path.
 * @param {object} output the built output
 * @param {{ root: string }} options the clone's root
 */
export function writeOutput(output, { root }) {
	const dir = join(root, "tmp", "capture-ui");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const path = join(dir, `capture-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
	writeFileSync(path, `${JSON.stringify(output, null, "\t")}\n`, { mode: 0o600 });
	return path;
}

/**
 * The run's new-name offers, from the paths and queries the run saw. A word that also appeared as a value in an answer is offered
 * with the note saying so; a field name is never offered here. Returns the numbered list the owner chooses from — nothing is
 * written before the owner has chosen.
 * @param {{ seenPaths: string[], values: Set<string>, site: string }} input
 * @returns {{ kind: string, value: string, note?: string }[]}
 */
export function collectNewNames({ seenPaths, values, site }) {
	const segments = [];
	const queries = [];
	const seenSegment = new Set();
	const seenQuery = new Set();
	for (const path of seenPaths) {
		const [pathname, search = ""] = path.split("?");
		for (const segment of pathname.split("/")) {
			if (segment === "" || seenSegment.has(segment)) continue;
			seenSegment.add(segment);
			segments.push([segment, values.has(segment)]);
		}
		for (const pair of search.split("&")) {
			const name = pair.split("=")[0];
			if (name === "" || seenQuery.has(name)) continue;
			seenQuery.add(name);
			queries.push([name, values.has(name)]);
		}
	}
	return newNames({ segments, queries, site });
}

/** True when the tool runs with a terminal, so the owner can be asked; without one, nothing new is written. */
export function hasTerminal() {
	return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

/**
 * Asks the owner which numbered names to keep, on the terminal. Enter keeps none. Returns the chosen values.
 * @param {{ kind: string, value: string, note?: string }[]} offers
 * @returns {Promise<string[]>}
 */
export async function askForNames(offers) {
	if (offers.length === 0) return [];
	console.log("The run met names that are not on the committed list. Type the numbers to keep, separated by spaces; Enter keeps none.");
	offers.forEach((offer, index) => {
		const note = offer.note ? ` (${offer.note})` : "";
		console.log(`${index + 1}. ${offer.kind}: ${offer.value}${note}`);
	});
	const line = await new Promise((resolve) => {
		process.stdin.once("data", (chunk) => resolve(String(chunk).trim()));
		process.stdin.once("end", () => resolve(""));
	});
	return line
		.split(/\s+/)
		.filter(Boolean)
		.map((token) => Number(token))
		.filter((number) => Number.isInteger(number) && number >= 1 && number <= offers.length)
		.map((number) => offers[number - 1].value);
}

/**
 * The fixed sentence for an error: its class and nothing else. No Playwright error text, no stack, no URL value.
 * @param {unknown} err
 * @returns {string}
 */
export function describeError(err) {
	return `${err?.name ?? "Error"}: the run stopped; see the output file for what passed and what was blocked`;
}

/** The values that are never offered, one last check before the list is shown. */
export const nameOfferable = (value, site) => !neverOffered(value, site);
