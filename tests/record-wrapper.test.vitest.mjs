/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/record-wrapper.test.vitest.mjs
 *	@Date: 2026-12-09T20:31:16-08:00 (1796877076)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T20:31:49-08:00 (1796877109)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The `npm run record` wrapper (scripts/record.sh): a missing recorder env file gives one clear line naming the
 * expected path and the override variable, before Node starts; an existing file is handed to `node --env-file` without being
 * read. The tests never run the recorder: `node` is replaced by a stub on PATH that only prints its arguments, and the env file
 * is a throwaway file under the repo's gitignored `tmp/`. LIB_UNIFI_RECORDER_ENV is always set, so no real file is looked at.
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "scripts", "record.sh");

let scratch;
let binDir;
beforeEach(() => {
	mkdirSync(join(root, "tmp"), { recursive: true });
	scratch = mkdtempSync(join(root, "tmp", "record-wrapper-"));
	binDir = join(scratch, "bin");
	mkdirSync(binDir);
	// A stand-in for node: prints how it was called, never runs anything.
	const stub = join(binDir, "node");
	writeFileSync(stub, '#!/bin/sh\nprintf "STUB-NODE"\nfor a in "$@"; do printf " [%s]" "$a"; done\nprintf "\\n"\n');
	chmodSync(stub, 0o755);
});
afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

const runWrapper = (env, args = [], cwd = root) =>
	spawnSync("sh", [script, ...args], {
		cwd,
		encoding: "utf8",
		env: { PATH: `${binDir}:${process.env.PATH}`, HOME: scratch, ...env }
	});

describe("scripts/record.sh", () => {
	test("exists and is wired to `npm run record`", () => {
		expect(existsSync(script)).toBe(true);
		const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
		expect(pkg.scripts.record).toBe("sh scripts/record.sh");
	});

	test("(d) a missing env file: one clear line naming the path and the override variable, exit 1, node never started", () => {
		const missing = join(scratch, "nope", "recorder.env");
		const result = runWrapper({ LIB_UNIFI_RECORDER_ENV: missing });
		expect(result.status).toBe(1);
		expect(result.stdout).not.toContain("STUB-NODE");
		const lines = result.stderr.trim().split("\n");
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain(missing);
		expect(lines[0]).toContain("LIB_UNIFI_RECORDER_ENV");
	});

	test("(d) the default path is $HOME/.config/lib-unifi/recorder.env when the variable is unset", () => {
		const result = runWrapper({});
		expect(result.status).toBe(1);
		expect(result.stderr).toContain(join(scratch, ".config", "lib-unifi", "recorder.env"));
		expect(result.stdout).not.toContain("STUB-NODE");
	});

	test("an empty override variable falls back to the default path", () => {
		const result = runWrapper({ LIB_UNIFI_RECORDER_ENV: "" });
		expect(result.status).toBe(1);
		expect(result.stderr).toContain(join(scratch, ".config", "lib-unifi", "recorder.env"));
	});

	test("an existing env file is passed to node --env-file with the default site, and never read or echoed", () => {
		const envFile = join(scratch, "recorder.env");
		writeFileSync(envFile, "PASSWORD=planted-password-0002\n");
		const result = runWrapper({ LIB_UNIFI_RECORDER_ENV: envFile });
		expect(result.status).toBe(0);
		expect(result.stdout.trim()).toBe(`STUB-NODE [--env-file=${envFile}] [tests/recorder.mjs] [--site] [default]`);
		expect(result.stdout + result.stderr).not.toContain("planted-password-0002");
	});

	test("arguments after `npm run record --` replace the default site", () => {
		const envFile = join(scratch, "recorder.env");
		writeFileSync(envFile, "X=1\n");
		const result = runWrapper({ LIB_UNIFI_RECORDER_ENV: envFile }, ["--site", "example-site"]);
		expect(result.stdout.trim()).toBe(`STUB-NODE [--env-file=${envFile}] [tests/recorder.mjs] [--site] [example-site]`);
	});

	test("a path with spaces survives", () => {
		const dir = join(scratch, "dir with space");
		mkdirSync(dir);
		const envFile = join(dir, "recorder.env");
		writeFileSync(envFile, "X=1\n");
		const result = runWrapper({ LIB_UNIFI_RECORDER_ENV: envFile });
		expect(result.stdout).toContain(`[--env-file=${envFile}]`);
	});

	test("a relative env file path is checked and passed from where the command was run, not from the repo root", () => {
		const dir = join(scratch, "elsewhere");
		mkdirSync(dir);
		writeFileSync(join(dir, "mine.env"), "X=1\n");
		const result = runWrapper({ LIB_UNIFI_RECORDER_ENV: "mine.env" }, [], dir);
		expect(result.status).toBe(0);
		expect(result.stdout.trim()).toBe(`STUB-NODE [--env-file=${join(dir, "mine.env")}] [tests/recorder.mjs] [--site] [default]`);
		const missing = runWrapper({ LIB_UNIFI_RECORDER_ENV: "absent.env" }, [], dir);
		expect(missing.status).toBe(1);
		expect(missing.stderr).toContain("absent.env");
	});
});

describe("scripts/record.sh: the env file is the only source (review M-2) and INIT_CWD (review S-1)", () => {
	test("exported BASE_URL, UNIFI_USERNAME, PASSWORD, API_KEY, SITE and OUT_DIR from the shell never reach node", () => {
		const envFile = join(scratch, "recorder.env");
		writeFileSync(envFile, "X=1\n");
		// A stub that dumps its environment instead of the arguments.
		writeFileSync(join(binDir, "node"), '#!/bin/sh\nprintf "STUB-ENV\\n"\nenv\n');
		chmodSync(join(binDir, "node"), 0o755);
		const decoys = {
			BASE_URL: "https://203.0.113.9",
			UNIFI_USERNAME: "decoy-user",
			PASSWORD: "decoy-password",
			API_KEY: "decoy-key",
			SITE: "decoy-site",
			OUT_DIR: "decoy-out"
		};
		const result = runWrapper({ LIB_UNIFI_RECORDER_ENV: envFile, ...decoys });
		expect(result.status).toBe(0);
		expect(result.stdout).toContain("STUB-ENV");
		for (const [name, value] of Object.entries(decoys)) {
			expect(result.stdout.includes(`${name}=`), name).toBe(false);
			expect(result.stdout.includes(value), value).toBe(false);
		}
		// What node is handed is still the env file's path and the repo's own variables.
		expect(result.stdout).toContain(`LIB_UNIFI_RECORDER_ENV=${envFile}`);
	});

	test("a relative LIB_UNIFI_RECORDER_ENV is resolved against INIT_CWD (npm runs scripts from the repo root)", () => {
		const dir = join(scratch, "where-npm-was-run");
		mkdirSync(dir);
		writeFileSync(join(dir, "mine.env"), "X=1\n");
		// cwd is the repo root, as under `npm run`; INIT_CWD names where the command was typed.
		const result = runWrapper({ LIB_UNIFI_RECORDER_ENV: "mine.env", INIT_CWD: dir });
		expect(result.status).toBe(0);
		expect(result.stdout.trim()).toBe(`STUB-NODE [--env-file=${join(dir, "mine.env")}] [tests/recorder.mjs] [--site] [default]`);
		const missing = runWrapper({ LIB_UNIFI_RECORDER_ENV: "absent.env", INIT_CWD: dir });
		expect(missing.status).toBe(1);
		expect(missing.stderr).toContain(join(dir, "absent.env"));
	});
});
