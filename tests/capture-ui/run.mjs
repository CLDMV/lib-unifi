/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui/run.mjs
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
 * @fileoverview The capture tool's run (`npm run capture:ui`, DESIGN-70): start, in order — wrapper, login data (the env file read
 * with `util.parseEnv`, never into the environment), the pin (missing: read by handshake, printed, exit 2; wrong: exit 3), the temp
 * folder on a memory file system (mode 700, tmpfs, own user), browser and block, the proof (a failure is exit 4, and no login to
 * the console happened), the one login, the two role reads, then the UI and the steps. It logs out on every way out — done, error,
 * SIGINT, SIGTERM, SIGHUP — and removes the temp folder. One JSON output, mode 600; the numbered keep-list is asked only after the
 * logout, the browser is closed and the temp folder is gone; without a terminal nothing new is written.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, statfsSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";
import inspector from "node:inspector";
import { parseSpkiPinList, parseSpkiPin } from "../../src/lib/tls/pins.mjs";
import { readSpkiPin } from "../../src/lib/tls/read-pin.mjs";
import { openGate } from "./gate.mjs";
import { launchCaptureBrowser, buildContext } from "./browser.mjs";
import { startDeadProxy } from "./listeners.mjs";
import { runProof } from "./proof.mjs";
import { wirePage } from "./page.mjs";
import { STEPS, runStep } from "./clicks.mjs";
import { evaluateRole, roleReport } from "./role.mjs";
import { buildMadeUpRows } from "./mask.mjs";
import { buildOutput, writeOutput, collectNewNames, hasTerminal, askForNames, describeError } from "./output.mjs";

/** The env-file names the tool knows; anything else stops the run. */
const KNOWN_ENV_NAMES = new Set(["BASE_URL", "UNIFI_USERNAME", "PASSWORD", "UNIFI_SPKI_PIN", "API_KEY", "SITE"]);

/** The whole run's time limit. */
const RUN_LIMIT_MS = 10 * 60 * 1000;

/** Exit codes: 1 setup, 2 pin missing, 3 pin wrong, 4 the block did not hold, 5 the run stopped before or during the steps, 0 done. */
export const EXIT = { setup: 1, pinMissing: 2, pinWrong: 3, block: 4, stopped: 5, done: 0 };

/**
 * Reads the env file with `util.parseEnv`: the login is never in `process.env`, and any name the tool does not know stops the run.
 * @param {{ envFile?: string, names?: Set<string> }} options
 * @returns {{ env: Record<string, string>, error?: string }}
 */
export function readEnvData({ envFile, names = KNOWN_ENV_NAMES } = {}) {
	const file = envFile ?? process.env.LIB_UNIFI_RECORDER_ENV ?? `${process.env.HOME ?? ""}/.config/lib-unifi/recorder.env`;
	if (!existsSync(file)) return { env: {}, error: `env file not found: ${file} (create it, or point LIB_UNIFI_RECORDER_ENV at yours)` };
	let parsed;
	try {
		parsed = parseEnv(readFileSync(file, "utf8"));
	} catch {
		return { env: {}, error: `the env file is not NAME=value lines: ${file}` };
	}
	for (const name of Object.keys(parsed)) {
		if (!names.has(name)) return { env: {}, error: `the env file holds a name the capture tool does not know: ${name}` };
	}
	return { env: parsed };
}

/**
 * The temp folder on a memory file system: `$XDG_RUNTIME_DIR/lib-unifi-capture-<hex>`, else `/dev/shm/…`. Mode 700, checked to be
 * tmpfs and owned by this user, else the run stops.
 * @returns {{ path: string, error?: string }}
 */
export function makeTempFolder() {
	const base = process.env.XDG_RUNTIME_DIR ?? "/dev/shm";
	const path = mkdtempSync(join(base, "lib-unifi-capture-"), { mode: 0o700 });
	try {
		// statfsSync reports the file system's magic number: 0x01021994 is tmpfs on Linux.
		if (statfsSync(path).type !== 0x01021994) return { path: "", error: `the temp folder is not on a memory file system: ${path}` };
	} catch {
		return { path: "", error: `the temp folder's file system could not be checked: ${path}` };
	}
	if (typeof process.getuid === "function" && statSync(path).uid !== process.getuid()) {
		return { path: "", error: `the temp folder is not owned by this user: ${path}` };
	}
	return { path };
}

