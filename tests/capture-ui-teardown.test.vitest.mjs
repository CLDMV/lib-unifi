/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui-teardown.test.vitest.mjs
 *	@Date: 2026-12-13T00:00:00-08:00 (1797148800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-13T00:00:00-08:00 (1797148800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Every way out of the capture run ends in the one teardown (lib-unifi#70 r1 M1) — a signal or an unhandled rejection
 * logs out and removes the temp folder — and the page boundary's own errors cannot escape it: a handler error ends in route.abort,
 * and a burst over the per-second rate waits instead of throwing (lib-unifi#70 r1 M1). The temp folder's rules (lib-unifi#70 r1
 * M2): an empty variable counts as unset, a refused folder is removed, a leftover one is reported and removed when its process is
 * gone. The browser here is a fake: the teardown tests need no browser, and the proof's browser runs stay in the proof's own
 * tests. All planted values are documentation values.
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtempSync, readdirSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { makeCert } from "./helpers/tls-cert.mjs";
import { startTestListener } from "./capture-ui/listeners.mjs";
import { runCapture, EXIT, makeTempFolder } from "./capture-ui/run.mjs";
import { wirePage, LIMITS } from "./capture-ui/page.mjs";

const SITE = "example-site";
const CREDENTIALS = { username: "planted-login-user", password: "planted-password-0001" };

/** The fake console's answers, by path suffix. */
const answers = () => ({
	"/api/auth/login": {
		status: 200,
		headers: { "content-type": "application/json", "set-cookie": "TOKEN=made-up-session-token-0001; Path=/" },
		body: JSON.stringify({ meta: { rc: "ok" }, csrfToken: "made-up-csrf-token-0001" })
	},
	"/api/auth/logout": { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ meta: { rc: "ok" } }) },
	// The console account says readonly too: the role words count in /api/users/self (lib-unifi#70 r1 should-fix 6).
	"/api/users/self": { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ role: "readonly" }) },
	"/self": { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ role: "readonly" }) },
	"/stat/sysinfo": { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify([{ version: "9.3.43" }]) },
	"/rest/networkconf": {
		status: 200,
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ meta: { rc: "ok" }, data: [{ _id: "network-1", ip_subnet: "192.0.2.0/24" }] })
	}
});

/** A browser that is not there: the page answers nothing, the steps never find a word, and nothing hangs. */
const makeFakeContext = () => {
	const handlers = [];
	return {
		handlers,
		route: async (pattern, handler) => handlers.push(handler),
		unroute: async () => {},
		newPage: async () => ({
			goto: async () => {},
			locator: () => ({ first: () => ({ isVisible: async () => false }) }),
			waitForTimeout: async () => {},
			getByRole: () => ({ count: async () => 0 }),
			getByText: () => ({ first: () => ({ isVisible: async () => false }) })
		}),
		close: async () => {}
	};
};

let scratch;
beforeEach(() => {
	scratch = mkdtempSync(join(tmpdir(), "capture-teardown-"));
});
afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

