/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/helpers/tls-server.mjs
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

/**
 * @fileoverview A loopback-only HTTPS test server that counts what reaches it, so a test can prove that
 * nothing was sent: connections, completed handshakes, decrypted application bytes and parsed requests.
 * It binds the loopback address it is given (`127.0.0.1` or `::1`) and never anything else.
 */

import https from "node:https";

/**
 * Starts the server.
 *
 * `stats.bytes` counts decrypted application bytes (a listener on every TLS socket); `stats.requests`
 * lists parsed HTTP requests; `stats.handshakes` lists, per completed handshake, whether the session
 * was resumed and the SNI name the client sent (`false` when it sent none); `stats.closed` counts
 * sockets that have closed; `stats.sni` lists every SNI name a ClientHello carried (recorded as the hello is
 * processed, so it is complete even when the client drops the connection the moment its side of the handshake ends,
 * which a reader that only wants the certificate does; a hello with no SNI records nothing).
 *
 * @param {{
 *   cert: string,
 *   key: string,
 *   host?: string,
 *   port?: number,
 *   tlsOptions?: object,
 *   handler?: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, body: string) => void
 * }} options
 * @returns {Promise<{
 *   url: string, host: string, port: number,
 *   stats: { connections: number, bytes: number, requests: object[], handshakes: { reused: boolean, servername: string|false }[], closed: number, sni: string[] },
 *   openSockets: () => number,
 *   close: () => Promise<void>
 * }>}
 */
export async function startTlsServer({ cert, key, host = "127.0.0.1", port = 0, tlsOptions = {}, handler } = {}) {
	const stats = { connections: 0, bytes: 0, requests: [], handshakes: [], closed: 0, sni: [] };
	const sockets = new Set();
	const server = https.createServer(
		{
			...tlsOptions,
			cert,
			key,
			SNICallback: (name, done) => {
				stats.sni.push(name);
				done(null);
			}
		},
		(req, res) => {
			const chunks = [];
			req.on("data", (chunk) => chunks.push(chunk));
			req.on("end", () => {
				const body = Buffer.concat(chunks).toString("utf8");
				stats.requests.push({ method: req.method, path: req.url, headerNames: Object.keys(req.headers), body });
				if (handler) handler(req, res, body);
				else {
					res.setHeader("content-type", "application/json");
					res.end(JSON.stringify({ ok: true }));
				}
			});
		}
	);
	server.on("connection", (socket) => {
		stats.connections += 1;
		sockets.add(socket);
		socket.on("close", () => {
			sockets.delete(socket);
			stats.closed += 1;
		});
	});
	server.on("secureConnection", (socket) => {
		stats.handshakes.push({ reused: socket.isSessionReused(), servername: socket.servername });
		socket.on("data", (chunk) => {
			stats.bytes += chunk.length;
		});
	});
	// A client that drops the connection mid-handshake is an expected outcome in these tests.
	server.on("tlsClientError", () => {});
	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, host, resolve);
	});
	const bound = server.address().port;
	return {
		url: `https://${host.includes(":") ? `[${host}]` : host}:${bound}`,
		host,
		port: bound,
		stats,
		openSockets: () => sockets.size,
		close: () =>
			new Promise((resolve) => {
				server.close(() => resolve());
				for (const socket of sockets) socket.destroy();
			})
	};
}
