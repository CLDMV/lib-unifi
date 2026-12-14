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

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statfsSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";
import inspector from "node:inspector";
import { parseSpkiPinList, parseSpkiPin } from "../../src/lib/tls/pins.mjs";
import { readSpkiPin } from "../../src/lib/tls/read-pin.mjs";
import { openGate } from "./gate.mjs";
import { startDeadProxy } from "./listeners.mjs";
import { wirePage } from "./page.mjs";
import { STEPS, runStep } from "./clicks.mjs";
import { ROLE_KNOWN_WORDS } from "./reads-data.mjs";
import { evaluateRole, roleReport } from "./role.mjs";
import { buildMadeUpRows } from "./mask.mjs";
import { maskPath } from "./words.mjs";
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
 * The temp folder on a memory file system: `$XDG_RUNTIME_DIR/lib-unifi-capture-<hex>`, else `/dev/shm/…`. An empty variable counts
 * as unset (lib-unifi#70 r1 M2). Mode 700, checked to be tmpfs and owned by this user, else the run stops and the folder is
 * removed. A folder an earlier run left behind is reported, and removed when its process is gone (lib-unifi#70 r1, the design's
 * "Start"): the run writes its pid into the folder, so a live process's folder is left alone.
 * @returns {{ path: string, error?: string, leftovers?: string[] }}
 */
export function makeTempFolder() {
	const base = process.env.XDG_RUNTIME_DIR || "/dev/shm";
	const leftovers = [];
	try {
		for (const entry of readdirSync(base)) {
			if (!entry.startsWith("lib-unifi-capture-")) continue;
			const folder = join(base, entry);
			let pid = null;
			try {
				pid = Number.parseInt(readFileSync(join(folder, "pid"), "utf8"), 10);
			} catch {
				// No pid file: nothing says the folder is in use, so it goes.
			}
			let alive = false;
			if (pid !== null && Number.isInteger(pid)) {
				try {
					process.kill(pid, 0);
					alive = true;
				} catch (err) {
					// A live process this user may not signal still owns its folder.
					alive = err?.code === "EPERM";
				}
			}
			if (alive) {
				leftovers.push(`a temp folder an earlier run left behind is still in use: ${folder}`);
				continue;
			}
			try {
				rmSync(folder, { recursive: true, force: true });
				leftovers.push(`a temp folder an earlier run left behind was removed: ${folder}`);
			} catch {
				leftovers.push(`a temp folder an earlier run left behind could not be removed: ${folder}`);
			}
		}
	} catch {
		// The base folder cannot be read: the report is best effort.
	}
	const path = mkdtempSync(join(base, "lib-unifi-capture-"), { mode: 0o700 });
	try {
		writeFileSync(join(path, "pid"), `${process.pid}\n`, { mode: 0o600 });
	} catch {
		// The pid file is the leftover check's input; without it the folder is removed on sight the next run.
	}
	try {
		// statfsSync reports the file system's magic number: 0x01021994 is tmpfs on Linux.
		if (statfsSync(path).type !== 0x01021994) {
			rmSync(path, { recursive: true, force: true });
			return { path: "", error: `the temp folder is not on a memory file system: ${path}`, leftovers };
		}
	} catch {
		rmSync(path, { recursive: true, force: true });
		return { path: "", error: `the temp folder's file system could not be checked: ${path}`, leftovers };
	}
	if (typeof process.getuid === "function" && statSync(path).uid !== process.getuid()) {
		rmSync(path, { recursive: true, force: true });
		return { path: "", error: `the temp folder is not owned by this user: ${path}`, leftovers };
	}
	return { path, leftovers };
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
export async function runCapture({
	argv = process.argv.slice(2),
	envFile,
	outRoot = process.cwd(),
	io = console,
	signals = process,
	exit = (code) => process.exit(code),
	proof: proofImpl,
	launch: launchImpl,
	makeContext: makeContextImpl
} = {}) {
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

	// The temp folder on a memory file system. Empty variables count as unset (lib-unifi#70 r1 M2): the wrapper only exports
	// TMPDIR and XDG_RUNTIME_DIR when they hold a value, and `||` here treats an empty one the same.
	const temp = makeTempFolder();
	// The leftover report comes before anything else, whatever the run's own folder check says.
	for (const line of temp.leftovers ?? []) io.log?.(`capture: ${line}`);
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

	// TMPDIR points at the temp folder before Playwright loads (lib-unifi#70 r1 M2): its browser profiles and artifacts are made
	// with os.tmpdir() when the module loads, so they land in the memory folder, and the run removes them with it. The browser and
	// the proof are therefore loaded here and not at the top: a static import would load Playwright before TMPDIR is set. When the
	// run is over, the caller's TMPDIR is back: this process may outlive the run.
	const savedTmpdir = process.env.TMPDIR;
	const restoreTmpdir = () => {
		if (savedTmpdir === undefined) delete process.env.TMPDIR;
		else process.env.TMPDIR = savedTmpdir;
	};
	process.env.TMPDIR = temp.path;

	// The pieces the teardown and the signal handlers reach, declared before the proof and the launch run: the handlers are
	// installed here, before either starts, so a stop that arrives during the proof or the launch still ends the run and cleans
	// the temp folder up (lib-unifi#70 r2 L2) — the earlier comment claimed that before the handlers existed, which was wrong.
	let proxy = null;
	let browser = null;
	let context = null;
	let gate = null;
	let boundary = null;
	let page = null;
	let stopped = null;
	let exitCode = EXIT.done;
	let roleWord = "unknown";
	let version = "unknown";
	const answers = [];
	const blockedWrites = [];
	const seenPaths = [];
	const values = new Set();
	let lateAnswered = 0;
	let lateBlocked = 0;
	const latePaths = [];
	let logoutAt = Infinity;
	const mode = discover ? "discover" : "exact";

	const stop = (code, message) => {
		stopped = stopped ?? { code, message };
	};

	// The one teardown, on every way out (lib-unifi#70 r1 M1): the logout, the boundary's routes off, the browser and the proxy
	// closed, the temp folder removed. The run's own tail and the signal handlers both come through here; the first wins.
	let tornDown = false;
	const teardown = async () => {
		if (tornDown) return;
		tornDown = true;
		await page?.waitForTimeout(750).catch(() => {});
		for (let drain = 0; drain < 30 && boundary; drain++) {
			const counts = boundary.counts();
			if (counts.dataInFlight === 0 && counts.pageInFlight === 0) break;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		await gate?.logout().catch(() => {});
		logoutAt = Date.now();
		await new Promise((resolve) => setTimeout(resolve, 750));
		await boundary?.stop().catch(() => {});
		await context?.close().catch(() => {});
		await browser?.close().catch(() => {});
		await proxy?.close().catch(() => {});
		removeTemp();
	};

	// SIGINT, SIGTERM, SIGHUP, an unhandled rejection and an uncaught exception run the same teardown and end the run (lib-unifi#70
	// r1 M1; installed before the proof and the launch, r2 L2). The exit itself is injectable: the tests pass a spy, and the run's
	// own tail finishes before it returns. A repeat while the teardown is in flight is ignored, and the listeners are gone when the
	// run returns.
	let signalCleanup = null;
	const onSignal = (name) => {
		if (signalCleanup) return;
		stop(EXIT.stopped, `the run was stopped by ${name}`);
		signalCleanup = teardown()
			.catch(() => {})
			.then(() => exit(EXIT.stopped));
	};
	const onSigint = () => onSignal("SIGINT");
	const onSigterm = () => onSignal("SIGTERM");
	const onSighup = () => onSignal("SIGHUP");
	const onRejection = () => onSignal("an unhandled rejection");
	const onUncaught = () => onSignal("an uncaught exception");
	signals.once?.("SIGINT", onSigint);
	signals.once?.("SIGTERM", onSigterm);
	signals.once?.("SIGHUP", onSighup);
	signals.on?.("unhandledRejection", onRejection);
	signals.on?.("uncaughtException", onUncaught);
	const removeSignalListeners = () => {
		signals.off?.("SIGINT", onSigint);
		signals.off?.("SIGTERM", onSigterm);
		signals.off?.("SIGHUP", onSighup);
		signals.off?.("unhandledRejection", onRejection);
		signals.off?.("uncaughtException", onUncaught);
	};

	try {
		if (!proofImpl) ({ runProof: proofImpl } = await import("./proof.mjs"));
		if (!launchImpl || !makeContextImpl)
			({ launchCaptureBrowser: launchImpl, buildContext: makeContextImpl } = await import("./browser.mjs"));

		// The proof, on its own origin: a failure is exit 4, and no login to the console happened.
		const proof = await proofImpl({ tmpdir: temp.path });
		if (!proof.ok) {
			proof.failures.forEach((line) => io.error?.(`capture: the block did not hold: ${line}`));
			removeTemp();
			restoreTmpdir();
			return EXIT.block;
		}

		// The run's browser, the same builder as the proof's.
		proxy = await startDeadProxy();
		browser = await launchImpl({ tmpdir: temp.path });
		context = await makeContextImpl(browser, { proxyPort: proxy.port });
		gate = openGate({
			baseUrl: BASE_URL,
			spkiPins: pin.pins,
			credentials: { username: UNIFI_USERNAME, password: PASSWORD },
			site,
			mode
		});

		await gate.login();

		// The two role reads, before the browser gets its first answer. A stop here goes through the one tail below — the output
		// is written whatever happened, and the caller's TMPDIR is restored (lib-unifi#70 r1, the run's own structure).
		const self = await gate.read("/api/users/self");
		const networkSelf = await gate.read(`/proxy/network/api/s/${site}/self`);
		const selfAnswer = JSON.parse(self.body);
		const networkSelfAnswer = JSON.parse(networkSelf.body);
		const role = evaluateRole({ self: selfAnswer, networkSelf: networkSelfAnswer });
		if (discover && !role.opens) {
			io.log?.(
				`capture: discovery stops; the role reads do not open it: ${roleReport({ self: selfAnswer, networkSelf: networkSelfAnswer }) || "no role field found"}`
			);
			stop(EXIT.stopped, "discovery stops: the role reads do not open the run");
		}

		if (!stopped) {
			roleWord = roleWordOf(networkSelfAnswer);
			// The role prints only as a known word, else {word} (lib-unifi#70 r1 M3) — on the screen as in the file.
			io.log?.(`capture: mode ${mode}, role: ${ROLE_KNOWN_WORDS.includes(String(roleWord).toLowerCase()) ? roleWord : "{word}"}`);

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

			boundary = await wirePage({
				context,
				gate,
				site,
				mode,
				isSessionValue: gate.isSessionValue,
				networks,
				madeUpIds,
				madeUpRows,
				onSeen: (entry) => {
					seenPaths.push(`${new URL(entry.url).pathname}${new URL(entry.url).search}`);
				},
				onAnswer: (entry) => {
					if (Date.now() > logoutAt) {
						lateAnswered++;
						// The path is masked on its way in (lib-unifi#70 r2 M2): a late read's own words — a real MAC, the site — are
						// printed by the tail below, and the screen never shows a real value.
						latePaths.push(maskPath(new URL(entry.url).pathname));
					}
					// The words are the raw answer's strings, for the new-name note only; they never reach the output.
					const { words, ...answer } = entry;
					answers.push({ step: boundary?.counts().step ?? 0, ...answer });
					for (const word of words ?? []) values.add(word);
				},
				onBlocked: (entry) => {
					blockedWrites.push(entry);
					if (Date.now() > logoutAt) {
						lateBlocked++;
						// Masked on its way in, as the answered late reads' are (lib-unifi#70 r2 M2).
						latePaths.push(maskPath(new URL(entry.url).pathname));
					}
				}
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
				stop(EXIT.stopped, "the page shows a login form; the run stops");
			}

			// The steps, with the run's own time limit. A step's own limit ends the step; the run's limit ends the run. A signal ends
			// the run before the next step starts (lib-unifi#70 r1 M1).
			const deadline = Date.now() + RUN_LIMIT_MS;
			for (const step of STEPS) {
				if (Date.now() > deadline) {
					stop(EXIT.stopped, "the run reached its 10 minute limit");
					break;
				}
				if (stopped) break;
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
		}
	} catch (err) {
		io.error?.(`capture: ${describeError(err)}`);
		exitCode = EXIT.setup;
	} finally {
		// A signal's teardown finishes first, so the counting below sees the world after it (lib-unifi#70 r1 M1). The listeners are
		// gone once the run's own flow is done, on every way out (lib-unifi#70 r2 L2).
		await signalCleanup?.catch(() => {});
		await teardown();
		removeSignalListeners();
		if (stopped) {
			io.log?.(`capture: ${stopped.message}`);
			exitCode = stopped.code;
		}
		// Exit 4 stays for anything that got through; a read the boundary refused after the logout is a refused late read, reported
		// and not an exit (lib-unifi#70 r1 should-fix 10).
		if (lateAnswered > 0) {
			io.error?.(
				`capture: ${lateAnswered} read(s) were answered after the logout; the block did not hold: ${[...new Set(latePaths)].join(", ")}`
			);
			exitCode = EXIT.block;
		} else if (lateBlocked > 0) {
			io.log?.(`capture: ${lateBlocked} request(s) after the logout were refused as late reads: ${[...new Set(latePaths)].join(", ")}`);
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
	// The run is over: the caller's TMPDIR is back (lib-unifi#70 r1 M2).
	restoreTmpdir();
	return exitCode;
}

/** The CLI entry. */
if (process.argv[1] && resolve(process.argv[1]) === import.meta.url.replace(/^file:\/\//, "")) {
	runCapture().then((code) => process.exit(code));
}