/** Runs one capture with the fake browser, and stops it by the named signal once the login reached the console. */
async function runAndSignal(signal) {
	const cert = makeCert({ cn: "controller.example", sans: ["controller.example", "127.0.0.1"] });
	const requests = [];
	const listener = await startTestListener({
		cert,
		handler: (req, res) => {
			const path = (req.url ?? "/").split("?")[0];
			requests.push(`${req.method} ${path}`);
			const keys = Object.keys(answers()).sort((a, b) => b.length - a.length);
			const key = keys.find((candidate) => path.endsWith(candidate));
			if (!key) {
				res.writeHead(404, { "content-type": "application/json" });
				res.end("{}");
				return;
			}
			const answer = answers()[key];
			res.writeHead(answer.status, answer.headers);
			res.end(answer.body);
		}
	});
	const envFile = join(scratch, "recorder.env");
	writeFileSync(
		envFile,
		`BASE_URL=${listener.url}\nUNIFI_USERNAME=${CREDENTIALS.username}\nPASSWORD=${CREDENTIALS.password}\nUNIFI_SPKI_PIN=${cert.pin}\nSITE=${SITE}\n`
	);
	const signals = new EventEmitter();
	const exits = [];
	const logs = [];
	const errors = [];
	try {
		const run = runCapture({
			argv: ["--discover"],
			envFile,
			outRoot: scratch,
			io: { log: (line) => logs.push(String(line)), error: (line) => errors.push(String(line)) },
			signals,
			exit: (code) => exits.push(code),
			proof: async () => ({ ok: true, failures: [] }),
			launch: async () => ({ close: async () => {} }),
			makeContext: async () => makeFakeContext()
		});
		// Once the sysinfo read went out, the login is complete and the gate exists; the signal ends the run. (The login request is
		// recorded by the listener before login() resolves, so the login itself is too early: the teardown's logout would refuse.)
		const deadline = Date.now() + 10000;
		while (!requests.some((entry) => entry.includes("/stat/sysinfo")) && Date.now() < deadline)
			await new Promise((resolve) => setTimeout(resolve, 25));
		expect(
			requests.some((entry) => entry.includes("POST /api/auth/login")),
			"the run never logged in"
		).toBe(true);
		signals.emit(signal);
		const code = await run;
		return { code, exits, requests, logs, errors };
	} finally {
		await listener.close();
	}
}

describe("every way out ends in the one teardown (lib-unifi#70 r1 M1)", () => {
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
		test(`${signal} during the run logs out and removes the temp folder`, async () => {
			const { code, exits, requests } = await runAndSignal(signal);
			expect(exits).toEqual([EXIT.stopped]);
			expect(code).toBe(EXIT.stopped);
			expect(requests.filter((entry) => entry === "POST /api/auth/logout")).toHaveLength(1);
			expect(readdirSync("/dev/shm").filter((entry) => entry.startsWith("lib-unifi-capture-"))).toEqual([]);
		}, 30000);
	}

	test("an unhandled rejection logs out and removes the temp folder", async () => {
		const { code, exits, requests } = await runAndSignal("unhandledRejection");
		expect(exits).toEqual([EXIT.stopped]);
		expect(code).toBe(EXIT.stopped);
		expect(requests.filter((entry) => entry === "POST /api/auth/logout")).toHaveLength(1);
		expect(readdirSync("/dev/shm").filter((entry) => entry.startsWith("lib-unifi-capture-"))).toEqual([]);
	}, 30000);

	test("no planted value reaches the run's output lines (lib-unifi#70 r1 should-fix 13)", async () => {
		const { logs, errors } = await runAndSignal("SIGINT");
		const printed = logs.concat(errors).join("\n");
		for (const planted of [CREDENTIALS.username, CREDENTIALS.password, "made-up-session-token-0001", "made-up-csrf-token-0001"])
			expect(printed.includes(planted), planted).toBe(false);
	}, 30000);
});

