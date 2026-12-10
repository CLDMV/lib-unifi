/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/tls-guard.test.vitest.mjs
 *	@Date: 2026-12-09T21:00:00-08:00 (1796878800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T21:00:00-08:00 (1796878800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

/**
 * @fileoverview A static guard (CLDMV/lib-unifi#29): pinning is scoped to one instance's agent, so nothing in
 * `src/` may weaken TLS for the process: no `NODE_TLS_REJECT_UNAUTHORIZED`, no global agent, no TLS defaults,
 * no global fetch dispatcher, and no `undici` import (the library adds no runtime dependency). Every
 * `rejectUnauthorized: false` in `src/` must sit in the pinned agent or the pin reader, which check the pin themselves.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Every .mjs file under a directory. */
function mjsFiles(dir) {
	return readdirSync(dir).flatMap((entry) => {
		const full = path.join(dir, entry);
		return statSync(full).isDirectory() ? mjsFiles(full) : entry.endsWith(".mjs") ? [full] : [];
	});
}

/** The source with comments removed, so a rule written in a comment is not a violation. */
function code(file) {
	return readFileSync(file, "utf8")
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const sources = mjsFiles(path.join(root, "src")).map((file) => ({ file: path.relative(root, file), text: code(file) }));

describe("nothing in src/ weakens TLS for the process", () => {
	test("there are sources to check", () => {
		expect(sources.length).toBeGreaterThan(20);
	});

	test.each([
		["NODE_TLS_REJECT_UNAUTHORIZED", /NODE_TLS_REJECT_UNAUTHORIZED/],
		["https.globalAgent / http.globalAgent", /\bglobalAgent\b/],
		["tls.DEFAULT_* assignment", /\bDEFAULT_(?:MIN|MAX)_VERSION\s*=|tls\.DEFAULT_\w+\s*=/],
		["setGlobalDispatcher", /setGlobalDispatcher/],
		["a process.env write", /process\.env(?:\.\w+|\[[^\]]+\])\s*=[^=]/],
		["an undici import", /from\s+["']undici["']|require\(["']undici["']\)|import\(["']undici["']\)/]
	])("no file assigns or uses %s", (_label, pattern) => {
		const hits = sources.filter((source) => pattern.test(source.text)).map((source) => source.file);
		expect(hits).toEqual([]);
	});

	test("rejectUnauthorized: false appears only in the two files that check the pin themselves", () => {
		const hits = sources.filter((source) => /rejectUnauthorized\s*:\s*false/.test(source.text)).map((source) => source.file);
		expect(hits.sort()).toEqual(["src/lib/tls/pinned-agent.mjs", "src/lib/tls/read-pin.mjs"]);
	});

	test("package.json gains no runtime dependency besides slothlet", () => {
		const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
		expect(Object.keys(pkg.dependencies)).toEqual(["@cldmv/slothlet"]);
	});
});
