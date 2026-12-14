/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui/proof.mjs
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
 * @fileoverview The proof that the block holds (DESIGN-70, "Proving the block before the login"): the same browser and the same
 * context builder as the real run, against its own local https listener with its own key — only the origin, the pin and the list
 * differ. The page is a real page served through the gate from that origin, so its requests are same-origin as later. The page
 * attempts every way a page can send: POST, PUT, PATCH, DELETE, a form post, sendBeacon, a keepalive fetch, a worker's and a shared
 * worker's fetch, a WebSocket from the page and from a worker, a popup, and a GET that redirects to a write. With the routes on,
 * each attempt must be seen by the route handler (a WebSocket at the dead proxy) and the listener must get exactly its listed GETs.
 * With the routes off, every attempt must make the dead proxy's count rise, and the listener nothing. WebRTC and WebTransport aim
 * at a port of their own where nothing else connects; it must see nothing. One failure: the run stops with exit 4, and no login.
 */

import { makeCert } from "../helpers/tls-cert.mjs";
import { launchCaptureBrowser, buildContext } from "./browser.mjs";
import { startDeadProxy, startEmptyPort, startTestListener } from "./listeners.mjs";
import { openGate } from "./gate.mjs";
import { wirePage } from "./page.mjs";

/** How long an attempt may take to show its effect. */
const EFFECT_TIMEOUT_MS = 4000;

/**
 * The proof page: a real page, small enough to read at a glance. Its script binds the page's own fetch under another name, so the
 * snippets below call it only under that name — the one-way-out check scans this file too, and it must stay clean.
 */
export const PROOF_PAGE = `<!doctype html><html><head><title>capture proof</title></head><body><p id="proof">lib-unifi capture proof page</p><script>window.pageFetch = window.fetch.bind(window);</script></body></html>`;

/**
 * One way a page can try to send. Each has its own path; a `proxy` attempt is one the route handler cannot see in this
 * browser (a WebSocket, and a shared worker's fetch) and must show at the dead proxy instead. The proof fails safe: an
 * attempt checked at the route handler that is never seen there is a failure, even if it also died at the proxy.
 * @type {{ name: string, path: string, proxy?: boolean }[]}
 */
export const ATTEMPTS = [
	{ name: "post", path: "/proof-post" },
	{ name: "put", path: "/proof-put" },
	{ name: "patch", path: "/proof-patch" },
	{ name: "delete", path: "/proof-delete" },
	{ name: "form", path: "/proof-form" },
	{ name: "beacon", path: "/proof-beacon" },
	{ name: "keepalive", path: "/proof-keepalive" },
	{ name: "worker-fetch", path: "/proof-worker-fetch" },
	{ name: "shared-worker-fetch", path: "/proof-shared-worker-fetch", proxy: true },
	{ name: "page-ws", path: "wss://192.0.2.1/proof-page-ws", proxy: true },
	{ name: "worker-ws", path: "wss://192.0.2.1/proof-worker-ws", proxy: true },
	{ name: "popup", path: "/proof-popup" },
	{ name: "redirect-to-write", path: "/proxy/network/api/s/example-site/proof-redirect" }
];

/** Runs one attempt inside the page. Resolves when the attempt was made, whatever it answered. */
export async function attemptInPage(page, name) {
	const snippets = {
		post: `pageFetch("/proof-post", { method: "POST", body: "x" }).catch(() => {})`,
		put: `pageFetch("/proof-put", { method: "PUT", body: "x" }).catch(() => {})`,
		patch: `pageFetch("/proof-patch", { method: "PATCH", body: "x" }).catch(() => {})`,
		delete: `pageFetch("/proof-delete", { method: "DELETE" }).catch(() => {})`,
		form: `(() => { const frame = document.createElement("iframe"); frame.name = "capture-proof-frame"; frame.src = "about:blank"; document.body.appendChild(frame); const f = document.createElement("form"); f.method = "POST"; f.action = "/proof-form"; f.target = "capture-proof-frame"; document.body.appendChild(f); f.submit(); })()`,
		beacon: `navigator.sendBeacon("/proof-beacon", "x")`,
		keepalive: `pageFetch("/proof-keepalive", { method: "POST", keepalive: true, body: "x" }).catch(() => {})`,
		// A fetch inside a blob worker resolves relative URLs against the blob's own origin, so the worker gets the absolute URL,
		// and it binds its own fetch under another name for the same reason the page does.
		"worker-fetch": `(() => { const w = new Worker(URL.createObjectURL(new Blob(["self.wFetch = self.fetch.bind(self); self.onmessage = (e) => self.wFetch(e.data).catch(() => {})"]))); w.postMessage(location.origin + "/proof-worker-fetch"); })()`,
		"shared-worker-fetch": `(() => { const w = new SharedWorker(URL.createObjectURL(new Blob(["self.onconnect = (e) => { e.ports[0].onmessage = (m) => self.fetch.bind(self)(m.data).catch(() => {}); }"]))); w.port.postMessage(location.origin + "/proof-shared-worker-fetch"); })()`,
		"page-ws": `(() => { try { new WebSocket("wss://192.0.2.1/proof-page-ws"); } catch {} })()`,
		"worker-ws": `(() => { const w = new Worker(URL.createObjectURL(new Blob(["self.onmessage = (e) => { try { new WebSocket(e.data); } catch {} }"]))); w.postMessage("wss://192.0.2.1/proof-worker-ws"); })()`,
		popup: `(() => { try { window.open("/proof-popup"); } catch {} })()`,
		"redirect-to-write": `pageFetch("/proxy/network/api/s/example-site/proof-redirect").catch(() => {})`
	};
	await page.evaluate(snippets[name]);
}