describe("a stop during the proof is not swallowed (lib-unifi#70 r2 L2)", () => {
	/**
	 * Runs one capture whose proof emits the named event on the signals object before it returns (or nothing, for null), with the
	 * fake browser: the handlers must already be installed when the proof runs, so a stop that arrives before the login still ends
	 * the run and cleans the temp folder up. `role: false` serves role reads without a role field, so discovery stops right after
	 * them and the run ends early — the fake browser's steps are too slow for a full run under the test's own window.
	 */
	const runWithProofEvent = async (event, { twice = false, role = true } = {}) => {
		const cert = makeCert({ cn: "controller.example", sans: ["controller.example", "127.0.0.1"] });
		const listener = await startTestListener({
			cert,
			handler: (req, res) => {
				const path = (req.url ?? "/").split("?")[0];
				const table = answers();
				if (!role && (path.endsWith("/api/users/self") || path.endsWith("/self"))) {
					res.writeHead(200, { "content-type": "application/json" });
					res.end(JSON.stringify({ meta: { rc: "ok" }, data: [] }));
					return;
				}
				const keys = Object.keys(table).sort((a, b) => b.length - a.length);
				const key = keys.find((candidate) => path.endsWith(candidate));
				if (!key) {
					res.writeHead(404, { "content-type": "application/json" });
					res.end("{}");
					return;
				}
				const answer = table[key];
				res.writeHead(answer.status, answer.headers);
				res.end(answer.body);
			}
		});
		const envFile = join(scratch, "recorder.env");
		writeFileSync(
			envFile,
			`BASE_URL=${listener.url}\nUNIFI_USERNAME=${CREDENTIALS.username}\nPASSWORD=${CREDENTIALS.password}\nUNIFI_SPKI_PIN=${cert.pin}\nSITE=${SITE}\n`
		);
		const signals = new EventEmitter();
		const exits = [];
		try {
			const code = await runCapture({
				argv: ["--discover"],
				envFile,
				outRoot: scratch,
				io: { log: () => {}, error: () => {} },
				signals,
				exit: (code) => exits.push(code),
				proof: async () => {
					if (event) {
						signals.emit(event);
						if (twice) signals.emit(event);
					}
					return { ok: true, failures: [] };
				},
				launch: async () => ({ close: async () => {} }),
				makeContext: async () => makeFakeContext()
			});
			const names = ["SIGINT", "SIGTERM", "SIGHUP", "unhandledRejection", "uncaughtException"];
			return { code, exits, listeners: names.map((name) => signals.listenerCount(name)) };
		} finally {
			await listener.close();
		}
	};

	test("SIGINT while the proof runs stops the run and removes the temp folder", async () => {
		const { code, exits } = await runWithProofEvent("SIGINT");
		expect(exits, "the stop was swallowed during the proof").toEqual([EXIT.stopped]);
		expect(code).toBe(EXIT.stopped);
		expect(readdirSync("/dev/shm").filter((entry) => entry.startsWith("lib-unifi-capture-"))).toEqual([]);
	}, 30000);

	test("an uncaught exception during the proof stops the run the same way", async () => {
		const { code, exits } = await runWithProofEvent("uncaughtException");
		expect(exits, "the stop was swallowed during the proof").toEqual([EXIT.stopped]);
		expect(code).toBe(EXIT.stopped);
		expect(readdirSync("/dev/shm").filter((entry) => entry.startsWith("lib-unifi-capture-"))).toEqual([]);
	}, 30000);

	test("a repeat while the teardown is in flight is ignored", async () => {
		const { exits } = await runWithProofEvent("unhandledRejection", { twice: true });
		expect(exits, "the stop fired twice").toEqual([EXIT.stopped]);
	}, 30000);

	test("the listeners are gone when the run returns", async () => {
		// A clean end, reached early: the role reads name no role, so discovery stops right after them.
		const { listeners } = await runWithProofEvent(null, { role: false });
		expect(listeners).toEqual([0, 0, 0, 0, 0]);
	}, 30000);
});

