/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui-run.test.vitest.mjs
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
 * @fileoverview The capture tool's full run and its clicks, against a fake console with a small real UI (DESIGN-70, "Tests"): a
 * discovery run opens on the readonly role, walks the steps by visible words, gets its made-up rows answered by the tool, has its
 * write refused and its shape recorded, and ends with one login, one logout, the output file mode 600, the temp folder gone and
 * nothing of the planted values anywhere. The click rules hold on their own: exact words, exactly one match, the switch rule, and
 * the save only when the form shows a made-up name. These run in `npm run test:capture-ui`; without a browser they fail, not skip.
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeCert } from "./helpers/tls-cert.mjs";
import { startTestListener } from "./capture-ui/listeners.mjs";
import { launchCaptureBrowser, buildContext } from "./capture-ui/browser.mjs";
import { openGate } from "./capture-ui/gate.mjs";
import { wirePage } from "./capture-ui/page.mjs";
import { runCapture, EXIT } from "./capture-ui/run.mjs";
import { STEPS, runStep } from "./capture-ui/clicks.mjs";

const SITE = "example-site";
const CREDENTIALS = { username: "planted-login-user", password: "planted-password-0001" };

/** The made-up rows are random per run; the fake console plants its own real row, which the boundary replaces. */
const REAL_CLIENT = {
	_id: "abcdef0123456789abcdef01",
	mac: "00:00:5e:00:53:a1",
	name: "Planted Person Name",
	hostname: "planted-host.home.arpa",
	is_wired: true,
	network_id: "network-1"
};

/** The shell page: a nav, a hash router, and the views the steps walk through. */
function shellPage() {
	return `<!doctype html><html><head><title>Network</title></head><body>
<nav><a href="#clients">Clients</a></nav><a href="#admins">Admins &amp; Users</a>
<main id="main"></main>
<script>
window.pageFetch = window.fetch.bind(window);
const SITE = ${JSON.stringify(SITE)};
let clients = [];
async function route() {
	const h = location.hash;
	const main = document.getElementById("main");
	if (h === "#clients") {
		const answer = await window.pageFetch("/proxy/network/api/s/" + SITE + "/stat/sta");
		const body = await answer.json();
		clients = body.data;
		main.innerHTML = clients.map((c) => '<a role="row" href="#client-' + c.mac + '">' + c.name + "</a>").join(" | ") + ' | <a href="#history">Offline/History</a>';
	} else if (h.startsWith("#client-")) {
		const c = clients.find((x) => x.mac === h.slice("#client-".length));
		main.innerHTML = "<p>" + (c ? c.name : "") + '</p><a href="#settings">Settings</a>';
	} else if (h === "#settings") {
		const c = clients[0];
		main.innerHTML = "<p>" + c.name + '</p><span role="switch" aria-label="Fixed IP">&#160;</span><button id="save">Save</button>';
	} else if (h === "#admins") {
		await window.pageFetch("/proxy/network/api/s/" + SITE + "/rest/admin");
		main.innerHTML = '<a href="#admins-list">Admins</a>';
	} else if (h === "#admins-list") {
		main.innerHTML = "<p>Admins</p>";
	} else if (h === "#history") {
		await window.pageFetch("/proxy/network/v2/api/site/" + SITE + "/clients/history?within=24&limit=5");
		main.innerHTML = "<p>History</p>";
	}
}
document.addEventListener("click", (event) => {
	if (event.target.id !== "save" || !clients[0]) return;
	window.pageFetch("/proxy/network/api/s/" + SITE + "/rest/user/" + clients[0].mac, { method: "POST", body: JSON.stringify({ use_fixedip: true }) });
});
window.addEventListener("hashchange", route);
route();
</script></body></html>`;
}

/** The fake console's answers, by path suffix. */
const answersFor = () => ({
	"/api/users/self": {
		status: 200,
		headers: { "content-type": "application/json" },
		// The console account says readonly too: the role words count in /api/users/self (lib-unifi#70 r1 should-fix 6).
		body: JSON.stringify({ username: CREDENTIALS.username, role: "readonly", is_super: false })
	},
	"/self": {
		status: 200,
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ role: "readonly", site_role: "readonly" })
	},
	"/stat/sysinfo": {
		status: 200,
		headers: { "content-type": "application/json" },
		body: JSON.stringify([{ version: "9.3.43", hostname: "planted-console-name" }])
	},
	"/rest/networkconf": {
		status: 200,
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ meta: { rc: "ok" }, data: [{ _id: "network-1", ip_subnet: "192.0.2.0/24", name: "planted-network-name" }] })
	},
	"/stat/sta": {
		status: 200,
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ meta: { rc: "ok" }, data: [REAL_CLIENT] })
	},
	"/rest/admin": {
		status: 200,
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ meta: { rc: "ok" }, data: [{ _id: "123456789012345678901234", name: "planted-admin-name", role: "admin" }] })
	},
	"/clients/history": {
		status: 200,
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ meta: { rc: "ok" }, data: [] })
	}
});

