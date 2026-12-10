/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/recorder-pin.test.vitest.mjs
 *	@Date: 2026-12-09T23:10:00-08:00 (1796886600)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T23:10:00-08:00 (1796886600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The recorder's TLS trust (CLDMV/lib-unifi#29): `UNIFI_SPKI_PIN` pins the connection, a run with no pin only
 * prints the key the console presents and exits 2, a wrong pin exits 3 before any credential is sent, and `--insecure-skip-pin`
 * is a command-line flag that never touches the process-wide TLS settings. The CLI runs as a child process against loopback TLS
 * servers only (tests/helpers/tls-server.mjs); nothing here reaches a real controller.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { spawn } from "node:child_process";
import { X509Certificate } from "node:crypto";
import https from "node:https";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { makeCert } from "./helpers/tls-cert.mjs";
import { startTlsServer } from "./helpers/tls-server.mjs";
import * as recorder from "./recorder.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "tests", "recorder.mjs");
const PASSWORD = "example-password-0001";

let own;
let other;
let scratch;
const servers = [];

beforeAll(() => {
	own = makeCert({ cn: "controller.example", sans: ["controller.example", "127.0.0.1"] });
	other = makeCert({ cn: "other.example", sans: ["other.example", "127.0.0.1"] });
});

beforeEach(() => {
	mkdirSync(join(root, "tmp"), { recursive: true });
	scratch = mkdtempSync(join(root, "tmp", "recorder-pin-"));
});

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => server.close()));
	rmSync(scratch, { recursive: true, force: true });
});