/**
 * The pin: present, it is parsed; missing, the key is read by handshake only and printed with the line to add. A pin the handshake
 * does not confirm is the wrong key.
 * @param {{ pinText?: string, baseUrl: string }} options
 * @returns {{ pins: string[]|null, printed?: string[], error?: string, code?: number }}
 */
export async function resolvePins({ pinText, baseUrl }) {
	let pinStrings = [];
	if (pinText) {
		// One pin, or a comma-separated list, in any spelling the library accepts — the recorder's own rule.
		pinStrings = String(pinText)
			.split(",")
			.map((entry) => entry.trim())
			.filter(Boolean);
		try {
			parseSpkiPinList(pinStrings);
		} catch {
			return { pins: null, error: "UNIFI_SPKI_PIN is set but is not a pin the library accepts", code: EXIT.setup };
		}
	}
	let observed;
	try {
		observed = await readSpkiPin({ baseUrl });
	} catch (err) {
		return { pins: null, error: `the console's key could not be read by handshake: ${err?.name ?? "Error"}`, code: EXIT.setup };
	}
	if (pinStrings.length === 0) {
		return {
			pins: null,
			printed: [
				"No UNIFI_SPKI_PIN is set, so nothing was sent. The console presents this key (a handshake only, no HTTP request was sent):",
				`  pin:         ${observed.pin}`,
				`  fingerprint: ${observed.fingerprint256}`,
				"To pin it, add this line to the env file and run again:",
				`UNIFI_SPKI_PIN=${observed.pin}`,
				"First compare the fingerprint with the certificate the console itself shows, out of band, not over this connection."
			],
			code: EXIT.pinMissing
		};
	}
	// The comparison is on the digests, so any accepted spelling matches the presented key.
	if (!pinStrings.some((entry) => parseSpkiPin(entry).equals(parseSpkiPin(observed.pin)))) {
		return { pins: null, error: "the env file's pin does not match the key the console presented", code: EXIT.pinWrong };
	}
	return { pins: pinStrings };
}

/** The version in a sysinfo answer: digits and dots only, else unknown. */
export function versionOf(answer) {
	const value = Array.isArray(answer) ? answer[0]?.version : answer?.version;
	return typeof value === "string" && /^\d+(?:\.\d+){0,2}$/.test(value) ? value : "unknown";
}

/** The role word for the output: the chosen site's role field in the Network answer, else unknown. */
function roleWordOf(networkSelfAnswer) {
	const rows = Array.isArray(networkSelfAnswer)
		? networkSelfAnswer
		: Array.isArray(networkSelfAnswer?.data)
			? networkSelfAnswer.data
			: networkSelfAnswer !== null && typeof networkSelfAnswer === "object"
				? [networkSelfAnswer]
				: [];
	const row = rows.find((entry) => entry !== null && typeof entry === "object");
	const word = row?.role ?? row?.site_role;
	return typeof word === "string" ? word : "unknown";
}

/**
 * The whole run. Returns the exit code.
 * @param {{ argv?: string[], envFile?: string, outRoot?: string, io?: object }} options
 */