let scratch;
beforeEach(() => {
	scratch = mkdtempSync(join(tmpdir(), "capture-run-"));
});
afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

describe("a discovery run against a fake console", () => {
	test("it opens, walks the steps, records the refused write, and ends clean", async () => {
		const cert = makeCert({ cn: "controller.example", sans: ["controller.example", "127.0.0.1"] });
		const requests = [];
		const listener = await startTestListener({
			cert,
			handler: (req, res) => {
				const path = (req.url ?? "/").split("?")[0];
				requests.push(`${req.method} ${path}`);
				if (path === "/") {
					res.writeHead(200, { "content-type": "text/html" });
					res.end(shellPage());
				} else if (path === "/api/auth/login") {
					res.writeHead(200, { "content-type": "application/json", "set-cookie": "TOKEN=made-up-session-token-0001; Path=/" });
					res.end(JSON.stringify({ meta: { rc: "ok" }, csrfToken: "made-up-csrf-token-0001" }));
				} else if (path === "/api/auth/logout") {
					res.writeHead(200, { "content-type": "application/json" });
					res.end(JSON.stringify({ meta: { rc: "ok" } }));
				} else {
					const keys = Object.keys(answersFor()).sort((a, b) => b.length - a.length);
					const key = keys.find((candidate) => path.endsWith(candidate));
					if (!key) {
						res.writeHead(404, { "content-type": "application/json" });
						res.end("{}");
						return;
					}
					const answer = answersFor()[key];
					res.writeHead(answer.status, answer.headers);
					res.end(answer.body);
				}
			}
		});
		const envFile = join(scratch, "recorder.env");
		const { writeFileSync } = await import("node:fs");
		writeFileSync(
			envFile,
			`BASE_URL=${listener.url}\nUNIFI_USERNAME=${CREDENTIALS.username}\nPASSWORD=${CREDENTIALS.password}\nUNIFI_SPKI_PIN=${cert.pin}\nSITE=${SITE}\n`
		);
		const outRoot = mkdtempSync(join(scratch, "out-"));
		const lines = [];
		try {
			const code = await runCapture({
				argv: ["--discover"],
				envFile,
				outRoot,
				io: { log: (l) => lines.push(String(l)), error: (l) => lines.push(String(l)) }
			});
			expect(code, lines.join("\n").slice(0, 2000)).toBe(EXIT.done);

			// The console saw exactly one login and one logout, and no write.
			expect(requests.filter((entry) => entry === "POST /api/auth/login")).toHaveLength(1);
			expect(requests.filter((entry) => entry === "POST /api/auth/logout")).toHaveLength(1);
			expect(requests.filter((entry) => entry.startsWith("POST") && !entry.startsWith("POST /api/auth"))).toEqual([]);

			// The output: one file, mode 600, the role and version, the refused write's shape, and none of the planted values.
			const dir = join(outRoot, "tmp", "capture-ui");
			const files = readdirSync(dir);
			expect(files).toHaveLength(1);
			const outputPath = join(dir, files[0]);
			expect(statSync(outputPath).mode & 0o777).toBe(0o600);
			const output = JSON.parse(readFileSync(outputPath, "utf8"));
			expect(output.role).toBe("readonly");
			expect(output.version).toBe("9.3.43");
			expect(output.requests.some((entry) => entry.path.includes("stat/sta"))).toBe(true);
			const write = output.blocked.find((entry) => entry.method === "POST");
			expect(write).toBeTruthy();
			expect(write.fields.join(" "), JSON.stringify(output.blocked)).toContain("use_fixedip");
			const text = readFileSync(outputPath, "utf8");
			for (const planted of [
				REAL_CLIENT.mac,
				REAL_CLIENT.name,
				REAL_CLIENT.hostname,
				"planted-network-name",
				"planted-admin-name",
				"made-up-session-token-0001",
				"made-up-csrf-token-0001"
			]) {
				expect(text.includes(planted), planted).toBe(false);
			}

			// The made-up rows' ids never reached the console either.
			expect(
				requests.some(
					(entry) => entry.includes("00:00:5e:00:53:01") || entry.includes("00:00:5e:00:53:02") || entry.includes("lib-unifi-capture-")
				)
			).toBe(false);
		} finally {
			await listener.close();
		}
	}, 180000);

	test("the temp folder is gone when the run is over", async () => {
		// The previous run removed its own temp folder; nothing it made is left on /dev/shm.
		const leftovers = readdirSync("/dev/shm").filter((entry) => entry.startsWith("lib-unifi-capture-"));
		expect(leftovers).toEqual([]);
	});
});