describe("the page boundary's own errors cannot escape (lib-unifi#70 r1 M1)", () => {
	/** Wires the boundary on a context that keeps the handler, with a gate that answers (or one the caller chooses). */
	const wire = async (
		gate = { read: async () => ({ status: 200, body: JSON.stringify({ meta: { rc: "ok" }, data: [] }), headers: {} }) },
		onBlocked = () => {},
		extra = {}
	) => {
		let handler = null;
		const context = {
			route: async (pattern, h) => {
				handler = h;
			},
			unroute: async () => {}
		};
		const boundary = await wirePage({
			context,
			gate,
			site: SITE,
			mode: "discover",
			isSessionValue: () => false,
			networks: [],
			madeUpIds: [],
			madeUpRows: {},
			onBlocked,
			...extra
		});
		return { boundary, handler };
	};

	const routeFor = (url, outcomes) => ({
		request: () => ({ url: () => url, method: () => "GET", postData: () => null }),
		fulfill: async () => outcomes.fulfilled++,
		abort: async (reason) => outcomes.aborted.push(reason)
	});

	test("a handler error ends in route.abort, and nothing is handed on", async () => {
		const { handler } = await wire();
		const outcomes = { fulfilled: 0, aborted: [] };
		await handler({
			request: () => {
				throw new Error("planted handler error");
			},
			fulfill: async () => outcomes.fulfilled++,
			abort: async (reason) => outcomes.aborted.push(reason)
		});
		expect(outcomes.aborted).toEqual(["blockedbyclient"]);
		expect(outcomes.fulfilled).toBe(0);
	});

	test("a gate refusal is reported as a fixed word, never the gate's own sentence (lib-unifi#70 r1 M3)", async () => {
		const blocked = [];
		const { handler } = await wire(
			{
				read: async () => {
					throw new Error("refused: the request's origin is not the console's (https://192.0.2.1)");
				}
			},
			(entry) => blocked.push(entry)
		);
		const outcomes = { fulfilled: 0, aborted: [] };
		await handler(routeFor(`https://capture.invalid/proxy/network/api/s/${SITE}/stat/sysinfo`, outcomes));
		expect(outcomes.aborted).toEqual(["blockedbyclient"]);
		expect(blocked).toHaveLength(1);
		expect(blocked[0].reason).toBe("the gate refused it");
		expect(JSON.stringify(blocked).includes("192.0.2.1")).toBe(false);
	});

	describe("the content-type rules (lib-unifi#70 r1 should-fix 5)", () => {
		test("a page address must answer HTML; anything else is refused", async () => {
			const blocked = [];
			const { handler } = await wire(
				{ read: async () => ({ status: 200, body: "{}", headers: { "content-type": "application/json" } }) },
				(entry) => blocked.push(entry)
			);
			const outcomes = { fulfilled: 0, aborted: [] };
			await handler(routeFor(`https://capture.invalid/network/${SITE}/dashboard`, outcomes));
			expect(outcomes.fulfilled).toBe(0);
			expect(outcomes.aborted).toEqual(["blockedbyclient"]);
			expect(blocked[0].reason).toContain("content type");
		});

		test("a static file's type must match its extension; one that fits is answered", async () => {
			const blocked = [];
			const { handler } = await wire(
				{
					read: async (url) => ({
						status: 200,
						body: url.endsWith(".js") ? "const x = 1;" : "<html><body>p</body></html>",
						headers: { "content-type": url.endsWith(".js") ? "text/css" : "text/html" }
					})
				},
				(entry) => blocked.push(entry)
			);
			const outcomes = { fulfilled: 0, aborted: [] };
			await handler(routeFor(`https://capture.invalid/network/${SITE}/app.js`, outcomes));
			expect(outcomes.fulfilled).toBe(0);
			expect(outcomes.aborted).toEqual(["blockedbyclient"]);
			expect(blocked[0].reason).toContain("content type");
		});

		test("a page that answers HTML and a static file whose type fits are answered", async () => {
			const { handler } = await wire({
				read: async (url) => ({
					status: 200,
					body: url.endsWith(".js") ? "const x = 1;" : "<html><body>p</body></html>",
					headers: { "content-type": url.endsWith(".js") ? "text/javascript" : "text/html" }
				})
			});
			const outcomes = { fulfilled: 0, aborted: [] };
			await handler(routeFor(`https://capture.invalid/network/${SITE}/dashboard`, outcomes));
			await handler(routeFor(`https://capture.invalid/network/${SITE}/app.js`, outcomes));
			expect(outcomes.fulfilled).toBe(2);
			expect(outcomes.aborted).toEqual([]);
		});
	});

	test("a step's own limit is forgotten when the next step starts (lib-unifi#70 r1 should-fix 9)", async () => {
		const small = { ...LIMITS, dataPerStep: 2 };
		const { boundary, handler } = await wire(undefined, undefined, { limits: small });
		const outcomes = { fulfilled: 0, aborted: [] };
		const historyRead = (n) => routeFor(`https://capture.invalid/proxy/network/v2/api/site/${SITE}/clients/history?within=${n}`, outcomes);
		for (let i = 0; i < 2; i++) await handler(historyRead(i));
		expect(outcomes.fulfilled).toBe(2);
		await handler(historyRead(2));
		expect(outcomes.aborted.length).toBe(1);
		expect(boundary.end()?.scope).toBe("step");
		boundary.nextStep();
		expect(boundary.end()).toBe(null);
		await handler(historyRead(3));
		expect(outcomes.fulfilled).toBe(3);
	});

	test("the raw answer's strings feed the value check, and the page still gets the masked body (lib-unifi#70 r1 should-fix 8)", async () => {
		const answered = [];
		const { handler } = await wire(
			{
				read: async () => ({
					status: 200,
					body: JSON.stringify({ data: [{ note: "TOKEN=made-up-session-token-0001", plain: "wan" }] }),
					headers: { "content-type": "application/json" }
				})
			},
			undefined,
			{ isSessionValue: (text) => text === "TOKEN=made-up-session-token-0001", onAnswer: (entry) => answered.push(entry) }
		);
		let body = null;
		await handler({
			request: () => ({
				url: () => `https://capture.invalid/proxy/network/api/s/${SITE}/stat/planted`,
				method: () => "GET",
				postData: () => null
			}),
			fulfill: async (reply) => {
				body = reply.body;
			},
			abort: async () => {}
		});
		// The value check sees the raw answer's strings; the page gets the masked body, without the session value.
		expect(answered[0].words).toContain("TOKEN=made-up-session-token-0001");
		expect(body).not.toContain("TOKEN=made-up-session-token-0001");
		expect(JSON.parse(body).data[0].note).toBe("replaced-secret");
	});

	test("a burst over the per-second rate waits for the next second instead of throwing", async () => {
		const { boundary, handler } = await wire();
		const outcomes = { fulfilled: 0, aborted: [] };
		// Six data reads inside one second, six different reads so no cache answers: the sixth waits for the next second, and every
		// one is answered.
		const paths = ["stat/sysinfo", "stat/device", "stat/sta", "stat/alluser", "rest/user", "rest/networkconf"];
		const reads = [];
		for (const path of paths) {
			reads.push(
				handler(routeFor(`https://capture.invalid/proxy/network/api/s/${SITE}/${path}`, outcomes)).catch(
					(err) => `threw: ${err?.message ?? err}`
				)
			);
		}
		const results = await Promise.all(reads);
		expect(results.filter((entry) => entry !== undefined)).toEqual([]);
		expect(outcomes.fulfilled).toBe(6);
		expect(outcomes.aborted).toEqual([]);
		expect(boundary.counts().dataInFlight).toBe(0);
	});
});

