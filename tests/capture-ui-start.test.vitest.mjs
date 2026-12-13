/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui-start.test.vitest.mjs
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
 * @fileoverview The capture tool's start, without a browser (DESIGN-70, start 1-4 and the proof's exit): the env file is read with
 * `util.parseEnv` and a name the tool does not know stops it; the temp folder must sit on a memory file system; the pin is read by
 * handshake only when missing (exit 2) and refused when the handshake does not confirm it (exit 3); a failed proof is exit 4 with
 * no login to the console. No browser needed; the fake console stands in for the console. All planted values are documentation
 * values (RFC 2606 / 5737 / 3849 / 7042).
 */

import { describe, expect, test, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeCert } from "./helpers/tls-cert.mjs";
import { startFakeConsole } from "./helpers/capture-console-fake.mjs";
import { readEnvData, makeTempFolder, resolvePins, runCapture, EXIT } from "./capture-ui/run.mjs";

// The proof-failure case mocks the proof itself: a failed proof is exit 4 with no login to the console.
vi.mock("./capture-ui/proof.mjs", () => ({
	runProof: async () => ({ ok: false, failures: ["planted failure: the block did not hold"], webrtc: "absent" })
}));

const CREDENTIALS = { username: "planted-login-user", password: "planted-password-0001" };

describe("the env file", () => {
	test("a name the tool does not know stops the run, and the login never lands in the environment", () => {
		const dir = mkdtempSync(join(tmpdir(), "capture-env-"));
		try {
			const file = join(dir, "recorder.env");
			writeFileSync(file, "BASE_URL=https://controller.example\nUNIFI_USERNAME=u\nPASSWORD=p\nPLANTED_NAME=x\n");
			const { error } = readEnvData({ envFile: file });
			expect(error).toMatch(/does not know/);
			// The known names read fine.
			writeFileSync(file, "BASE_URL=https://controller.example\nUNIFI_USERNAME=u\nPASSWORD=p\nUNIFI_SPKI_PIN=sha256/AAAA\n");
			const ok = readEnvData({ envFile: file });
			expect(ok.error).toBeUndefined();
			expect(ok.env.PASSWORD).toBe("p");
			expect(process.env.PASSWORD).toBeUndefined();
			// A file that is not there is not found, and is said so.
			expect(readEnvData({ envFile: join(dir, "no-such.env") }).error).toMatch(/not found/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("the temp folder", () => {
	test("it must sit on a memory file system", () => {
		const ok = makeTempFolder();
		expect(ok.error).toBeUndefined();
		expect(ok.path).toMatch(/lib-unifi-capture-/);
		rmSync(ok.path, { recursive: true, force: true });
		// A folder on a disk is refused.
		const disk = mkdtempSync(join(tmpdir(), "capture-disk-"));
		try {
			const before = process.env.XDG_RUNTIME_DIR;
			process.env.XDG_RUNTIME_DIR = disk;
			try {
				const refused = makeTempFolder();
				expect(refused.error).toMatch(/memory file system/);
			} finally {
				if (before === undefined) delete process.env.XDG_RUNTIME_DIR;
				else process.env.XDG_RUNTIME_DIR = before;
			}
		} finally {
			rmSync(disk, { recursive: true, force: true });
		}
	});
});

describe("the pin", () => {
	test("missing: read by handshake only, printed, exit 2; wrong: exit 3", async () => {
		const cert = makeCert({ cn: "controller.example", sans: ["controller.example", "127.0.0.1"] });
		const fake = await startFakeConsole({ cert, answers: {} });
		try {
			const missing = await resolvePins({ baseUrl: fake.url });
			expect(missing.code).toBe(EXIT.pinMissing);
			expect(missing.printed.join("\n")).toContain(`UNIFI_SPKI_PIN=${cert.pin}`);
			const wrongPin = `sha256/${Buffer.from(new Uint8Array(32).fill(1)).toString("base64")}`;
			const wrong = await resolvePins({ pinText: wrongPin, baseUrl: fake.url });
			expect(wrong.code).toBe(EXIT.pinWrong);
			const right = await resolvePins({ pinText: cert.pin, baseUrl: fake.url });
			expect(right.pins).toEqual([cert.pin]);
		} finally {
			await fake.close();
		}
	});
});

describe("a failed proof", () => {
	test("the run stops with exit 4, and no login reaches the console", async () => {
		const cert = makeCert({ cn: "controller.example", sans: ["controller.example", "127.0.0.1"] });
		const fake = await startFakeConsole({ cert, answers: {} });
		const envFile = join(mkdtempSync(join(tmpdir(), "capture-run-")), "recorder.env");
		writeFileSync(
			envFile,
			`BASE_URL=${fake.url}\nUNIFI_USERNAME=${CREDENTIALS.username}\nPASSWORD=${CREDENTIALS.password}\nUNIFI_SPKI_PIN=${cert.pin}\n`
		);
		const proof = await import("./capture-ui/proof.mjs");
		const spy = vi.spyOn(proof, "runProof").mockResolvedValue({ ok: false, failures: ["planted failure: the block did not hold"] });
		try {
			const lines = [];
			const code = await runCapture({
				argv: ["--discover"],
				envFile,
				outRoot: mkdtempSync(join(tmpdir(), "capture-out-")),
				io: { log: (line) => lines.push(String(line)), error: (line) => lines.push(String(line)) }
			});
			expect(code, lines.join("\n")).toBe(EXIT.block);
			// No login reached the console: the fake saw nothing.
			expect(fake.requests).toEqual([]);
		} finally {
			spy.mockRestore();
			await fake.close();
			rmSync(envFile, { recursive: true, force: true });
		}
	});
});

describe("the argument check", () => {
	test("anything but --discover is refused, and the temp folder helper is exported", async () => {
		const lines = [];
		const code = await runCapture({ argv: ["--something"], io: { log: (l) => lines.push(l), error: (l) => lines.push(l) } });
		expect(code).toBe(EXIT.setup);
		expect(lines.join("\n")).toMatch(/usage/);
	});
});
