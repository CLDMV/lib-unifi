/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/recorder-address.test.vitest.mjs
 *	@Date: 2026-12-23T00:00:00-08:00 (1798012800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1798012800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The recorder builds the console's address itself from what was entered: the scheme, the host and the port, in both
 * modes. Everything else in the value is dropped. A terminal is shown the address before anything is sent.
 * Documentation names and addresses only.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { makeCert } from "./helpers/tls-cert.mjs";
import { startTlsServer } from "./helpers/tls-server.mjs";
import * as recorder from "./recorder.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "tests", "recorder.mjs");

const REFUSED = "BASE_URL is not a valid http(s) URL (expected https://host[:port])";
const CREDENTIALS = { username: "example-user", password: "example-password-0001" };
/** A value carrying something in every part the address drops. */
const FULL = "https://planted-user:planted-pass@10.0.0.5:8443/planted-path?k=planted-query#planted-frag";
const SHOWN = "recorder: the console address is https://10.0.0.5:8443\n";
const MODES = [
	["the normal mode", "record"],
	["--protect", "recordProtectOnly"]
];

let scratch;
beforeEach(() => {
	mkdirSync(join(root, "tmp"), { recursive: true });
	scratch = mkdtempSync(join(root, "tmp", "recorder-address-"));
});
afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

/** Every file written under a directory, as one text. */
const written = (dir) =>
	readdirSync(dir)
		.map((name) => `${name}\n${readFileSync(join(dir, name), "utf8")}`)
		.join("\n");

/**
 * Runs one mode against a console that answers everything with an empty envelope.
 * @param {"record"|"recordProtectOnly"} mode
 * @param {{ baseUrl: string, isTTY?: boolean }} options
 * @returns {Promise<{ events: [string, string][], sent: { url: string, init: object }[], logs: string[], files: string }>}
 */
async function run(mode, { baseUrl, isTTY = true }) {
	const events = [];
	const sent = [];
	const logs = [];
	const outDir = join(scratch, "out");
	await recorder[mode]({
		fetch: async (url, init = {}) => {
			events.push(["sent", String(url)]);
			sent.push({ url: String(url), init });
			return new Response(JSON.stringify({ meta: { rc: "ok" }, data: [] }), {
				status: 200,
				headers: { "content-type": "application/json", "x-csrf-token": "example-csrf-0001" }
			});
		},
		baseUrl,
		credentials: { ...CREDENTIALS },
		outDir,
		log: (line) => logs.push(String(line)),
		terminal: { isTTY, write: (text) => events.push(["shown", text]) }
	});
	return { events, sent, logs, files: written(outDir) };
}

describe("what may be entered", () => {
	test.each([
		["unifi.example.com", "https://unifi.example.com"],
		["unifi.example.com:8443", "https://unifi.example.com:8443"],
		["10.0.0.5", "https://10.0.0.5"],
		["10.0.0.5:8443", "https://10.0.0.5:8443"],
		["[2001:db8::5]", "https://[2001:db8::5]"],
		["[2001:db8::5]:8443", "https://[2001:db8::5]:8443"],
		["localhost", "https://localhost"],
		["localhost:8443", "https://localhost:8443"],
		["https://unifi", "https://unifi"],
		["https://unifi:8443", "https://unifi:8443"],
		["http://10.0.0.5", "http://10.0.0.5"],
		["HTTPS://Unifi.Example.COM:443/", "https://unifi.example.com"],
		[" unifi.example.com\n", "https://unifi.example.com"],
		["https://unifi.exa\tmple.com", "https://unifi.example.com"],
		["https://10.0.0.5@evil.example", "https://evil.example"],
		["10.0.0.5@evil.example", "https://evil.example"],
		["https://unifi.example.com\\@evil.example", "https://unifi.example.com"],
		["bücher.example.com", "https://xn--bcher-kva.example.com"],
		["//unifi.example.com", "https://unifi.example.com"]
	])("%j is read as %s", (value, address) => {
		expect(recorder.consoleAddress(value)).toBe(address);
	});

	test.each([
		"",
		"   ",
		"https",
		"https:",
		"https://",
		"https:/10.0.0.5",
		"ftp://unifi.example.com",
		"ftp:unifi.example.com",
		"unifi",
		"unifi:8443",
		"unifi.",
		"unifi.\u00ad",
		".unifi",
		"12345",
		"2001:db8::5",
		"unifi.example.com:99999",
		"unifi.example.com:abc",
		"unifi.example.com:0",
		"https://https://unifi.example.com"
	])("%j is refused with the fixed message", (value) => {
		expect(() => recorder.consoleAddress(value)).toThrow(new Error(REFUSED));
	});
});

describe.each(MODES)("%s", (_title, mode) => {
	test.each([["unifi"], ["unifi:8443"]])("a single word (%s) is refused: nothing is sent or shown", async (baseUrl) => {
		const events = [];
		const error = await recorder[mode]({
			fetch: async (url) => events.push(["sent", String(url)]),
			baseUrl,
			credentials: { ...CREDENTIALS },
			outDir: join(scratch, "out"),
			log: (line) => events.push(["logged", line]),
			terminal: { isTTY: true, write: (text) => events.push(["shown", text]) }
		}).catch((caught) => caught);
		expect(error.message).toBe(REFUSED);
		expect(events).toEqual([]);
	});

	test("a terminal is shown the address once, before anything is sent", async () => {
		const { events, sent } = await run(mode, { baseUrl: FULL });
		expect(sent.length).toBeGreaterThan(1);
		expect(events[0]).toEqual(["shown", SHOWN]);
		expect(events.filter(([kind]) => kind === "shown")).toHaveLength(1);
	});

	test.each([
		["https://10.0.0.5@evil.example", "https://evil.example"],
		["https://unifi.example.com\\@evil.example", "https://unifi.example.com"],
		["https://unifi.exa\tmple.com", "https://unifi.example.com"],
		["bücher.example.com", "https://xn--bcher-kva.example.com"]
	])("%j goes where it is shown: %s", async (baseUrl, address) => {
		const { events, sent } = await run(mode, { baseUrl });
		expect(events[0]).toEqual(["shown", `recorder: the console address is ${address}\n`]);
		expect(sent.length).toBeGreaterThan(1);
		for (const { url } of sent) expect(url.startsWith(`${address}/`), url).toBe(true);
	});

	test("without a terminal nothing is shown", async () => {
		const { events, sent } = await run(mode, { baseUrl: FULL, isTTY: false });
		expect(sent.length).toBeGreaterThan(1);
		expect(events.filter(([kind]) => kind === "shown")).toEqual([]);
	});

	test("the dropped parts reach no request, no output and no file, and the address reaches no file or log", async () => {
		const { events, sent, logs, files } = await run(mode, { baseUrl: FULL });
		for (const { url } of sent) expect(url.startsWith("https://10.0.0.5:8443/"), url).toBe(true);
		expect(JSON.stringify([events, sent, logs, files])).not.toContain("planted-");
		expect(JSON.stringify([logs, files])).not.toContain("10.0.0.5");
	});
});

describe("on the command line, with stderr not a terminal", () => {
	let own;
	let server;
	beforeAll(async () => {
		own = makeCert({ cn: "controller.example", sans: ["controller.example", "127.0.0.1"] });
		server = await startTlsServer({
			cert: own.cert,
			key: own.key,
			handler: (req, res) => {
				res.setHeader("content-type", "application/json");
				res.setHeader("x-csrf-token", "example-csrf-0001");
				res.end(JSON.stringify({ meta: { rc: "ok" }, data: [] }));
			}
		});
	});
	afterAll(async () => {
		await server.close();
	});

	/** Runs the recorder as a child process with a clean environment. */
	const runCli = (env = {}, args = []) =>
		new Promise((resolveRun, rejectRun) => {
			const child = spawn(process.execPath, [script, ...args], {
				cwd: root,
				env: {
					PATH: process.env.PATH,
					HOME: scratch,
					UNIFI_USERNAME: CREDENTIALS.username,
					PASSWORD: CREDENTIALS.password,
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

	const bare = () => `127.0.0.1:${new URL(server.url).port}`;

	test.each([
		["the normal mode", []],
		["--protect", ["--protect"]]
	])("%s runs on an address without a scheme and prints no address", async (_title, args) => {
		const { code, output } = await runCli({ BASE_URL: bare(), UNIFI_SPKI_PIN: own.pin }, args);
		expect(code, output).toBe(0);
		expect(output).not.toContain("console address");
		expect(output).not.toContain("127.0.0.1");
	});

	test("the pin read takes the built address, not what was entered", async () => {
		const { code, output } = await runCli({ BASE_URL: `${server.url}/planted-path` });
		expect(code, output).toBe(2);
		expect(output).toContain(own.pin);
		expect(output).not.toContain("127.0.0.1");
	});

	test("the pin read shows a terminal the address before it connects", async () => {
		const before = server.stats.connections;
		const shown = [];
		const code = await recorder.printObservedPin(server.url, {
			isTTY: true,
			write: (text) => shown.push([text, server.stats.connections])
		});
		expect(code).toBe(2);
		expect(shown).toEqual([[`recorder: the console address is ${server.url}\n`, before]]);
	});

	test("a single word is refused before the pin read, and is not printed", async () => {
		const { code, output } = await runCli({ BASE_URL: "planted-word" });
		expect(code).toBe(1);
		expect(output.trim()).toBe(REFUSED);
	});

	test("the usage text says what BASE_URL may be", async () => {
		const { code, output } = await runCli();
		expect(code).toBe(1);
		expect(output).toContain("anything after the host is dropped");
	});
});