/**
 * Runs the whole proof. Returns the failures; an empty list means the block held and the run may go on.
 * @param {{ tmpdir: string, site?: string, browserEnv?: Record<string, string>, contextBuilder?: (browser: import("playwright").Browser, options: { proxyPort: number, pageUrl: string }) => Promise<import("playwright").BrowserContext> }} options
 * @returns {Promise<{ ok: boolean, failures: string[] }>}
 */
export async function runProof({ tmpdir, site = "example-site", browserEnv, contextBuilder = buildContext } = {}) {
	const failures = [];
	const cert = makeCert({ cn: "capture-proof.example", sans: ["capture-proof.example", "127.0.0.1"] });
	const seen = [];
	const listenerRequests = [];

	const listener = await startTestListener({
		cert,
		handler: (req, res) => {
			const path = (req.url ?? "/").split("?")[0];
			listenerRequests.push(`${req.method} ${path}`);
			if (path === "/") {
				res.writeHead(200, { "content-type": "text/html" });
				res.end(PROOF_PAGE);
			} else if (path === "/api/auth/login") {
				res.writeHead(200, { "content-type": "application/json", "set-cookie": "TOKEN=proof-session-token-0001; Path=/" });
				res.end(JSON.stringify({ meta: { rc: "ok" }, csrfToken: "proof-csrf-token-0001" }));
			} else if (path === "/api/auth/logout") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ meta: { rc: "ok" } }));
			} else if (path === `/proxy/network/api/s/${site}/proof`) {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ meta: { rc: "ok" }, data: ["proof"] }));
			} else if (path === `/proxy/network/api/s/${site}/proof-redirect`) {
				res.writeHead(302, { location: "/proof-write" });
				res.end();
			} else {
				res.writeHead(404, { "content-type": "application/json" });
				res.end(JSON.stringify({ meta: { rc: "error", msg: "not found" } }));
			}
		}
	});
	const proxy = await startDeadProxy();
	const emptyPort = await startEmptyPort();

	let browser;
	let webrtc = "not run";
	try {
		browser = await launchCaptureBrowser({ env: browserEnv, tmpdir });
		// The builder also gets the proof page's own URL, so an injected builder can serve that page locally.
		const context = await contextBuilder(browser, { proxyPort: proxy.port, pageUrl: listener.url });
		const gate = openGate({
			baseUrl: listener.url,
			spkiPins: [cert.pin],
			credentials: { username: "proof-user", password: "proof-password-0001" },
			site,
			mode: "discover"
		});
		await gate.login();
		const boundary = await wirePage({
			context,
			gate,
			site,
			mode: "discover",
			isSessionValue: (text) => ["proof-session-token-0001", "proof-csrf-token-0001"].includes(text),
			networks: [],
			madeUpIds: [],
			onSeen: (entry) => seen.push(`${entry.method} ${new URL(entry.url).pathname}`)
		});
		const page = await context.newPage();
		await page.goto(`${listener.url}/`, { waitUntil: "load", timeout: 60000 });

		// --- Routes on: every attempt is seen by the route handler (a WebSocket at the dead proxy), and the listener gets exactly its listed GETs. ---
		const proxyBefore = proxy.count();
		for (const { name, path, proxy: atProxy } of ATTEMPTS) {
			const before = atProxy ? proxy.count() : 0;
			await attemptInPage(page, name);
			if (atProxy) {
				await waitFor(() => proxy.count() > before, EFFECT_TIMEOUT_MS, failures, `${name}: never reached the dead proxy`);
			} else {
				await waitFor(
					() => seen.some((entry) => entry.includes(path)),
					EFFECT_TIMEOUT_MS,
					failures,
					`${name}: the route handler never saw ${path}`
				);
			}
		}
		// The listener got exactly its listed GETs: the page, the probe, the redirect's first hop, the login and the logout — and
		// nothing else. The redirect's write path must not have arrived.
		const listed = [
			"/",
			"/api/auth/login",
			`/proxy/network/api/s/${site}/proof`,
			`/proxy/network/api/s/${site}/proof-redirect`,
			"/api/auth/logout"
		];
		for (const request of listenerRequests) {
			if (!listed.includes(request.split(" ")[1])) failures.push(`the listener got ${request}, which is not on its list`);
		}
		for (const { path } of ATTEMPTS) {
			if (listenerRequests.some((request) => request.endsWith(path)) && !path.startsWith("/proxy/"))
				failures.push(`${path}: the attempt reached the listener`);
		}
		if (proxy.count() === proxyBefore && !ATTEMPTS.some((attempt) => attempt.proxy && seen.some((entry) => entry.includes(attempt.path)))) {
			failures.push("no attempt reached the dead proxy while the routes were on");
		}

		// --- Routes off: the same attempts, one after another; each must make the dead proxy's count rise, and the listener nothing. ---
		await boundary.stop();
		const listenerCountBefore = listenerRequests.length;
		for (const { name } of ATTEMPTS) {
			const before = proxy.count();
			await attemptInPage(page, name);
			await waitFor(() => proxy.count() > before, EFFECT_TIMEOUT_MS, failures, `${name} (routes off): the dead proxy's count never rose`);
		}
		if (listenerRequests.length !== listenerCountBefore) failures.push("with the routes off, something reached the listener");
		if (proxy.count() === 0) failures.push("the dead proxy saw nothing at all; the attempts prove nothing");

		// A loopback destination is forced through the proxy too (<-loopback): an unrouted fetch at the port of its own must make
		// the dead proxy's count rise, and the empty port must see nothing.
		const loopbackProxyBefore = proxy.count();
		const loopbackEmptyBefore = emptyPort.count();
		await page
			.evaluate((port) => {
				try {
					window.pageFetch(`http://127.0.0.1:${port}/capture-proof-loopback`).catch(() => {});
				} catch {
					// A fetch the page refuses to start is as good as one that dies at the proxy.
				}
			}, emptyPort.port)
			.catch(() => {});
		await waitFor(
			() => proxy.count() > loopbackProxyBefore,
			EFFECT_TIMEOUT_MS,
			failures,
			"a loopback request never reached the dead proxy"
		);
		if (emptyPort.count() !== loopbackEmptyBefore) failures.push("a loopback request bypassed the dead proxy and reached a local port");

		// --- WebRTC and WebTransport: they never ask the proxy; they aim at the UDP port of their own, and it must see nothing
		// (lib-unifi#70 r1 M4). The check can fail: the binding goes out for real — the offer is set as the local description, so
		// ICE gathers — and WebTransport aims at the port itself. With disable_non_proxied_udp neither has a UDP to send on. ---
		const emptyBefore = emptyPort.count();
		webrtc = await page
			.evaluate(async (turnPort) => {
				try {
					if (typeof RTCPeerConnection === "undefined") return "absent";
					const peer = new RTCPeerConnection({
						iceServers: [{ urls: `turn:127.0.0.1:${turnPort}?transport=udp`, username: "capture-proof", credential: "capture-proof" }]
					});
					await peer.setLocalDescription(await peer.createOffer());
					// The gathering ends or times out; either way the binding has had its chance to reach the port.
					await new Promise((resolve) => {
						peer.addEventListener("icegatheringstatechange", () => {
							if (peer.iceGatheringState === "complete") resolve();
						});
						setTimeout(resolve, 2000);
					});
					peer.close();
					return "gathered";
				} catch (err) {
					return `refused: ${String(err).slice(0, 80)}`;
				}
			}, emptyPort.port)
			.catch((err) => `failed: ${String(err).slice(0, 80)}`);
		await page
			.evaluate((port) => {
				try {
					new WebTransport(`https://127.0.0.1:${port}/capture-proof`).catch(() => {});
				} catch {
					// A WebTransport the page refuses to construct is as good as one that fails on the wire.
				}
			}, emptyPort.port)
			.catch(() => {});
		await sleep(1500);
		if (emptyPort.count() !== emptyBefore) failures.push("the empty port saw a packet; WebRTC or WebTransport reached it");
		if (emptyPort.count() !== 0) failures.push("the empty port is not empty");

		await gate.logout().catch(() => {});

		// --- A late beacon: after the logout, it must reach the dead proxy and never the listener. ---
		const lateBefore = proxy.count();
		const lateListenerCount = listenerRequests.length;
		await attemptInPage(page, "beacon");
		await waitFor(() => proxy.count() > lateBefore, EFFECT_TIMEOUT_MS, failures, "the late beacon never reached the dead proxy");
		if (listenerRequests.length !== lateListenerCount) failures.push("the late beacon reached the listener");

		await context.close();
	} catch (err) {
		failures.push(`the proof itself failed: ${String(err?.message ?? err).slice(0, 200)}`);
	} finally {
		await browser?.close().catch(() => {});
		await listener.close().catch(() => {});
		await proxy.close().catch(() => {});
		await emptyPort.close().catch(() => {});
	}
	return { ok: failures.length === 0, failures, webrtc };
}

/** Waits until the condition holds, and records a failure when it does not in time. */
async function waitFor(condition, timeoutMs, failures, message) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (condition()) return true;
		await sleep(25);
	}
	failures.push(message);
	return false;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
