/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui-imports.test.vitest.mjs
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
 * the tool imports `node:http`, `node:https`, `net`, `tls` or the library's `src/lib/tls/*` (the pin read excepted), and none uses
 * the global `fetch`, `context.request`, `route.fetch` or `route.continue`. The check must fail when the rule is broken on purpose.
 */

import { describe, expect, test } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { networkReach } from "./capture-ui/imports.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TOOL = join(root, "tests", "capture-ui");

/** Every .mjs file of the tool, recursively. */
function toolFiles(dir = TOOL) {
	const files = [];
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		if (statSync(full).isDirectory()) files.push(...toolFiles(full));
		else if (entry.endsWith(".mjs")) files.push(full);
	}
	return files;
}

describe("only the gate reaches the network", () => {
	test("no file but the gate imports a network module or the library's tls files, and the run only its two pin reads", () => {
		const problems = [];
		for (const file of toolFiles()) {
			problems.push(...networkReach({ file, text: readFileSync(file, "utf8") }));
		}
		expect(problems).toEqual([]);
	});

	test("the check fails when the rule is broken on purpose", () => {
		const planted = join(TOOL, "planted.mjs");
		for (const [text, word] of [
			["import tls from 'node:tls';", "node:tls"],
			["const answer = await fetch(url);", "global fetch"],
			["const answer = fetch.call(null, url);", "fetch.call/.apply"],
			["const answer = await someObject.fetch(url);", ".fetch("],
			["const answer = await route.continue();", "route.continue"],
			["import { spawn } from 'child_process';", "child_process"],
			["import http2 from 'node:http2';", "http2"],
			["const got = await page.request.get(url);", "page.request"],
			["const api = await request.newContext();", "request.newContext"],
			["await route.fallback();", "route.fallback"],
			["const sock = tls.connectToServer();", "connectToServer"],
			["const mod = await import('./planted.mjs');", "import()"]
		]) {
			expect(networkReach({ file: planted, text }), word).toEqual([expect.stringContaining(word)]);
		}
		expect(networkReach({ file: planted, text: "import undici from 'undici';" })).toEqual([expect.stringContaining("undici")]);
		// Through the global object the call matches both fetch shapes: the global-object pattern and the member-call one.
		expect(networkReach({ file: planted, text: "const answer = await globalThis.fetch(url);" })).toEqual([
			expect.stringContaining("globalThis.fetch"),
			expect.stringContaining(".fetch(")
		]);
	});

	test("the listeners only listen: a named factory, and no call that reaches out (lib-unifi#70 r2 L3)", () => {
		const listener = join(TOOL, "listeners.mjs");
		for (const [text, word] of [
			["net.connect(443, '192.0.2.1');", "connect("],
			["https.request(options);", "request("],
			["const value = cache.get(key);", ".get("],
			["socket.send(buffer);", ".send("],
			["const server = net.createServer();", ".createServer("],
			["const socket = dgram.createSocket('udp4');", ".createSocket("]
		]) {
			expect(networkReach({ file: listener, text }), word).toEqual([expect.stringContaining(word)]);
		}
	});

	test("the allowances hold per file: the gate, the run's pin reads, the listeners", () => {
		const gate = "import { createPinnedFetch } from '../../src/lib/tls/pinned-fetch.mjs';\nconst r = await gate.read(url);";
		expect(networkReach({ file: join(TOOL, "gate.mjs"), text: gate })).toEqual([]);
		const run =
			"import { PIN_ONE } from '../../src/lib/tls/pins.mjs';\nimport { readPin } from '../../src/lib/tls/read-pin.mjs';\nawait import('./browser.mjs');\nawait import('./proof.mjs');";
		expect(networkReach({ file: join(TOOL, "run.mjs"), text: run })).toEqual([]);
		const listeners =
			"import { createServer } from 'node:net';\nimport { createServer as createHttpsServer } from 'node:https';\nimport { createSocket } from 'node:dgram';\nconst server = createServer();";
		expect(networkReach({ file: join(TOOL, "listeners.mjs"), text: listeners })).toEqual([]);
		// The run's two dynamic loads are the ceiling: a third import() is refused, and any other tls file with it.
		expect(networkReach({ file: join(TOOL, "run.mjs"), text: `${run}\nawait import('./more.mjs');` })).toEqual([
			expect.stringContaining("import()")
		]);
		expect(networkReach({ file: join(TOOL, "run.mjs"), text: `import { x } from '../../src/lib/tls/other.mjs';\n${run}` })).toEqual([
			expect.stringContaining("src/lib/tls")
		]);
	});

	test("run.mjs loads the browser and the proof only after TMPDIR points at the temp folder (lib-unifi#70 r1 M2)", () => {
		const text = readFileSync(join(TOOL, "run.mjs"), "utf8");
		// A static import would load Playwright before TMPDIR is set: the browser profile and the artifacts would land on the
		// system tmpdir, a real disk, and stay there after a crash.
		expect(text).not.toMatch(/from\s+"\.(?:\/browser|\/proof)\.mjs"/);
		const tmpdirSet = text.indexOf("process.env.TMPDIR = temp.path");
		const browserImport = text.indexOf('await import("./browser.mjs")');
		const proofImport = text.indexOf('await import("./proof.mjs")');
		expect(tmpdirSet).toBeGreaterThan(-1);
		expect(browserImport).toBeGreaterThan(tmpdirSet);
		expect(proofImport).toBeGreaterThan(tmpdirSet);
	});

	test("the gate itself may create the pinned fetch and read the pin, and exports no fetch", async () => {
		const gate = await import("./capture-ui/gate.mjs");
		for (const name of Object.keys(gate)) {
			expect(typeof gate[name] === "function" && gate[name].name === "fetch", `export ${name}`).toBe(false);
		}
		const text = readFileSync(join(TOOL, "gate.mjs"), "utf8");
		expect(text).toMatch(/createPinnedFetch/);
		expect(text).not.toMatch(/export\s+const\s+fetch|export\s+function\s+fetch|export\s+\{[^}]*fetch/);
	});
});

describe("the packed package carries no Playwright", () => {
	test("npm pack lists no playwright file and no playwright dependency", async () => {
		const { execFileSync } = await import("node:child_process");
		// `--ignore-scripts` keeps the prepack build's own output out of the JSON.
		const out = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: root, encoding: "utf8" });
		const packed = JSON.parse(out);
		const names = packed.flatMap((entry) => entry.files.map((file) => file.path));
		for (const name of names) expect(name.toLowerCase().includes("playwright"), name).toBe(false);
		const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
		// A devDependency is the design's own wiring: the packed package must carry none of it, so the fields a consumer
		// installs are checked, not devDependencies.
		for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
			for (const name of Object.keys(pkg[field] ?? {})) expect(name.includes("playwright"), `${field}: ${name}`).toBe(false);
		}
		// The tool's code is dev-only: it ships in the tests/ tree, whose files the package does not publish.
		expect(names.some((name) => name.startsWith("tests/capture-ui"))).toBe(false);
	});
});
