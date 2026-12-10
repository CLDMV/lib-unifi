/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/tls-shutdown.test.vitest.mjs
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
import { createUnifi } from "@cldmv/lib-unifi";

/**
 * @fileoverview A shutdown with a handshake still pending (CLDMV/lib-unifi#29). Slothlet removes the event listeners a composed
 * instance added when it shuts down, so a request that was aborted before it had a socket (its timeout fired while the
 * handshake was stuck) had no 'error' listener left when the agent was closed. Telling that request its connection was closed
 * then raised an unhandled 'error' and ended the process. Vitest fails the run on an unhandled error, which is the assertion.
 */

const servers = [];
const instances = [];

afterEach(async () => {
	for (const unifi of instances.splice(0)) await unifi.slothlet.shutdown().catch(() => {});
	for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

describe("a shutdown while an aborted request's handshake is still pending", () => {
	test("raises no unhandled error", async () => {
		const sockets = new Set();
		const silent = net.createServer((socket) => {
			sockets.add(socket);
			socket.on("error", () => {});
			socket.on("close", () => sockets.delete(socket));
			socket.resume();
		});
		await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve));
		servers.push(silent);
		const unifi = await createUnifi({
			baseUrl: `https://127.0.0.1:${silent.address().port}`,
			credentials: { apiKey: "doc-api-key" },
			tls: { spkiPins: ["sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="] },
			// The request times out at 300 ms, long before the agent's own handshake timer.
			timeoutMs: 300,
			loginTimeoutMs: 300
		});
		instances.push(unifi);
		// The official probe's request is aborted by its timeout; the probe records why instead of throwing.
		const caps = await unifi.capabilities();
		expect(caps.officialError).not.toBeNull();
		// The handshake of that request is still stuck on the silent server.
		expect(sockets.size).toBe(1);
		await unifi.slothlet.shutdown();
		instances.length = 0;
		await expect.poll(() => sockets.size, { timeout: 5000 }).toBe(0);
		// An 'error' emitted on the abandoned request would surface within a tick or two.
		await new Promise((resolve) => setTimeout(resolve, 200));
	});
});
