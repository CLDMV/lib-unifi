/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/record-wrapper-pin.test.vitest.mjs
 *	@Date: 2026-12-09T23:12:00-08:00 (1796886720)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T23:12:00-08:00 (1796886720)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview `scripts/record.sh` and `UNIFI_SPKI_PIN` (CLDMV/lib-unifi#29): the pin comes from the recorder env file only, so
 * a value exported in the shell can never replace it. Same harness as record-wrapper.test.vitest.mjs: `node` is a stub on PATH
 * that prints its environment, and the env file is a throwaway under the gitignored `tmp/`.
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "scripts", "record.sh");

let scratch;
let binDir;
beforeEach(() => {
	mkdirSync(join(root, "tmp"), { recursive: true });
	scratch = mkdtempSync(join(root, "tmp", "record-wrapper-pin-"));
	binDir = join(scratch, "bin");
	mkdirSync(binDir);
	writeFileSync(join(binDir, "node"), '#!/bin/sh\nprintf "STUB-ENV\\n"\nenv\n');
	chmodSync(join(binDir, "node"), 0o755);
});
afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

describe("scripts/record.sh and UNIFI_SPKI_PIN", () => {
	test("a UNIFI_SPKI_PIN exported in the shell never reaches node, so the env file's pin is the only one", () => {
		const envFile = join(scratch, "recorder.env");
		writeFileSync(envFile, "X=1\n");
		const decoy = "sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
		const result = spawnSync("sh", [script], {
			cwd: root,
			encoding: "utf8",
			env: { PATH: `${binDir}:${process.env.PATH}`, HOME: scratch, LIB_UNIFI_RECORDER_ENV: envFile, UNIFI_SPKI_PIN: decoy }
		});
		expect(result.status).toBe(0);
		expect(result.stdout).toContain("STUB-ENV");
		expect(result.stdout.includes("UNIFI_SPKI_PIN="), "UNIFI_SPKI_PIN").toBe(false);
		expect(result.stdout.includes(decoy), "decoy").toBe(false);
	});
});