describe("the temp folder's rules (lib-unifi#70 r1 M2)", () => {
	test("an empty XDG_RUNTIME_DIR counts as unset", () => {
		const saved = process.env.XDG_RUNTIME_DIR;
		process.env.XDG_RUNTIME_DIR = "";
		try {
			const temp = makeTempFolder();
			expect(temp.error).toBeUndefined();
			expect(temp.path.startsWith("/dev/shm/")).toBe(true);
			rmSync(temp.path, { recursive: true, force: true });
		} finally {
			if (saved === undefined) delete process.env.XDG_RUNTIME_DIR;
			else process.env.XDG_RUNTIME_DIR = saved;
		}
	});

	test("a refused folder is removed", () => {
		const saved = process.env.XDG_RUNTIME_DIR;
		const base = mkdtempSync(join(tmpdir(), "capture-notmpfs-"));
		process.env.XDG_RUNTIME_DIR = base;
		try {
			const temp = makeTempFolder();
			expect(temp.error).toContain("not on a memory file system");
			expect(readdirSync(base).filter((entry) => entry.startsWith("lib-unifi-capture-"))).toEqual([]);
		} finally {
			if (saved === undefined) delete process.env.XDG_RUNTIME_DIR;
			else process.env.XDG_RUNTIME_DIR = saved;
			rmSync(base, { recursive: true, force: true });
		}
	});

	test("a leftover folder is reported and removed when its process is gone, and left alone when it is not", () => {
		const saved = process.env.XDG_RUNTIME_DIR;
		const dead = spawnSync("true");
		mkdirSync(join("/dev/shm", `lib-unifi-capture-dead${dead.pid}`), { recursive: true });
		writeFileSync(join("/dev/shm", `lib-unifi-capture-dead${dead.pid}`, "pid"), `${dead.pid}\n`);
		mkdirSync(join("/dev/shm", "lib-unifi-capture-live"), { recursive: true });
		writeFileSync(join("/dev/shm", "lib-unifi-capture-live", "pid"), `${process.pid}\n`);
		try {
			const temp = makeTempFolder();
			expect(temp.error).toBeUndefined();
			expect(temp.leftovers.some((line) => line.includes(`lib-unifi-capture-dead${dead.pid}`) && line.includes("was removed"))).toBe(true);
			expect(temp.leftovers.some((line) => line.includes("lib-unifi-capture-live") && line.includes("still in use"))).toBe(true);
			expect(readdirSync("/dev/shm").some((entry) => entry === `lib-unifi-capture-dead${dead.pid}`)).toBe(false);
			rmSync(temp.path, { recursive: true, force: true });
		} finally {
			if (saved === undefined) delete process.env.XDG_RUNTIME_DIR;
			else process.env.XDG_RUNTIME_DIR = saved;
			rmSync(join("/dev/shm", `lib-unifi-capture-dead${dead.pid}`), { recursive: true, force: true });
			rmSync(join("/dev/shm", "lib-unifi-capture-live"), { recursive: true, force: true });
		}
	});
});

