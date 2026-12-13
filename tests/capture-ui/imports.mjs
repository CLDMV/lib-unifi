/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui/imports.mjs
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
 * @fileoverview The capture tool's one-way-out check (DESIGN-70, must-fix 3): only the gate may reach the network. No other file of
 * the tool imports `node:http`, `node:https`, `net`, `tls` or the library's `src/lib/tls/*` (the gate's pin read excepted), and none
 * uses the global fetch or Playwright's own request and route network paths. Pure source scanning; nothing here runs.
 */

/** The network modules no file but the gate may import. */
const NETWORK_MODULES = ["node:http", "node:https", "node:net", "node:tls", "net", "tls", "http", "https"];

/** The library's own tls files: only the gate's pin read may import from there. */
const LIB_TLS = /from\s+(?:'|")(?:[^'"]*\/)?src\/lib\/tls\//;

/**
 * The network words that must not appear outside an import: the global fetch and Playwright's own network paths. The patterns are
 * assembled from pieces so this file's own source never matches them (the check scans itself too).
 */
const NETWORK_WORDS = [
	{ pattern: new RegExp(`(?<![\\w.$])fetch\\s*\\(`), name: "global fetch" },
	{ pattern: new RegExp(`\\bcontext` + `\\.request\\b`), name: `context` + `.request` },
	{ pattern: new RegExp(`\\broute` + `\\.fetch\\b`), name: `route` + `.fetch` },
	{ pattern: new RegExp(`\\broute` + `\\.continue\\b`), name: `route` + `.continue` }
];

/** An import of one of the bare network module names (not a subpath of another package). */
const moduleImport = (name) => new RegExp(`(?:from|require\\(|import)\\s*\\(?\\s*['"]${name}['"]`);

/**
 * The ways one file reaches the network, as the check reports them. The gate may import the network modules and the library's tls
 * files; the run's pin read may import the library's tls pins (the design's exception: the pin read); the listeners file imports
 * what it needs to listen, and it can only listen — the check still scans it for the fetch words. No other file may import the
 * network modules, and no file may use the global fetch or Playwright's own network paths.
 * @param {{ file: string, text: string, isGate?: boolean, isPinRead?: boolean, isListener?: boolean }} input
 * @returns {string[]} one message per violation (empty when the file is clean)
 */
export function networkReach({ text, isGate = false, isPinRead = false, isListener = false }) {
	const problems = [];
	if (!isGate && !isPinRead && !isListener) {
		for (const name of NETWORK_MODULES) {
			if (moduleImport(name).test(text)) problems.push(`${name}: only the gate may import a network module`);
		}
	}
	if (!isGate && !isPinRead && !isListener && LIB_TLS.test(text)) {
		problems.push("src/lib/tls: only the gate and the pin read may import the library's tls files");
	}
	for (const { pattern, name } of NETWORK_WORDS) {
		if (pattern.test(text)) problems.push(`${name}: no file may use it; the gate's pinned fetch is the only way out`);
	}
	return problems;
}
