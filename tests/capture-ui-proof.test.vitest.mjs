/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui-proof.test.vitest.mjs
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
 * @fileoverview The proof's browser tests (DESIGN-70, "Tests"): the proof passes on a good setup; a browser test without any block
 * shows that each attempt does arrive, so the proof's assertions are not vacuous; and the discriminating property the proof relies
 * on holds — with the proxy bypassed, nothing reaches the dead proxy and everything reaches the listener, which is exactly the
 * failure the proof must catch. These run in `npm run test:capture-ui`; without a browser they fail, they do not skip.
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeCert } from "./helpers/tls-cert.mjs";
import { runProof, attemptInPage, ATTEMPTS, PROOF_PAGE } from "./capture-ui/proof.mjs";
import { launchCaptureBrowser, buildContext } from "./capture-ui/browser.mjs";
import { startDeadProxy, startTestListener } from "./capture-ui/listeners.mjs";

let scratch;
beforeEach(() => {
	scratch = mkdtempSync(join(tmpdir(), "capture-proof-"));
});
afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

describe("the proof on a good setup", () => {
	test("every attempt is seen and nothing reaches the listener past its list", async () => {
		const proof = await runProof({ tmpdir: scratch });
		expect(proof.failures, proof.failures.join("\n")).toEqual([]);
		expect(proof.ok).toBe(true);
	}, 120000);
});

describe("a browser test without any block", () => {
	test("each HTTP attempt really arrives: the proof's assertions are not vacuous", async () => {
		const cert = makeCert({ cn: "capture-control.example", sans: ["capture-control.example", "127.0.0.1"] });
		const arrived = [];
		const listener = await startTestListener({
			cert,
			handler: (req, res) => {
				arrived.push(`${req.method} ${(req.url ?? "/").split("?")[0]}`);
				if ((req.url ?? "/").split("?")[0] === "/") {
					res.writeHead(200, { "content-type": "text/html" });
					res.end("<!doctype html><html><body><p>control</p><script>window.pageFetch = window.fetch.bind(window);</script></body></html>");
				} else {
					res.writeHead(404, { "content-type": "application/json" });
					res.end("{}");
				}
			}
		});
		// No dead proxy, no routes, no pinned fetch: the attempts must arrive at the listener.
		const browser = await launchCaptureBrowser({ tmpdir: scratch });
		try {
			const context = await browser.newContext({ ignoreHTTPSErrors: true });
			const page = await context.newPage();
			await page.goto(`${listener.url}/`, { waitUntil: "load", timeout: 60000 });
			const httpAttempts = ATTEMPTS.filter((attempt) => !attempt.proxy && attempt.name !== "redirect-to-write");
			for (const attempt of httpAttempts) await attemptInPage(page, attempt.name);
			await new Promise((resolve) => setTimeout(resolve, 1000));
			for (const attempt of httpAttempts) {
				expect(
					arrived.some((entry) => entry.endsWith(attempt.path)),
					`${attempt.name} arrived`
				).toBe(true);
			}
			await context.close();
		} finally {
			await browser.close();
			await listener.close();
		}
	}, 120000);
});

describe("the discriminating property the proof relies on", () => {
	test("a bypassed proxy: nothing reaches the dead proxy, everything reaches the listener", async () => {
		const cert = makeCert({ cn: "capture-bypass.example", sans: ["capture-bypass.example", "127.0.0.1"] });
		const arrived = [];
		const listener = await startTestListener({
			cert,
			handler: (req, res) => {
				arrived.push(`${req.method} ${(req.url ?? "/").split("?")[0]}`);
				if ((req.url ?? "/").split("?")[0] === "/") {
					res.writeHead(200, { "content-type": "text/html" });
					res.end("<!doctype html><html><body><p>bypass</p><script>window.pageFetch = window.fetch.bind(window);</script></body></html>");
				} else {
					res.writeHead(404, { "content-type": "application/json" });
					res.end("{}");
				}
			}
		});
		const proxy = await startDeadProxy();
		const browser = await launchCaptureBrowser({ tmpdir: scratch });
		try {
			// The context is built without the proxy: the setup the proof must catch.
			const context = await browser.newContext({ ignoreHTTPSErrors: true });
			const page = await context.newPage();
			await page.goto(`${listener.url}/`, { waitUntil: "load", timeout: 60000 });
			for (const name of ["post", "beacon"]) await attemptInPage(page, name);
			await new Promise((resolve) => setTimeout(resolve, 1000));
			expect(proxy.count()).toBe(0);
			expect(arrived.some((entry) => entry.endsWith("/proof-post"))).toBe(true);
			expect(arrived.some((entry) => entry.endsWith("/proof-beacon"))).toBe(true);
			await context.close();
		} finally {
			await browser.close();
			await listener.close();
			await proxy.close();
		}
	}, 120000);
});

describe("the proof fails closed (lib-unifi#70 r1 should-fix 1)", () => {
	test("a context built without the proxy makes the proof fail: the attempts reach the listener", async () => {
		const proof = await runProof({ tmpdir: scratch, contextBuilder: (browser) => buildContext(browser, {}) });
		expect(proof.ok).toBe(false);
		expect(proof.failures.length, proof.failures.join("\n")).toBeGreaterThan(0);
		// With no proxy the unrouted attempts go straight to the listener: the routes-off phase says so.
		expect(proof.failures.join("\n")).toContain("with the routes off, something reached the listener");
	}, 180000);

	test("a context with no route handler makes the proof fail: the attempts are never seen", async () => {
		const proof = await runProof({
			tmpdir: scratch,
			contextBuilder: async (browser, { proxyPort, pageUrl }) => {
				const context = await buildContext(browser, { proxyPort });
				// The proof page's own load is answered locally (its script binds the page's fetch); every other request is left
				// unrouted, which is the setup the proof must catch: the attempts are never seen by any route handler.
				await context.route(`${pageUrl}/*`, (route) =>
					route.fulfill({ status: 200, contentType: "text/html", headers: { "cache-control": "no-store" }, body: PROOF_PAGE })
				);
				return Object.assign(Object.create(context), { route: async () => {}, unroute: async () => {} });
			}
		});
		expect(proof.ok).toBe(false);
		expect(proof.failures.length, proof.failures.join("\n")).toBeGreaterThan(0);
		expect(proof.failures.join("\n")).toContain("the route handler never saw");
	}, 180000);
});
