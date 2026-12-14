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
 * @fileoverview The capture tool's one-way-out check (DESIGN-70, must-fix 3, round 1 should-fix 2, r2 L3): only the gate may reach
 * the network. The gate imports the network modules and the library's pinned fetch; the run's own pin read imports exactly the two pin
 * reads and nothing else of the library's tls files; the listeners import what they need to listen (net, https, dgram) and can only
 * listen — a named `createServer`/`createSocket` import, and never a call that connects, requests, gets or sends. No file uses the
 * global fetch in any shape (a bare call, through the global object, a member call, or borrowed with call or apply) or Playwright's
 * own request and route network paths, and none of the tool's files uses child_process, http2, undici, page.request, request.newContext,
 * route.fallback or connectToServer, or a dynamic import() outside the run's two loads of the browser and the proof (lib-unifi#70
 * r1). Pure source scanning; nothing here runs.
 */

/** The network modules only the gate and the listeners may import. */
const NETWORK_MODULES = ["node:http", "node:https", "node:net", "node:tls", "node:dgram", "net", "tls", "http", "https", "dgram"];

/** The run's two pin reads: the design's second exception to "no library tls file outside the gate". */
const RUN_PIN_READS = ["../../src/lib/tls/pins.mjs", "../../src/lib/tls/read-pin.mjs"];

/**
 * The network words that must not appear outside an import: the global fetch and Playwright's own network paths. The patterns are
 * assembled from pieces so this file's own source never matches them (the check scans itself too).
 */
const NETWORK_WORDS = [
	{ pattern: new RegExp(`(?<![\\w.$])fetch\\s*\\(`), name: "global fetch" },
	{ pattern: new RegExp(`global` + `This\\s*\\??\\.\\s*fetch\\b`), name: `global` + `This.fetch` },
	{ pattern: new RegExp(`\\bfetch\\s*\\.\\s*` + `(?:call|apply)\\b`), name: `fetch` + `.call/.apply` },
	{ pattern: new RegExp(`\\.\\s*fetch\\s*\\(`), name: `.` + `fetch` + `(` },
	{ pattern: new RegExp(`\\bcontext` + `\\.request\\b`), name: `context` + `.request` },
	{ pattern: new RegExp(`\\broute` + `\\.fetch\\b`), name: `route` + `.fetch` },
	{ pattern: new RegExp(`\\broute` + `\\.continue\\b`), name: `route` + `.continue` }
];

/**
 * The calls a listener may never make: the listeners only listen (named `createServer`/`createSocket` imports; even the factory may
 * not be reached through the module object), and nothing connects, requests, gets or sends. Checked on `listeners.mjs` only — the
 * other files never import a network module to call these on.
 */
const LISTENER_WORDS = [
	{ pattern: new RegExp(`\\b` + `connect\\s*\\(`), name: `connect` + `(` },
	{ pattern: new RegExp(`\\b` + `request\\s*\\(`), name: `request` + `(` },
	{ pattern: new RegExp(`\\.\\s*` + `get\\s*\\(`), name: `.` + `get(` },
	{ pattern: new RegExp(`\\.\\s*` + `send\\s*\\(`), name: `.` + `send(` },
	{ pattern: new RegExp(`\\.\\s*` + `createServer\\s*\\(`), name: `.` + `createServer(` },
	{ pattern: new RegExp(`\\.\\s*` + `createSocket\\s*\\(`), name: `.` + `createSocket(` }
];

/** The other ways out the tool never uses, wherever they appear. */
const BANNED_WORDS = [
	[/\bchild_process\b/, "child_process"],
	[/\bhttp2\b/, "http2"],
	[/\bundici\b/, "undici"],
	[/\bpage\s*\.\s*request\b/, "page.request"],
	[/\brequest\s*\.\s*newContext\b/, "request.newContext"],
	[/\broute\s*\.\s*fallback\b/, "route.fallback"],
	[/\bconnectToServer\b/, "connectToServer"]
];

/** An import of one of the bare network module names (not a subpath of another package). */
const moduleImport = (name) => new RegExp(`(?:from|require\\(|import)\\s*\\(?\\s*['"]${name}['"]`);

/** The tls specifiers one file imports from the library. */
const tlsImports = (text) => [...text.matchAll(/from\s+['"]([^'"]*src\/lib\/tls\/[^'"]*)['"]/g)].map((match) => match[1]);

/** The dynamic import() calls in one file's text — not a JSDoc type import, which sits after `{`, `(`, `:`, `<` or a comma. */
const dynamicImports = (text) => [...text.matchAll(/(?<![{(:<,]\s*)import\s*\(/g)].length;

/**
 * The ways one file reaches the network, as the check reports them. The role comes from the file's own name: gate.mjs may import
 * the network modules and the library's tls files; run.mjs imports exactly the two pin reads and may use its two dynamic imports;
 * listeners.mjs may import what it needs to listen. Everything else is a violation.
 * @param {{ file: string, text: string }} input
 * @returns {string[]} one message per violation (empty when the file is clean)
 */
export function networkReach({ file, text }) {
	const problems = [];
	const base = String(file ?? "")
		.split("/")
		.pop();
	const isGate = base === "gate.mjs";
	const isRun = base === "run.mjs";
	const isListener = base === "listeners.mjs";
	// The checker itself names the banned words and the import() rule in its own text, so it cannot be scanned for them; its
	// imports are still checked like any other file's.
	const isChecker = base === "imports.mjs";
	if (!isGate && !isListener) {
		for (const name of NETWORK_MODULES) {
			if (moduleImport(name).test(text)) problems.push(`${name}: only the gate and the listeners may import a network module`);
		}
	}
	if (!isGate) {
		const allowed = isRun ? RUN_PIN_READS : [];
		for (const specifier of tlsImports(text))
			if (!allowed.includes(specifier))
				problems.push(
					`src/lib/tls (${specifier}): only the gate's pinned fetch and the run's two pin reads import the library's tls files`
				);
	}
	for (const { pattern, name } of NETWORK_WORDS) {
		if (pattern.test(text)) problems.push(`${name}: no file may use it; the gate's pinned fetch is the only way out`);
	}
	if (isListener) {
		for (const { pattern, name } of LISTENER_WORDS) {
			if (pattern.test(text))
				problems.push(`${name}: the listeners only listen — a named createServer or createSocket, never a call that reaches out`);
		}
	}
	if (!isChecker) {
		for (const [pattern, name] of BANNED_WORDS) {
			if (pattern.test(text)) problems.push(`${name}: the tool never uses it`);
		}
		const dynamic = dynamicImports(text);
		if ((!isRun && dynamic > 0) || (isRun && dynamic > 2))
			problems.push("import(): the run's two loads of the browser and the proof are the only dynamic imports");
	}
	return problems;
}