export async function runCapture({ argv = process.argv.slice(2), envFile, outRoot = process.cwd(), io = console } = {}) {
	if (argv.some((a) => a !== "--discover")) {
		io.error?.("usage: node tests/capture-ui/run.mjs [--discover]");
		return EXIT.setup;
	}
	const discover = argv.includes("--discover");
	const site = readEnvData({ envFile }).env.SITE ?? "default";

	// Node's inspector on: the run stops.
	if (inspector.url() !== undefined) {
		io.error?.("node's inspector is on; the capture tool refuses to run with it");
		return EXIT.setup;
	}

	// Login data: the env file, read here, never in the environment.
	const { env, error: envError } = readEnvData({ envFile });
	if (envError) {
		io.error?.(`capture: ${envError}`);
		return EXIT.setup;
	}
	const { BASE_URL, UNIFI_USERNAME, PASSWORD, UNIFI_SPKI_PIN } = env;
	if (!BASE_URL || !UNIFI_USERNAME || !PASSWORD) {
		io.error?.("capture: the env file lacks BASE_URL, UNIFI_USERNAME or PASSWORD");
		return EXIT.setup;
	}

	// The pin, before anything else happens.
	const pin = await resolvePins({ pinText: UNIFI_SPKI_PIN, baseUrl: BASE_URL });
	if (pin.printed) pin.printed.forEach((line) => io.log?.(line));
	if (pin.error) io.error?.(`capture: ${pin.error}`);
	if (!pin.pins?.length) return pin.code ?? EXIT.setup;

	// The temp folder on a memory file system.
	const temp = makeTempFolder();
	if (temp.error) {
		io.error?.(`capture: ${temp.error}`);
		return EXIT.setup;
	}
	let tempGone = false;
	const removeTemp = () => {
		if (tempGone) return;
		tempGone = true;
		try {
			rmSync(temp.path, { recursive: true, force: true });
		} catch {
			// A temp folder that will not go is reported by the next run, not by this one.
		}
	};

	// The proof, on its own origin: a failure is exit 4, and no login to the console happened.
	const proof = await runProof({ tmpdir: temp.path });
	if (!proof.ok) {
		proof.failures.forEach((line) => io.error?.(`capture: the block did not hold: ${line}`));
		removeTemp();
		return EXIT.block;
	}

	// The run's browser, the same builder as the proof's.
	const proxy = await startDeadProxy({ names: [] });
	const browser = await launchCaptureBrowser({ tmpdir: temp.path });
	const context = await buildContext(browser, { proxyPort: proxy.port });
	const mode = discover ? "discover" : "exact";
	const gate = openGate({
		baseUrl: BASE_URL,
		spkiPins: pin.pins,
		credentials: { username: UNIFI_USERNAME, password: PASSWORD },
		site,
		mode
	});

	const answers = [];
	const blockedWrites = [];
	const seenPaths = [];
	const values = new Set();
	let seenAfterLogout = 0;
	const latePaths = [];
	let logoutAt = Infinity;
	let boundary = null;
	let page = null;
	let stopped = null;
	let exitCode = EXIT.done;
	let roleWord = "unknown";
	let version = "unknown";

	const stop = (code, message) => {
		stopped = stopped ?? { code, message };
	};

	try {
		await gate.login();

		// The two role reads, before the browser gets its first answer.
		const self = await gate.read("/api/users/self");
		const networkSelf = await gate.read(`/proxy/network/api/s/${site}/self`);
		const selfAnswer = JSON.parse(self.body);
		const networkSelfAnswer = JSON.parse(networkSelf.body);
		const role = evaluateRole({ self: selfAnswer, networkSelf: networkSelfAnswer });
		if (discover && !role.opens) {
			io.log?.(
				`capture: discovery stops; the role reads do not open it: ${roleReport({ self: selfAnswer, networkSelf: networkSelfAnswer }) || "no role field found"}`
			);
			exitCode = EXIT.stopped;
			return exitCode;
		}
		roleWord = roleWordOf(networkSelfAnswer);
		io.log?.(`capture: mode ${mode}, role: ${roleWord}`);

		// The version and the networks, for the output and the made-up rows' subnet; both stay in memory.
		const sysinfo = await gate.read(`/proxy/network/api/s/${site}/stat/sysinfo`);
		version = versionOf(JSON.parse(sysinfo.body));
		const networkAnswer = await gate.read(`/proxy/network/api/s/${site}/rest/networkconf`);
		const networks = (JSON.parse(networkAnswer.body)?.data ?? []).filter((row) => row?._id && row?.ip_subnet);

		// The made-up rows: two clients, one RADIUS user, one Forward Domain. Their ids are answered by the tool, never sent.
		const madeUpRows = {
			clients: buildMadeUpRows({ kind: "clients", real: [], networks }).rows,
			radius: buildMadeUpRows({ kind: "radius", real: [], networks }).rows,
			dns: buildMadeUpRows({ kind: "dns", real: [], networks }).rows
		};
		const [radius] = madeUpRows.radius;
		const [dns] = madeUpRows.dns;
		const madeUpIds = [...madeUpRows.clients, radius, dns].flatMap((row) => [row.mac, row.name, row._id, row.id].filter(Boolean));
		const ours = [...new Set([...madeUpRows.clients, radius, dns].flatMap((row) => [row.name, row.mac, row.fixed_ip].filter(Boolean)))];

		const session = gate.session();
		boundary = await wirePage({
			context,
			gate,
			site,
			mode,
			tokens: [session.cookie, session.csrfToken].filter(Boolean),
			networks,
			madeUpIds,
			madeUpRows,
			onSeen: (entry) => {
				const url = new URL(entry.url);
				seenPaths.push(`${url.pathname}${url.search}`);
				if (Date.now() > logoutAt) {
					seenAfterLogout++;
					latePaths.push(url.pathname);
				}
			},
			onAnswer: (entry) => {
				answers.push({ step: boundary?.counts().step ?? 0, ...entry });
				for (const word of entry.words ?? []) values.add(word);
			},
			onBlocked: (entry) => blockedWrites.push(entry)
		});

		// The UI. If the page shows a login form anyway, stop.
		page = await context.newPage();
		await page.goto(`${BASE_URL}/`, { waitUntil: "load", timeout: 60000 });
		const loginForm = await page
			.locator("input[type=password]")
			.first()
			.isVisible()
			.catch(() => false);
		if (loginForm) {
			io.error?.("capture: the page shows a login form; the run stops");
			exitCode = EXIT.stopped;
			return exitCode;
		}

		// The steps, with the run's own time limit. A step's own limit ends the step; the run's limit ends the run.
		const deadline = Date.now() + RUN_LIMIT_MS;
		for (const step of STEPS) {
			if (Date.now() > deadline) {
				stop(EXIT.stopped, "the run reached its 10 minute limit");
				break;
			}
			boundary.nextStep();
			await runStep({
				page,
				step,
				ours,
				onEvent: (event) => io.log?.(`capture: ${step.name}: ${event.kind}${event.word ? ` (${event.word})` : ""}`)
			});
			const ended = boundary.end();
			if (ended?.scope === "run") {
				stop(EXIT.stopped, `a run limit was reached: ${ended.message}`);
				break;
			}
		}
	} catch (err) {
		io.error?.(`capture: ${describeError(err)}`);
		exitCode = EXIT.setup;
	} finally {
		// The logout, on every way out. The page's own chains settle first and the boundary's in-flight reads drain, so a fetch
		// the page issued during the run is the page's own business; the late-request watch starts when the logout is done.
		await page?.waitForTimeout(750).catch(() => {});
		for (let drain = 0; drain < 30 && boundary; drain++) {
			const counts = boundary.counts();
			if (counts.dataInFlight === 0 && counts.pageInFlight === 0) break;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		await gate.logout().catch(() => {});
		logoutAt = Date.now();
		await new Promise((resolve) => setTimeout(resolve, 750));
		await boundary?.stop().catch(() => {});
		await context.close().catch(() => {});
		await browser.close().catch(() => {});
		await proxy.close().catch(() => {});
		removeTemp();
		if (stopped) {
			io.log?.(`capture: ${stopped.message}`);
			exitCode = stopped.code;
		}
		if (seenAfterLogout > 0) {
			io.error?.(
				`capture: ${seenAfterLogout} request(s) were seen after the logout; the block did not hold: ${[...new Set(latePaths)].join(", ")}`
			);
			exitCode = EXIT.block;
		}
	}

	// The output, whatever happened: one JSON, mode 600, also on screen.
	const output = buildOutput({ mode, roleWord, version, answers, blocked: blockedWrites, proxyCount: proxy.count() });
	if (stopped) io.log?.(`capture: ${stopped.message}`);
	const outputPath = writeOutput(output, { root: outRoot });
	io.log?.(JSON.stringify(output, null, "\t"));
	io.log?.(`capture: the output is ${outputPath}`);

	// The numbered keep-list, only after the logout, the browser is closed and the temp folder is gone; without a terminal nothing new is written.
	if (hasTerminal()) {
		const offers = collectNewNames({ seenPaths, values, site });
		const kept = await askForNames(offers);
		if (kept.length > 0) {
			output.newNames = kept;
			writeFileSync(outputPath, `${JSON.stringify(output, null, "\t")}\n`, { mode: 0o600 });
		}
	}
	return exitCode;
}

/** The CLI entry. */
if (process.argv[1] && resolve(process.argv[1]) === import.meta.url.replace(/^file:\/\//, "")) {
	runCapture().then((code) => process.exit(code));
}