describe("a late read after the logout is refused and reported, not an exit (lib-unifi#70 r1 should-fix 10)", () => {
	test("a request that arrives during the drain is refused as a late read, and the run still ends 0", async () => {
		const cert = makeCert({ cn: "controller.example", sans: ["controller.example", "127.0.0.1"] });
		const requests = [];
		const listener = await startTestListener({
			cert,
			handler: (req, res) => {
				const path = (req.url ?? "/").split("?")[0];
				requests.push(`${req.method} ${path}`);
				const keys = Object.keys(answers()).sort((a, b) => b.length - a.length);
				const key = keys.find((candidate) => path.endsWith(candidate));
				if (!key) {
					res.writeHead(404, { "content-type": "application/json" });
					res.end("{}");
					return;
				}
				const answer = answers()[key];
				res.writeHead(answer.status, answer.headers);
				res.end(answer.body);
			}
		});
		const envFile = join(scratch, "recorder.env");
		writeFileSync(
			envFile,
			`BASE_URL=${listener.url}\nUNIFI_USERNAME=${CREDENTIALS.username}\nPASSWORD=${CREDENTIALS.password}\nUNIFI_SPKI_PIN=${cert.pin}\nSITE=${SITE}\n`
		);
		const exits = [];
		const logs = [];
		const errors = [];
		try {
			const run = runCapture({
				argv: ["--discover"],
				envFile,
				outRoot: scratch,
				io: { log: (line) => logs.push(String(line)), error: (line) => errors.push(String(line)) },
				exit: (code) => exits.push(code),
				proof: async () => ({ ok: true, failures: [] }),
				launch: async () => ({ close: async () => {} }),
				makeContext: async () => {
					const handlers = [];
					const fakeRoute = {
						request: () => ({
							url: () => `https://capture.invalid/proxy/network/api/s/${SITE}/stat/late`,
							method: () => "GET",
							postData: () => null
						}),
						fulfill: async () => {},
						abort: async () => {}
					};
					return {
						route: async (pattern, handler) => handlers.push(handler),
						unroute: async () => {},
						close: async () => {},
						newPage: async () => ({
							// The teardown's first drain wait goes through the page; the request fires shortly after it resolves —
							// after the logout, before the routes are off.
							goto: async () => {},
							waitForTimeout: async () => {
								// The logout completes shortly after this wait resolves; the request fires just after it, inside the
								// second wait, before the routes are off.
								setTimeout(() => {
									for (const handler of handlers) handler(fakeRoute);
								}, 800);
								await new Promise((resolve) => setTimeout(resolve, 750));
							},
							locator: () => ({ first: () => ({ isVisible: async () => false }) }),
							getByRole: () => ({ count: async () => 0 }),
							getByText: () => ({ first: () => ({ isVisible: async () => false }) })
						})
					};
				}
			});
			const code = await run;
			expect(code).toBe(EXIT.done);
			expect(exits).toEqual([]);
			// The late read is reported as refused, and the run is not an exit 4.
			expect(logs.concat(errors).join("\n")).toContain("refused as late reads");
			expect(logs.concat(errors).join("\n")).not.toContain("the block did not hold");
		} finally {
			await listener.close();
		}
	}, 300000);
});
