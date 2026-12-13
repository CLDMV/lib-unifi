/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/recorder-protect-cli.test.vitest.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T16:57:51-08:00 (1797123471)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The Protect-only mode's command line (CLDMV/lib-unifi#69): `--protect` runs the mode, the pin is required (no
 * `--insecure-skip-pin` for it, and a run without a pin only prints the key the console presents and exits 2, sending nothing). The
 * CLI runs as a child process against loopback TLS servers only (tests/helpers/tls-server.mjs); nothing here reaches a real
 * controller.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { spawn } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { makeCert } from "./helpers/tls-cert.mjs";
import { startTlsServer } from "./helpers/tls-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "tests", "recorder.mjs");
const PASSWORD = "example-password-0001";

let own;
let scratch;
const servers = [];

beforeAll(() => {
	own = makeCert({ cn: "controller.example", sans: ["controller.example", "127.0.0.1"] });
});

beforeEach(() => {
	mkdirSync(join(root, "tmp"), { recursive: true });
	scratch = mkdtempSync(join(root, "tmp", "recorder-protect-cli-"));
});

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => server.close()));
	rmSync(scratch, { recursive: true, force: true });
});

/** A loopback console: logs in, answers every read with an empty collection. */
async function serve() {
	const server = await startTlsServer({
		cert: own.cert,
		key: own.key,
		handler: (req, res) => {
			res.setHeader("content-type", "application/json");
			if (req.url === "/api/auth/login") {
				res.setHeader("set-cookie", "TOKEN=example-session-0001; path=/");
				res.setHeader("x-csrf-token", "example-csrf-0001");
			}
			res.end(JSON.stringify({ meta: { rc: "ok" }, data: [] }));
		}
	});
	servers.push(server);
	return server;
}

/** Runs the recorder CLI as a child process with a clean environment. */
function runCli(server, { env = {}, args = [] } = {}) {
	return new Promise((resolveRun, rejectRun) => {
		const child = spawn(process.execPath, [script, ...args], {
			cwd: root,
			env: {
				PATH: process.env.PATH,
				HOME: scratch,
				BASE_URL: server.url,
				UNIFI_USERNAME: "example-user",
				PASSWORD,
				OUT_DIR: join(scratch, "out"),
				...env
			},
			timeout: 30000
		});
		let output = "";
		child.stdout.on("data", (chunk) => (output += chunk));
		child.stderr.on("data", (chunk) => (output += chunk));
		child.once("error", rejectRun);
		child.once("close", (code) => resolveRun({ code, output }));
	});
}

describe("--protect on the command line", () => {
	test("records with a matching pin: the reads go out, index.json says the mode", async () => {
		const server = await serve();
		const { code, output } = await runCli(server, { env: { UNIFI_SPKI_PIN: own.pin }, args: ["--protect"] });
		expect(code, output).toBe(0);
		expect(output).not.toMatch(/WARNING/);
		// The without-login asks go first; the login is the tenth request, the session asks follow it.
		expect(server.stats.requests[9]).toMatchObject({ method: "POST", path: "/api/auth/login" });
		expect(server.stats.requests.slice(0, 9).every((request) => request.method === "GET")).toBe(true);
		expect(server.stats.requests.slice(10).every((request) => request.method === "GET")).toBe(true);
		// The budget: at most 12 requests after the login.
		expect(server.stats.requests.length).toBeLessThanOrEqual(9 + 1 + 12);
		const index = JSON.parse(readFileSync(join(scratch, "out", "index.json"), "utf8"));
		expect(index.mode).toBe("protect-only");
		expect(index.networkVersion).toBe("unknown");
		expect(index.role).toBe("unknown");
		expect(index.files).toEqual(["index.json"]);
		expect(index.login).toEqual({ sessionCookie: true, tokenInBody: false });
		expect(output).not.toContain("127.0.0.1");
	});

	test("the pin is required: --insecure-skip-pin is refused before any connection", async () => {
		const server = await serve();
		const { code, output } = await runCli(server, { args: ["--protect", "--insecure-skip-pin"] });
		expect(code).toBe(1);
		expect(output).toContain("--protect needs the pin: --insecure-skip-pin is not available in this mode");
		expect(server.stats.connections).toBe(0);
	});

	test("no pin: the key is printed and nothing is sent (exit 2)", async () => {
		const server = await serve();
		const { code, output } = await runCli(server, { args: ["--protect"] });
		expect(code).toBe(2);
		expect(output).toContain(own.pin);
		expect(output).toContain(new X509Certificate(own.cert).fingerprint256);
		expect(server.stats.requests).toHaveLength(0);
		expect(server.stats.bytes).toBe(0);
	});
});
