/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/recorder-pin-stop.test.vitest.mjs
 *	@Date: 2026-12-09T23:40:00-08:00 (1796888400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T23:40:00-08:00 (1796888400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A TLS pin failure in the middle of a recorder run (CLDMV/lib-unifi#29): the key changed after the login. It must
 * end the run, not be listed in index.json as one more failed read while the remaining reads go on. The fetch is a mock; no
 * network is reached.
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TlsPinError } from "../src/lib/errors.mjs";
import { record } from "./recorder.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
let scratch;
beforeEach(() => {
	mkdirSync(join(root, "tmp"), { recursive: true });
	scratch = mkdtempSync(join(root, "tmp", "recorder-pin-stop-"));
});
afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

describe("a pin failure during the reads", () => {
	test("ends the run with the TlsPinError after the login and the first read; index.json is still written", async () => {
		const urls = [];
		const send = async (url) => {
			urls.push(url);
			if (urls.length === 1) return new Response("{}", { status: 200, headers: { "x-csrf-token": "example-csrf-0001" } });
			throw new TlsPinError("TLS_PIN_MISMATCH", "mismatch", { observedPin: "sha256/example" });
		};
		const outDir = join(scratch, "out");
		await expect(
			record({
				fetch: send,
				baseUrl: "https://192.0.2.1",
				credentials: { username: "example-user", password: "example-password-0001" },
				outDir,
				log() {}
			})
		).rejects.toMatchObject({ name: "TlsPinError", code: "TLS_PIN_MISMATCH" });
		expect(urls).toHaveLength(2);
		const index = JSON.parse(readFileSync(join(outDir, "index.json"), "utf8"));
		expect(index.reads).toHaveLength(1);
		expect(index.reads[0]).toMatchObject({ name: "legacy-sysinfo", status: "stopped", reason: "tls pin" });
	});
});