describe("what the page gets with an answer", () => {
	test("a renewed cookie, a csrf header, Content-Disposition, Link and Refresh never reach the page", async () => {
		const cert = makeCert({ cn: "controller.example", sans: ["controller.example", "127.0.0.1"] });
		const listener = await startTestListener({
			cert,
			handler: (req, res) => {
				const path = (req.url ?? "/").split("?")[0];
				if (path === "/") {
					res.writeHead(200, { "content-type": "text/html" });
					// The console's own shell carries the session's values inside larger strings (r2 L6): the csrf token in a meta tag,
					// the session cookie's token in a comment. The page must never see either.
					res.end(
						'<!doctype html><html><body><p id="probe">probe</p><meta name="csrf-token" content="renewed-csrf-token-0001"><!-- TOKEN=renewed-session-token-0001 --><script>window.pageFetch = window.fetch.bind(window);</script></body></html>'
					);
				} else if (path === "/api/auth/login") {
					res.writeHead(200, { "content-type": "application/json", "set-cookie": "TOKEN=renewed-session-token-0001; Path=/" });
					res.end(JSON.stringify({ meta: { rc: "ok" }, csrfToken: "renewed-csrf-token-0001" }));
				} else if (path === "/proxy/network/api/s/example-site/stat/sta") {
					res.writeHead(200, {
						"content-type": "application/json",
						"set-cookie": "TOKEN=renewed-session-token-0001; Path=/",
						"x-csrf-token": "renewed-csrf-token-0001",
						"content-disposition": 'attachment; filename="planted.bin"',
						link: "</planted.css>; rel=preload",
						refresh: "1; url=/planted"
					});
					res.end(JSON.stringify({ meta: { rc: "ok" }, data: [{ mac: "00:00:5e:00:53:a1", x_password: "planted-wifi-passphrase-0001" }] }));
				} else {
					res.writeHead(404, { "content-type": "application/json" });
					res.end("{}");
				}
			}
		});
		const browser = await launchCaptureBrowser({});
		try {
			const context = await buildContext(browser, { proxyPort: 1 });
			const gate = openGate({
				baseUrl: listener.url,
				spkiPins: [cert.pin],
				credentials: { username: "u", password: "p" },
				site: "example-site",
				mode: "discover"
			});
			await gate.login();
			const seen = [];
			const boundary = await wirePage({
				context,
				gate,
				site: "example-site",
				mode: "discover",
				isSessionValue: (text) => ["renewed-session-token-0001", "renewed-csrf-token-0001"].includes(text),
				networks: [],
				madeUpIds: [],
				madeUpRows: {},
				onSeen: (entry) => seen.push(entry)
			});
			const page = await context.newPage();
			await page.goto(`${listener.url}/`, { waitUntil: "load", timeout: 60000 });
			const answer = await page.evaluate(async () => {
				const response = await window.pageFetch("/proxy/network/api/s/example-site/stat/sta");
				const headers = {};
				response.headers.forEach((value, name) => {
					headers[name] = value;
				});
				const body = await response.json();
				return { headers, body, cookie: document.cookie, storage: localStorage.length + sessionStorage.length };
			});
			// Only the status, the checked content type and the cache-control reach the page — content-length is the one header
			// the browser layer itself adds, from the masked body's own length, so it is not from the answer.
			expect(Object.keys(answer.headers).sort()).toEqual(["cache-control", "content-length", "content-type"]);
			// The passphrase is replaced in the body; the renewed tokens are nowhere: no header, no cookie, no storage.
			expect(answer.body.data[0].x_password).not.toBe("planted-wifi-passphrase-0001");
			expect(JSON.stringify(answer)).not.toContain("renewed-session-token-0001");
			expect(JSON.stringify(answer)).not.toContain("renewed-csrf-token-0001");
			expect(answer.cookie).toBe("");
			expect(answer.storage).toBe(0);
			// The shell's own text was scrubbed too: neither token is anywhere in the page the browser got (r2 L6).
			const html = await page.content();
			expect(html).not.toContain("renewed-session-token-0001");
			expect(html).not.toContain("renewed-csrf-token-0001");
			await boundary.stop();
			await gate.logout().catch(() => {});
			await context.close();
		} finally {
			await browser.close();
			await listener.close();
		}
	}, 120000);
});

