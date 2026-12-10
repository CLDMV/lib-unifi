/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/tls-inflight.test.vitest.mjs
 *	@Date: 2026-12-09T21:00:00-08:00 (1796878800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T21:00:00-08:00 (1796878800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import net from "node:net";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { createPinnedFetch, createUnifi, identifyController } from "@cldmv/lib-unifi";
import { makeCert } from "./helpers/tls-cert.mjs";
import { startTlsServer } from "./helpers/tls-server.mjs";

/**
 * @fileoverview Calls that are still running when the pinned fetch is closed or the instance is shut down, and a body that is
 * cancelled before it is read (CLDMV/lib-unifi#29). Slothlet removes the event listeners of the emitters a composed instance used
 * when it shuts down, so nothing here may depend on a Node 'error' event reaching a listener afterwards: every in-flight call must
 * settle by itself. Vitest fails the run on an unhandled error or rejection, and a crash of the worker, which is the assertion
 * that the process survives. Loopback only.
 */

const WITHIN_MS = 1000;
let own;
const servers = [];
const rawServers = [];
const instances = [];
const fetchers = [];

/** Starts a tracked loopback TLS server. */
async function serve(options = {}) {
	const server = await startTlsServer({ cert: own.cert, key: own.key, ...options });
	servers.push(server);
	return server;
}

/** A TCP server that accepts and never handshakes. */
async function silentServer() {
	const sockets = new Set();
	const server = net.createServer((socket) => {
		sockets.add(socket);
		socket.on("error", () => {});
		socket.on("close", () => sockets.delete(socket));
		socket.resume();
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	rawServers.push(server);
	return { url: `https://127.0.0.1:${server.address().port}`, sockets };
}

/** Composes a tracked pinned instance. */
async function compose(baseUrl) {
	const unifi = await createUnifi({
		baseUrl,
		credentials: { apiKey: "doc-api-key" },
		tls: { spkiPins: [own.pin] },
		timeoutMs: 60000,
		loginTimeoutMs: 60000
	});
	instances.push(unifi);
	return unifi;
}

/** What a promise settles to, with a bound on the wait. */
async function settlesWithin(promise, ms) {
	let timer;
	const timeout = new Promise((resolve) => {
		timer = setTimeout(() => resolve({ status: "hung" }), ms);
	});
	const outcome = await Promise.race([
		promise.then(
			(value) => ({ status: "resolved", value }),
			(reason) => ({ status: "rejected", reason })
		),
		timeout
	]);
	clearTimeout(timer);
	return outcome;
}

/** The error a promise rejects with, or null. */
async function rejection(promise) {
	try {
		await promise;
	} catch (err) {
		return err;
	}
	return null;
}

beforeAll(() => {
	own = makeCert({ cn: "controller.example", sans: ["127.0.0.1"] });
});

afterEach(async () => {
	for (const pinned of fetchers.splice(0)) pinned.close();
	for (const unifi of instances.splice(0)) await unifi.slothlet.shutdown().catch(() => {});
	await Promise.all(servers.splice(0).map((server) => server.close()));
	for (const server of rawServers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

describe("M-1: slothlet.shutdown() with a call in flight", () => {
	/** Starts capabilities(), waits for `ready`, shuts down, and returns how the call settled. */
	async function shutDownDuring(unifi, ready) {
		const call = unifi.capabilities();
		await ready();
		const started = Date.now();
		await unifi.slothlet.shutdown();
		instances.length = 0;
		const outcome = await settlesWithin(call, WITHIN_MS);
		// An 'error' emitted after the listeners are gone would surface within a tick or two of the shutdown.
		await new Promise((resolve) => setTimeout(resolve, 250));
		return { outcome, took: Date.now() - started };
	}

	test("a handshake that is still pending (nobody aborted it)", async () => {
		const silent = await silentServer();
		const unifi = await compose(silent.url);
		const { outcome } = await shutDownDuring(unifi, () => expect.poll(() => silent.sockets.size, { timeout: 5000 }).toBe(1));
		expect(outcome.status).not.toBe("hung");
		await expect.poll(() => silent.sockets.size, { timeout: 5000 }).toBe(0);
	});

	test("a request that was sent and is waiting for its answer", async () => {
		const server = await serve({ handler: () => {} });
		const unifi = await compose(server.url);
		const { outcome } = await shutDownDuring(unifi, () => expect.poll(() => server.stats.requests.length, { timeout: 5000 }).toBe(1));
		expect(outcome.status).not.toBe("hung");
		await expect.poll(() => server.openSockets(), { timeout: 5000 }).toBe(0);
	});

	test("a body that is half read", async () => {
		const server = await serve({
			handler: (_req, res) => {
				res.writeHead(200, { "content-type": "application/json", "content-length": "1000" });
				res.write('{"applicationVersion":');
			}
		});
		const unifi = await compose(server.url);
		const { outcome } = await shutDownDuring(unifi, () => expect.poll(() => server.stats.requests.length, { timeout: 5000 }).toBe(1));
		expect(outcome.status).not.toBe("hung");
		await expect.poll(() => server.openSockets(), { timeout: 5000 }).toBe(0);
	});
});

describe("M-1: closing the pinned fetch with calls in flight (no slothlet)", () => {
	test("a pending handshake rejects with TypeError('fetch failed') whose cause is TRANSPORT_PINNED_FETCH_CLOSED, at once", async () => {
		const silent = await silentServer();
		const pinned = createPinnedFetch({ spkiPins: [own.pin], connectTimeoutMs: 30000 });
		fetchers.push(pinned);
		const call = pinned.fetch(`${silent.url}/`);
		await expect.poll(() => silent.sockets.size, { timeout: 5000 }).toBe(1);
		const started = Date.now();
		pinned.close();
		const err = await rejection(call);
		expect(Date.now() - started).toBeLessThan(WITHIN_MS);
		expect(err).toBeInstanceOf(TypeError);
		expect(err.message).toBe("fetch failed");
		expect(err.cause?.code).toBe("TRANSPORT_PINNED_FETCH_CLOSED");
	});

	test("a body being read errors with TypeError('terminated') and the same cause", async () => {
		const server = await serve({
			handler: (_req, res) => {
				res.writeHead(200, { "content-length": "1000" });
				res.write("first part");
			}
		});
		const pinned = createPinnedFetch({ spkiPins: [own.pin] });
		fetchers.push(pinned);
		const res = await pinned.fetch(`${server.url}/`);
		const reading = rejection(res.text());
		await new Promise((resolve) => setTimeout(resolve, 100));
		pinned.close();
		const err = await reading;
		expect(err).toBeInstanceOf(TypeError);
		expect(err.message).toBe("terminated");
		expect(err.cause?.code).toBe("TRANSPORT_PINNED_FETCH_CLOSED");
	});

	test("close() is safe to repeat and a finished call is not touched", async () => {
		const server = await serve();
		const pinned = createPinnedFetch({ spkiPins: [own.pin] });
		fetchers.push(pinned);
		expect(await (await pinned.fetch(`${server.url}/`)).json()).toEqual({ ok: true });
		pinned.close();
		pinned.close();
	});
});

describe("M-2: a body that is cancelled before it is read", () => {
	test.each([
		["a small body", "x".repeat(7), 0],
		["a small body that arrives after the cancel", "x".repeat(7), 80],
		["a 5 MB body", "x".repeat(5 * 1024 * 1024), 0],
		["a 5 MB body that starts after the cancel", "x".repeat(5 * 1024 * 1024), 80]
	])("cancel() on %s resolves, raises nothing, and releases the connection", async (_label, text, delayMs) => {
		const server = await serve({
			handler: (_req, res) => {
				res.writeHead(200, { "content-length": String(text.length) });
				res.flushHeaders();
				setTimeout(() => res.end(text), delayMs);
			}
		});
		const pinned = createPinnedFetch({ spkiPins: [own.pin] });
		fetchers.push(pinned);
		const res = await pinned.fetch(`${server.url}/`);
		await res.body.cancel();
		await res.body.cancel();
		await new Promise((resolve) => setTimeout(resolve, 250));
		// The connection of a cancelled body is not reused: the next call opens its own.
		expect(await (await pinned.fetch(`${server.url}/`)).text()).toHaveLength(text.length);
	});

	test("cancel(reason) after one read, and a reader released early, raise nothing", async () => {
		const server = await serve({ handler: (_req, res) => res.end("y".repeat(200000)) });
		const pinned = createPinnedFetch({ spkiPins: [own.pin] });
		fetchers.push(pinned);
		const res = await pinned.fetch(`${server.url}/`);
		const reader = res.body.getReader();
		expect((await reader.read()).done).toBe(false);
		await reader.cancel(new Error("doc-reason"));
		await new Promise((resolve) => setTimeout(resolve, 150));
	});

	test.each([
		[
			"a 302 root",
			(_req, res) => ((res.statusCode = 302), res.setHeader("location", "/manage"), res.end("Found. Redirecting to /manage")),
			"unknown"
		],
		["a 401 root", (_req, res) => ((res.statusCode = 401), res.end("Unauthorized")), "not-unifi"]
	])("identifyController with pins against %s answers %s", async (_label, handler, kind) => {
		const server = await serve({ handler });
		const found = await identifyController({ baseUrl: server.url, tls: { spkiPins: [own.pin] }, timeoutMs: 5000 });
		expect(found.kind).toBe(kind);
		await new Promise((resolve) => setTimeout(resolve, 150));
	});
});
