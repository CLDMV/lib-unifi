/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/tls-fetch-surface.test.vitest.mjs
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
import { afterEach, describe, expect, test } from "vitest";
import { createPinnedFetch, createUnifi } from "@cldmv/lib-unifi";

/**
 * @fileoverview The pinned fetch is a plain function (CLDMV/lib-unifi#29): nothing is attached to it, and a caller that overwrites
 * properties on it, or on the `fetch` in the instance's context, cannot stop `close()` or a shutdown from settling the calls in
 * flight and closing the agent. Loopback only.
 */

const PIN = "sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const rawServers = [];
const fetchers = [];
const instances = [];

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

/** The error a promise rejects with, or null. */
async function rejection(promise) {
	try {
		await promise;
	} catch (err) {
		return err;
	}
	return null;
}

afterEach(async () => {
	for (const pinned of fetchers.splice(0)) pinned.close();
	for (const unifi of instances.splice(0)) await unifi.slothlet.shutdown().catch(() => {});
	for (const server of rawServers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

describe("the fetch carries nothing but itself", () => {
	test("createPinnedFetch().fetch has no abortAll, and no own property at all besides a function's own", () => {
		const pinned = createPinnedFetch({ spkiPins: [PIN] });
		fetchers.push(pinned);
		expect("abortAll" in pinned.fetch).toBe(false);
		expect(Object.getOwnPropertyNames(pinned.fetch).sort()).toEqual(["length", "name", "prototype"]);
		expect(Object.keys(pinned)).toEqual(["fetch", "close"]);
	});

	test("overwriting properties on the fetch does not stop close() from settling a call in flight", async () => {
		const silent = await silentServer();
		const pinned = createPinnedFetch({ spkiPins: [PIN], connectTimeoutMs: 30000 });
		fetchers.push(pinned);
		for (const name of ["abortAll", "call", "apply", "bind", "name"]) {
			try {
				pinned.fetch[name] = () => {
					throw new Error(`doc-overwritten ${name}`);
				};
			} catch {
				// A property that cannot be written is fine too.
			}
		}
		const call = pinned.fetch(`${silent.url}/`);
		await expect.poll(() => silent.sockets.size, { timeout: 5000 }).toBe(1);
		pinned.close();
		const err = await rejection(call);
		expect(err?.cause?.code).toBe("TRANSPORT_PINNED_FETCH_CLOSED");
		await expect.poll(() => silent.sockets.size, { timeout: 5000 }).toBe(0);
	});

	test("overwriting abortAll on context.unifi.fetch does not make the shutdown throw or leave the agent open", async () => {
		const silent = await silentServer();
		const unifi = await createUnifi({
			baseUrl: silent.url,
			credentials: { apiKey: "doc-api-key" },
			tls: { spkiPins: [PIN] },
			timeoutMs: 60000,
			loginTimeoutMs: 60000
		});
		instances.push(unifi);
		const context = await unifi.slothlet.context.get();
		try {
			context.unifi.fetch.abortAll = () => {
				throw new Error("doc-overwritten abortAll");
			};
		} catch {
			// Not writable on this copy: nothing to overwrite.
		}
		const call = unifi.capabilities();
		await expect.poll(() => silent.sockets.size, { timeout: 5000 }).toBe(1);
		await expect(unifi.slothlet.shutdown()).resolves.not.toThrow();
		instances.length = 0;
		const outcome = await Promise.race([
			call.then(
				() => "settled",
				() => "settled"
			),
			new Promise((resolve) => setTimeout(() => resolve("hung"), 1000))
		]);
		expect(outcome).toBe("settled");
		await expect.poll(() => silent.sockets.size, { timeout: 5000 }).toBe(0);
	});
});