describe("the click rules on their own", () => {
	test("exact words, exactly one match, the switch rule, and the save only for a made-up name", async () => {
		const cert = makeCert({ cn: "controller.example", sans: ["controller.example", "127.0.0.1"] });
		const page = `<!doctype html><html><body>
<a href="#a">Clients</a>
<a href="#b">Settings</a><button>Settings</button>
<label><input type="checkbox"> Fixed IP</label>
<button id="save">Save</button>
<script>window.pageFetch = window.fetch.bind(window);</script>
</body></html>`;
		const listener = await startTestListener({
			cert,
			handler: (req, res) => {
				if ((req.url ?? "/").split("?")[0] === "/") {
					res.writeHead(200, { "content-type": "text/html" });
					res.end(page);
				} else {
					res.writeHead(404, { "content-type": "application/json" });
					res.end("{}");
				}
			}
		});
		const browser = await launchCaptureBrowser({});
		try {
			const context = await browser.newContext({ ignoreHTTPSErrors: true });
			const browserPage = await context.newPage();
			await browserPage.goto(`${listener.url}/`, { waitUntil: "load", timeout: 60000 });

			// A word twice (a link and a button): reported, not clicked.
			let events = await runStep({
				page: browserPage,
				step: { name: "t", actions: [{ click: "Settings" }] },
				ours: [],
				onEvent: undefined
			});
			expect(events).toEqual([{ kind: "word-ambiguous", word: "Settings" }]);
			// A word that is not there: reported, not clicked.
			events = await runStep({ page: browserPage, step: { name: "t", actions: [{ click: "Upgrade" }] }, ours: [] });
			expect(events).toEqual([{ kind: "word-not-found", word: "Upgrade" }]);
			// The switch rule: a checkbox named Fixed IP is not the switch.
			events = await runStep({ page: browserPage, step: { name: "t", actions: [{ toggle: "Fixed IP" }] }, ours: [] });
			expect(events).toEqual([{ kind: "switch-not-found", word: "Fixed IP" }]);
			// A menu word that is only a pressed control is never clicked.
			await browserPage.evaluate(() => {
				const pressed = document.createElement("button");
				pressed.setAttribute("aria-pressed", "true");
				pressed.textContent = "Pressed Control";
				document.body.appendChild(pressed);
			});
			events = await runStep({ page: browserPage, step: { name: "t", actions: [{ click: "Pressed Control" }] }, ours: [] });
			expect(events).toEqual([{ kind: "word-not-found", word: "Pressed Control" }]);
			// The save without a made-up name on the page: skipped.
			events = await runStep({
				page: browserPage,
				step: { name: "t", actions: [{ save: ["Save", "Apply"] }] },
				ours: ["lib-unifi-capture-00000000"]
			});
			expect(events).toEqual([{ kind: "save-skipped", word: "Save", detail: "the form does not show a made-up name or address" }]);
			// The save with a made-up name showing: clicked.
			await browserPage.evaluate(() => {
				const marker = document.createElement("p");
				marker.textContent = "lib-unifi-capture-00000000";
				document.body.appendChild(marker);
			});
			events = await runStep({
				page: browserPage,
				step: { name: "t", actions: [{ save: ["Save", "Apply"] }] },
				ours: ["lib-unifi-capture-00000000"]
			});
			expect(events).toEqual([{ kind: "save-clicked", word: "Save" }]);
			await context.close();
		} finally {
			await browser.close();
			await listener.close();
		}
	}, 120000);

	test("the steps table holds the design's words", () => {
		const byName = Object.fromEntries(STEPS.map((step) => [step.name, step]));
		expect(byName["fixed-ip"].actions.map((action) => action.click ?? action.toggle ?? (action.save ? "save" : "row"))).toEqual([
			"Clients",
			"row",
			"Settings",
			"Fixed IP",
			"save"
		]);
		expect(byName["fixed-ip"].actions.at(-1).save).toEqual(["Save", "Apply"]);
		expect(byName.admins.actions.map((action) => action.click)).toEqual(["Admins & Users", "Admins"]);
		expect(byName.history.actions.map((action) => action.click)).toEqual(["Clients", "Offline/History"]);
		// No step ever clicks restart, upgrade, forget, block or the like.
		for (const step of STEPS) {
			for (const action of step.actions) {
				for (const word of [...(action.save ?? []), ...(action.click ? [action.click] : []), ...(action.toggle ? [action.toggle] : [])]) {
					expect(word).not.toMatch(/restart|upgrade|forget|block|delete|reboot/i);
				}
			}
		}
	});
});

