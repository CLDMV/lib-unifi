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
	test("no file but the gate imports a network module or the library's tls files, and only the pin read there", () => {
		const problems = [];
		for (const file of toolFiles()) {
			const text = readFileSync(file, "utf8");
			const reach = networkReach({
				file,
				text,
				isGate: file.endsWith(join("capture-ui", "gate.mjs")),
				// The run's own pin read is the design's second exception; the listeners file may import what it needs to listen.
				isPinRead: file.endsWith(join("capture-ui", "run.mjs")),
				isListener: file.endsWith(join("capture-ui", "listeners.mjs"))
			});
			problems.push(...reach);
		}
		expect(problems).toEqual([]);
	});

	test("the check fails when the rule is broken on purpose", () => {
		const broken = "import tls from 'node:tls';";
		expect(networkReach({ file: join(TOOL, "planted.mjs"), text: broken, isGate: false })).toEqual([expect.stringContaining("node:tls")]);
		const brokenGlobal = "const answer = await fetch(url);";
		expect(networkReach({ file: join(TOOL, "planted.mjs"), text: brokenGlobal, isGate: false })).toEqual([
			expect.stringContaining("global fetch")
		]);
		const brokenRoute = "const answer = await route.continue();";
		expect(networkReach({ file: join(TOOL, "planted.mjs"), text: brokenRoute, isGate: false })).toEqual([
			expect.stringContaining("route.continue")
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
