/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui/listeners.mjs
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
 * @fileoverview The capture tool's two local listeners (DESIGN-70): the dead proxy, and the port that must see nothing. They can
 * only listen. The dead proxy counts what connects to it and scans what passes for the tool's own proof names — it writes nothing
 * of what it receives, and no byte of it leaves this file. The empty port counts too; the proof requires its count to stay at zero.
 */

import { createServer } from "node:net";
import { createServer as createHttpsServer } from "node:https";

/**
 * The dead proxy: the browser's only network setting. It accepts, counts, and destroys every socket; it never forwards, never
 * answers, and records nothing but counts and the proof names it was given.
 * @param {{ names?: string[] }} options the proof names to count (their bytes are never recorded)
 * @returns {{ port: number, count: () => number, seen: (name: string) => number, close: () => Promise<void> }}
 */
export function startDeadProxy({ names = [] } = {}) {
	let connections = 0;
	const hits = Object.fromEntries(names.map((name) => [name, 0]));
	const server = createServer((socket) => {
		connections++;
		socket.on("data", (chunk) => {
			const text = chunk.toString("latin1");
			for (const name of names) if (text.includes(name)) hits[name]++;
		});
		// Refuse everything: the socket is destroyed as soon as it has been counted.
		socket.destroy();
	});
	server.on("error", () => {});
	return listenOn(server, { count: () => connections, seen: (name) => hits[name] ?? 0 });
}

/**
 * The port where nothing may ever connect: WebRTC and WebTransport aim here, and the proof requires the count to stay at zero.
 * @returns {{ port: number, count: () => number, close: () => Promise<void> }}
 */
export function startEmptyPort() {
	let connections = 0;
	const server = createServer((socket) => {
		connections++;
		socket.destroy();
	});
	server.on("error", () => {});
	return listenOn(server, { count: () => connections });
}

/**
 * The proof's test listener: a local https origin with its own key, for the proof page. It counts its requests; the proof asserts
 * that exactly its listed GETs arrive, and that nothing the page does reaches it past the routes.
 * @param {{ cert: { cert: string, key: string }, handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void }} options
 * @returns {{ port: number, count: () => number, close: () => Promise<void> }}
 */
export function startTestListener({ cert, handler }) {
	let requests = 0;
	const server = createHttpsServer({ cert: cert.cert, key: cert.key }, (req, res) => {
		requests++;
		handler(req, res);
	});
	return listenOn(server, { count: () => requests });
}

/** Listens once on 127.0.0.1, and returns the counters beside the port. */
function listenOn(server, counters) {
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			resolve({
				port,
				url: `https://127.0.0.1:${port}`,
				...counters,
				close: () =>
					new Promise((done) => {
						server.closeAllConnections?.();
						server.close(() => done());
					})
			});
		});
	});
}