describe("the browser's own environment (DESIGN-70 tests)", () => {
	test("no browser process carries the login in its environment, even when the tool's own does", async () => {
		process.env.UNIFI_USERNAME = "planted-login-user";
		process.env.PASSWORD = "planted-password-0001";
		try {
			const browser = await launchCaptureBrowser({ tmpdir: scratch });
			try {
				// The browser's processes are the ones whose environment carries the temp folder as TMPDIR.
				const ours = [];
				for (const pid of readdirSync("/proc").filter((entry) => /^\d+$/.test(entry))) {
					try {
						const environ = readFileSync(`/proc/${pid}/environ`, "utf8");
						if (environ.includes(scratch)) ours.push(environ);
					} catch {
						// A process that vanished, or one this user may not read: not ours to check.
					}
				}
				expect(ours.length, "the browser's processes were found").toBeGreaterThan(0);
				for (const environ of ours) {
					expect(environ.includes("planted-login-user"), "username").toBe(false);
					expect(environ.includes("planted-password-0001"), "password").toBe(false);
				}
			} finally {
				await browser.close();
			}
		} finally {
			delete process.env.UNIFI_USERNAME;
			delete process.env.PASSWORD;
		}
	}, 60000);
});

describe("the late reads' paths never reach the screen (lib-unifi#70 r2 M2)", () => {
	/** The shell page, plus a poll that keeps asking for the planted client by its real MAC — the page's own polling. */
	function pollingPage() {
		return shellPage().replace(
			"</script>",
			`setInterval(() => { window.pageFetch("/proxy/network/api/s/" + SITE + "/stat/user/${REAL_CLIENT.mac}").catch(() => {}); }, 400);\n</script>`
		);
	}

	test("a poll that lands after the logout prints a masked path, and no planted value reaches stdout or stderr", async () => {
		const cert = makeCert({ cn: "controller.example", sans: ["controller.example", "127.0.0.1"] });
		const requests = [];
		const listener = await startTestListener({
			cert,
			handler: (req, res) => {
				const path = (req.url ?? "/").split("?")[0];
				requests.push(`${req.method} ${path}`);
				if (path === "/") {
					res.writeHead(200, { "content-type": "text/html" });
					res.end(pollingPage());
				} else if (path === "/api/auth/login") {
					res.writeHead(200, { "content-type": "application/json", "set-cookie": "TOKEN=made-up-session-token-0003; Path=/" });
					res.end(JSON.stringify({ meta: { rc: "ok" }, csrfToken: "made-up-csrf-token-0003" }));
				} else if (path === "/api/auth/logout") {
					res.writeHead(200, { "content-type": "application/json" });
					res.end(JSON.stringify({ meta: { rc: "ok" } }));
				} else {
					const keys = Object.keys(answersFor()).sort((a, b) => b.length - a.length);
					const key = keys.find((candidate) => path.endsWith(candidate));
					if (!key) {
						res.writeHead(404, { "content-type": "application/json" });
						res.end("{}");
						return;
					}
					const answer = answersFor()[key];
					res.writeHead(answer.status, answer.headers);
					res.end(answer.body);
				}
			}
		});
		const envFile = join(scratch, "recorder.env");
		const { writeFileSync } = await import("node:fs");
		writeFileSync(
			envFile,
			`BASE_URL=${listener.url}\nUNIFI_USERNAME=${CREDENTIALS.username}\nPASSWORD=${CREDENTIALS.password}\nUNIFI_SPKI_PIN=${cert.pin}\nSITE=${SITE}\n`
		);
		const outRoot = mkdtempSync(join(scratch, "out-"));
		const lines = [];
		try {
			const code = await runCapture({
				argv: ["--discover"],
				envFile,
				outRoot,
				io: { log: (l) => lines.push(String(l)), error: (l) => lines.push(String(l)) }
			});
			expect(code, lines.join("\n").slice(0, 2000)).toBe(EXIT.done);

			// The page polls for the planted client by its real MAC; the gate refuses a real id on a replaced list path, before and
			// after the logout. The screen must never show the MAC: every path the run prints is masked.
			const printed = lines.join("\n");
			for (const planted of [REAL_CLIENT.mac, REAL_CLIENT.name, REAL_CLIENT.hostname, "planted-console-name"]) {
				expect(printed.includes(planted), planted).toBe(false);
			}
		} finally {
			await listener.close();
		}
	}, 180000);
});