/** A loopback console: logs in, answers every read with an empty collection. */
async function serve(cert = own) {
	const server = await startTlsServer({
		cert: cert.cert,
		key: cert.key,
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

/**
 * Runs the recorder CLI as a child process with a clean environment (no inherited TLS settings, no env file).
 * @param {{ url: string }} server
 * @param {{ env?: Record<string, string>, args?: string[] }} [options]
 * @returns {Promise<{ code: number|null, output: string }>} stdout and stderr together
 */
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

describe("no pin: print the key, send nothing", () => {
	test("prints the observed pin, the certificate fingerprint and the line to add, exits 2, no HTTP request", async () => {
		const server = await serve();
		const { code, output } = await runCli(server);
		expect(code).toBe(2);
		expect(output).toContain(own.pin);
		expect(output).toContain(new X509Certificate(own.cert).fingerprint256);
		expect(output).toContain(`UNIFI_SPKI_PIN=${own.pin}`);
		expect(output).toMatch(/out of band|out-of-band/i);
		expect(server.stats.requests).toHaveLength(0);
		expect(server.stats.bytes).toBe(0);
		expect(existsSync(join(scratch, "out"))).toBe(false);
	});

	test("never prints the host, the port or a credential", async () => {
		const server = await serve();
		const { output } = await runCli(server);
		expect(output).not.toContain("127.0.0.1");
		expect(output).not.toContain(String(server.port));
		expect(output).not.toContain(PASSWORD);
		expect(output).not.toContain("example-user");
	});

	test("looks at the pin before the credentials: missing credentials still print the pin and exit 2", async () => {
		const server = await serve();
		const { code, output } = await runCli(server, { env: { UNIFI_USERNAME: "", PASSWORD: "" } });
		expect(code).toBe(2);
		expect(output).toContain(`UNIFI_SPKI_PIN=${own.pin}`);
		expect(server.stats.requests).toHaveLength(0);
	});

	test("an empty UNIFI_SPKI_PIN counts as no pin", async () => {
		const server = await serve();
		const { code, output } = await runCli(server, { env: { UNIFI_SPKI_PIN: "  " } });
		expect(code).toBe(2);
		expect(output).toContain(`UNIFI_SPKI_PIN=${own.pin}`);
		expect(server.stats.requests).toHaveLength(0);
	});
});

describe("a pin: the reads go through the pinned fetch", () => {
	test("a matching pin records normally", async () => {
		const server = await serve();
		const { code, output } = await runCli(server, { env: { UNIFI_SPKI_PIN: own.pin } });
		expect(code, output).toBe(0);
		expect(server.stats.requests[0]).toMatchObject({ method: "POST", path: "/api/auth/login" });
		expect(server.stats.requests.length).toBeGreaterThan(1);
		expect(server.stats.requests.slice(1).every((request) => request.method === "GET")).toBe(true);
		const index = JSON.parse(readFileSync(join(scratch, "out", "index.json"), "utf8"));
		expect(index.reads.some((read) => read.status === "recorded")).toBe(true);
		expect(output).not.toContain("127.0.0.1");
	});

	test("a comma-separated list: any one pin accepts", async () => {
		const server = await serve();
		const { code, output } = await runCli(server, { env: { UNIFI_SPKI_PIN: `${other.pin}, ${own.pin}` } });
		expect(code, output).toBe(0);
		expect(server.stats.requests[0]).toMatchObject({ method: "POST", path: "/api/auth/login" });
	});

	test("a wrong pin exits 3, names the observed pin and not the host, and the server saw no request and no bytes", async () => {
		const server = await serve();
		const { code, output } = await runCli(server, { env: { UNIFI_SPKI_PIN: other.pin } });
		expect(code).toBe(3);
		expect(output).toContain(own.pin);
		expect(output.trim().split("\n")).toHaveLength(1);
		expect(output).not.toContain("127.0.0.1");
		expect(output).not.toContain(String(server.port));
		expect(output).not.toContain(PASSWORD);
		expect(server.stats.requests).toHaveLength(0);
		expect(server.stats.bytes).toBe(0);
	});

	test("a malformed pin is refused before any connection (exit 1, the value is not echoed)", async () => {
		const server = await serve();
		const { code, output } = await runCli(server, { env: { UNIFI_SPKI_PIN: "not-a-pin-value" } });
		expect(code).toBe(1);
		expect(output).not.toContain("not-a-pin-value");
		expect(server.stats.connections).toBe(0);
	});
});

describe("--insecure-skip-pin", () => {
	test("records with a warning on every run; no pin needed", async () => {
		const server = await serve();
		const { code, output } = await runCli(server, { args: ["--insecure-skip-pin"] });
		expect(code, output).toBe(0);
		expect(output).toMatch(/WARNING/);
		expect(output).toContain("--insecure-skip-pin");
		expect(server.stats.requests[0]).toMatchObject({ method: "POST", path: "/api/auth/login" });
		expect(output).not.toContain("127.0.0.1");
	});

	test("takes only the command-line flag: environment spellings are ignored (no pin still exits 2, a wrong pin still exits 3)", async () => {
		const spellings = {
			RECORDER_INSECURE: "1",
			INSECURE: "1",
			INSECURE_SKIP_PIN: "1",
			UNIFI_INSECURE_SKIP_PIN: "1",
			UNIFI_INSECURE: "true"
		};
		const server = await serve();
		const none = await runCli(server, { env: spellings });
		expect(none.code).toBe(2);
		const wrong = await runCli(server, { env: { ...spellings, UNIFI_SPKI_PIN: other.pin } });
		expect(wrong.code).toBe(3);
		expect(server.stats.requests).toHaveLength(0);
	});
});

describe("createFetch(env, options)", () => {
	test("with a pin it is the pinned fetch: the matching key is served, another key is a TlsPinError", async () => {
		const server = await serve();
		const good = recorder.createFetch({ UNIFI_SPKI_PIN: own.pin });
		expect(good).not.toBe(globalThis.fetch);
		const res = await good(`${server.url}/probe`);
		expect(res.status).toBe(200);
		good.close();
		const bad = recorder.createFetch({ UNIFI_SPKI_PIN: other.pin });
		await expect(bad(`${server.url}/probe`)).rejects.toMatchObject({ name: "TlsPinError", code: "TLS_PIN_MISMATCH", observedPin: own.pin });
		bad.close();
		expect(server.stats.requests.map((request) => request.path)).toEqual(["/probe"]);
	});

	test("insecure mode trusts the one connection and leaves the process alone: the global fetch still refuses, NODE_TLS_REJECT_UNAUTHORIZED is unset", async () => {
		const server = await serve();
		expect(process.env.NODE_TLS_REJECT_UNAUTHORIZED).toBeUndefined();
		const insecure = recorder.createFetch({}, { insecure: true });
		const res = await insecure(`${server.url}/probe`);
		expect(res.status).toBe(200);
		insecure.close();
		await expect(globalThis.fetch(`${server.url}/probe`)).rejects.toThrow();
		expect(process.env.NODE_TLS_REJECT_UNAUTHORIZED).toBeUndefined();
	});
});

describe("nothing sets NODE_TLS_REJECT_UNAUTHORIZED", () => {
	test("neither the recorder nor its wrapper mentions it", () => {
		for (const file of [join(root, "tests", "recorder.mjs"), join(root, "scripts", "record.sh")]) {
			expect(readFileSync(file, "utf8").includes("NODE_TLS_REJECT_UNAUTHORIZED"), file).toBe(false);
		}
	});
});

describe("refused combinations and arguments (nothing is sent)", () => {
	test("--insecure-skip-pin together with UNIFI_SPKI_PIN exits 1 before any connection", async () => {
		const server = await serve();
		const { code, output } = await runCli(server, { args: ["--insecure-skip-pin"], env: { UNIFI_SPKI_PIN: own.pin } });
		expect(code).toBe(1);
		expect(output).toContain("--insecure-skip-pin and UNIFI_SPKI_PIN are both set; remove one");
		expect(server.stats.connections).toBe(0);
	});

	test.each([["--insecure-skip-pin=1"], ["--insecure-skip-pinn"], ["--nonsense"]])(
		"an unknown or malformed option (%s) exits 1 before any connection",
		async (flag) => {
			const server = await serve();
			const { code, output } = await runCli(server, { args: [flag] });
			expect(code).toBe(1);
			expect(output).toContain("unknown or malformed argument");
			expect(output).not.toContain(PASSWORD);
			expect(server.stats.connections).toBe(0);
		}
	);

	test("the flag used as the value of --site is refused, not taken as the flag", async () => {
		const server = await serve();
		const { code } = await runCli(server, { args: ["--site", "--insecure-skip-pin"] });
		expect(code).toBe(1);
		expect(server.stats.connections).toBe(0);
	});

	test("the known options still work together", async () => {
		const server = await serve();
		const { code, output } = await runCli(server, { args: ["--site", "example-site", "--insecure-skip-pin"] });
		expect(code, output).toBe(0);
	});
});

describe("an unknown option is echoed only when it is plainly an option name", () => {
	test("a host-shaped option is reported as (unknown option) and never echoed", async () => {
		const server = await serve();
		const { code, output } = await runCli(server, { args: ["--console-host.home.arpa"] });
		expect(code).toBe(1);
		expect(output).toContain("unknown or malformed argument: (unknown option)");
		expect(output).not.toContain("console-host");
		expect(server.stats.connections).toBe(0);
	});

	test("a plain option name is echoed", async () => {
		const server = await serve();
		const { output } = await runCli(server, { args: ["--nonsense"] });
		expect(output).toContain("unknown or malformed argument: --nonsense");
	});
});

describe("a pin error that is not a mismatch does not claim one", () => {
	test("an http:// BASE_URL with a pin: TLS check failed with the code, exit 1, nothing sent", async () => {
		const server = await serve();
		const { code, output } = await runCli(server, { env: { UNIFI_SPKI_PIN: own.pin, BASE_URL: server.url.replace("https:", "http:") } });
		expect(code).toBe(1);
		expect(output).toContain("TLS check failed (TLS_PIN_NOT_HTTPS); the run stopped");
		expect(output).not.toContain("mismatch");
		expect(server.stats.connections).toBe(0);
	});

	test("an http:// BASE_URL with --insecure-skip-pin: the same line, not a mismatch", async () => {
		const server = await serve();
		const { code, output } = await runCli(server, {
			args: ["--insecure-skip-pin"],
			env: { BASE_URL: server.url.replace("https:", "http:") }
		});
		expect(code).toBe(1);
		expect(output).toContain("TLS check failed (TLS_PIN_NOT_HTTPS); the run stopped");
		expect(output).not.toContain("mismatch");
		expect(server.stats.connections).toBe(0);
	});
});

describe("a key change in the middle of a run", () => {
	test("a mismatch on the first official read exits 3 and index.json says the run was stopped there", async () => {
		const requests = [];
		const server = https.createServer({ cert: own.cert, key: own.key }, (req, res) => {
			requests.push(req.url);
			res.setHeader("connection", "close");
			res.setHeader("content-type", "application/json");
			if (req.url === "/api/auth/login") res.setHeader("x-csrf-token", "example-csrf-0001");
			res.end(JSON.stringify({ meta: { rc: "ok" }, data: [] }));
			// The console's key changes after the official info answer; the next connection presents the other key.
			if (req.url.endsWith("/integration/v1/info")) server.setSecureContext({ cert: other.cert, key: other.key });
		});
		server.on("tlsClientError", () => {});
		await new Promise((done) => server.listen(0, "127.0.0.1", done));
		try {
			const url = `https://127.0.0.1:${server.address().port}`;
			const { code, output } = await runCli({ url }, { env: { UNIFI_SPKI_PIN: own.pin, API_KEY: "example-api-key-0001" } });
			expect(code, output).toBe(3);
			expect(output).toContain(other.pin);
			expect(requests.at(-1)).toMatch(/\/integration\/v1\/info$/);
			const index = JSON.parse(readFileSync(join(scratch, "out", "index.json"), "utf8"));
			expect(index.reads.at(-1)).toMatchObject({ name: "official-sites", status: "stopped", reason: "tls pin" });
		} finally {
			server.closeAllConnections();
			await new Promise((done) => server.close(done));
		}
	});
});
