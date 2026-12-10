/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/tls-leak.test.vitest.mjs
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
import { createHttpsFetch } from "../src/lib/tls/https-fetch.mjs";
import { PinnedAgent } from "../src/lib/tls/pinned-agent.mjs";
import { parseSpkiPin } from "../src/lib/tls/pins.mjs";
import { makeCert } from "./helpers/tls-cert.mjs";
import { startTlsServer } from "./helpers/tls-server.mjs";

/**
 * @fileoverview A call that is aborted before its response leaves the in-flight registry (CLDMV/lib-unifi#29). The registry is
 * what `close()` walks, so an entry that stays behind is a request kept alive until the fetch is closed. The count is read
 * through `inFlightCount`, an internal seam of `createHttpsFetch` that the entry does not export. Loopback only.
 */

const ABORTS = 40;
let own;
const servers = [];
const rawServers = [];
const agents = [];

/** Builds the adapter over a fresh pinned agent. */
function adapter() {
	const agent = new PinnedAgent({ pins: [parseSpkiPin(own.pin)], connectTimeoutMs: 30000 });
	agents.push(agent);
	return createHttpsFetch(agent);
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

/** A TLS server that completes the handshake and never answers. */
async function mute() {
	const server = await startTlsServer({ cert: own.cert, key: own.key, handler: () => {} });
	servers.push(server);
	return server;
}

beforeAll(() => {
	own = makeCert({ cn: "controller.example", sans: ["127.0.0.1"] });
});

afterEach(async () => {
	for (const agent of agents.splice(0)) agent.close();
	await Promise.all(servers.splice(0).map((server) => server.close()));
	for (const server of rawServers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

/** Starts `ABORTS` calls, each with its own AbortController, and aborts them all once `ready` holds. */
async function abortMany({ fetch, inFlightCount }, url, ready) {
	const controllers = Array.from({ length: ABORTS }, () => new AbortController());
	const calls = controllers.map((controller) =>
		fetch(`${url}/`, { signal: controller.signal }).then(
			() => "resolved",
			(err) => err.name
		)
	);
	expect(inFlightCount()).toBe(ABORTS);
	await ready();
	for (const controller of controllers) controller.abort();
	const names = await Promise.all(calls);
	expect(new Set(names)).toEqual(new Set(["AbortError"]));
}

describe("S-1: calls aborted before their response", () => {
	test("against a server that never handshakes: the registry is empty right after the aborts", async () => {
		const silent = await silentServer();
		const http = adapter();
		await abortMany(http, silent.url, () => expect.poll(() => silent.sockets.size, { timeout: 5000 }).toBe(ABORTS));
		expect(http.inFlightCount()).toBe(0);
	});

	test("against a server that handshakes and never answers: the registry is empty right after the aborts", async () => {
		const server = await mute();
		const http = adapter();
		await abortMany(http, server.url, () => expect.poll(() => server.stats.requests.length, { timeout: 5000 }).toBe(ABORTS));
		expect(http.inFlightCount()).toBe(0);
	});

	test("the registry stays empty once the stuck handshakes finish or time out, and a later close() has nothing to settle", async () => {
		const silent = await silentServer();
		const agent = new PinnedAgent({ pins: [parseSpkiPin(own.pin)], connectTimeoutMs: 400 });
		agents.push(agent);
		const http = createHttpsFetch(agent);
		await abortMany(http, silent.url, () => expect.poll(() => silent.sockets.size, { timeout: 5000 }).toBe(ABORTS));
		// The agent's own handshake timer fires for every abandoned connection.
		await expect.poll(() => silent.sockets.size, { timeout: 5000 }).toBe(0);
		expect(http.inFlightCount()).toBe(0);
		http.abortAll(new Error("doc-close"));
		expect(http.inFlightCount()).toBe(0);
	});

	test("a call that finishes normally leaves the registry as well", async () => {
		const server = await startTlsServer({ cert: own.cert, key: own.key });
		servers.push(server);
		const http = adapter();
		await (await http.fetch(`${server.url}/`)).text();
		await expect.poll(() => http.inFlightCount(), { timeout: 5000 }).toBe(0);
	});
});
