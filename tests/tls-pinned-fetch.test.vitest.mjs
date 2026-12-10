/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/tls-pinned-fetch.test.vitest.mjs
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

import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { createHash, X509Certificate } from "node:crypto";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { gzipSync } from "node:zlib";
import { createPinnedFetch } from "@cldmv/lib-unifi";
import { isUnifiError } from "../src/lib/errors.mjs";
import { parseSpkiPin } from "../src/lib/tls/pins.mjs";
import { verifyPeer } from "../src/lib/tls/pinned-agent.mjs";
import { makeCert } from "./helpers/tls-cert.mjs";
import { startTlsServer } from "./helpers/tls-server.mjs";

/**
 * @fileoverview `createPinnedFetch` against loopback HTTPS servers with generated certificates
 * (CLDMV/lib-unifi#29). The pin is the only trust: the tests prove the right key is served, the wrong
 * key is refused before one byte of the request is sent, and that names, validity, the CA chain,
 * resumed sessions, redirects and plain http cannot get around it. Nothing leaves the loopback.
 */

const OTHER_PIN = `sha256/${createHash("sha256").update("another key").digest("base64")}`;

let own;
const servers = [];
const fetchers = [];

/** Starts a tracked loopback server. */
async function serve(cert, options = {}) {
	const server = await startTlsServer({ cert: cert.cert, key: cert.key, ...options });
	servers.push(server);
	return server;
}

/** Builds a tracked pinned fetch. */
function pinnedFor(spkiPins, options = {}) {
	const pinned = createPinnedFetch({ spkiPins, ...options });
	fetchers.push(pinned);
	return pinned;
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
	own = makeCert({ cn: "controller.example", sans: ["127.0.0.1", "localhost"] });
});

afterEach(async () => {
	for (const pinned of fetchers.splice(0)) pinned.close();
	await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe("the pin decides", () => {
	test("the right pin: 200 and the body is readable", async () => {
		const server = await serve(own);
		const { fetch } = pinnedFor([own.pin]);
		const res = await fetch(`${server.url}/hello`);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true });
		expect(server.stats.requests).toHaveLength(1);
		expect(server.stats.requests[0].path).toBe("/hello");
	});

	test("the wrong pin: TlsPinError before one byte of the request is sent", async () => {
		const server = await serve(own);
		const { fetch } = pinnedFor([OTHER_PIN]);
		const err = await rejection(
			fetch(`${server.url}/api/login`, {
				method: "POST",
				headers: { "X-API-KEY": "doc-api-key", "Content-Type": "application/json" },
				body: JSON.stringify({ username: "doc-user", password: "doc-password" })
			})
		);
		expect(err?.name).toBe("TlsPinError");
		expect(err.code).toBe("TLS_PIN_MISMATCH");
		expect(isUnifiError(err, "TLS_PIN_MISMATCH")).toBe(true);
		expect(err.observedPin).toBe(own.pin);
		expect(err.host).toBe("127.0.0.1");
		expect(err.port).toBe(server.port);
		expect(err.message).toContain(own.pin);
		expect(err.message).not.toContain(OTHER_PIN);
		// The handshake finished on the server's side, and nothing more reached it.
		expect(server.stats.requests).toHaveLength(0);
		expect(server.stats.bytes).toBe(0);
	});

	test("the counter is real: an accepted request does put decrypted bytes on the server", async () => {
		const server = await serve(own);
		const { fetch } = pinnedFor([own.pin]);
		await (await fetch(`${server.url}/`, { method: "POST", body: "doc-body" })).text();
		expect(server.stats.bytes).toBeGreaterThan(0);
	});

	test.each([
		["[wrong, right]", (right) => [OTHER_PIN, right]],
		["[right, wrong]", (right) => [right, OTHER_PIN]]
	])("a rotation list %s accepts the connection", async (_label, build) => {
		const server = await serve(own);
		const { fetch } = pinnedFor(build(own.pin));
		expect((await fetch(`${server.url}/`)).status).toBe(200);
	});

	test("rotation: the server comes back on a new key; [old, new] still connects and [old] alone refuses", async () => {
		const oldKey = makeCert({ cn: "controller.example", sans: ["127.0.0.1"] });
		const newKey = makeCert({ cn: "controller.example", sans: ["127.0.0.1"] });
		const first = await startTlsServer({ cert: oldKey.cert, key: oldKey.key });
		const { port } = first;
		const both = pinnedFor([oldKey.pin, newKey.pin]);
		const oldOnly = pinnedFor([oldKey.pin]);
		expect((await both.fetch(`${first.url}/`)).status).toBe(200);
		expect((await oldOnly.fetch(`${first.url}/`)).status).toBe(200);
		await first.close();
		const second = await serve(newKey, { port });
		expect((await both.fetch(`${second.url}/`)).status).toBe(200);
		const err = await rejection(oldOnly.fetch(`${second.url}/`));
		expect(err?.code).toBe("TLS_PIN_MISMATCH");
		expect(err.observedPin).toBe(newKey.pin);
	});

	test("a plain default fetch refuses the same self-signed certificate (no library code involved)", async () => {
		const server = await serve(own);
		const err = await rejection(fetch(`${server.url}/`));
		expect(err).toBeInstanceOf(Error);
		expect(server.stats.requests).toHaveLength(0);
	});
});

describe("names, validity and the CA chain are not the trust", () => {
	const ca = makeCert({ cn: "ca.example", isCA: true });
	const signed = makeCert({ cn: "controller.example", sans: ["127.0.0.1", "localhost"], issuer: "ca.example", issuerKey: ca.privateKey });

	test("a CA-valid certificate and the wrong pin: refused, nothing sent", async () => {
		const server = await serve(signed);
		// A side connection proves the chain really validates, so the refusal below is the pin's doing.
		const authorized = await new Promise((resolve, reject) => {
			const socket = tls.connect({ host: server.host, port: server.port, ca: ca.cert }, () => {
				resolve(socket.authorized);
				socket.destroy();
			});
			socket.once("error", reject);
		});
		expect(authorized).toBe(true);
		const { fetch } = pinnedFor([OTHER_PIN]);
		const err = await rejection(fetch(`${server.url}/`));
		expect(err?.code).toBe("TLS_PIN_MISMATCH");
		expect(server.stats.requests).toHaveLength(0);
		expect(server.stats.bytes).toBe(0);
	});

	test("a CA-valid certificate and the right pin: 200 (the CA status is irrelevant)", async () => {
		const server = await serve(signed);
		const { fetch } = pinnedFor([signed.pin]);
		expect((await fetch(`${server.url}/`)).status).toBe(200);
	});

	test("a certificate for another name served on 127.0.0.1, with the right pin: 200", async () => {
		const elsewhere = makeCert({ cn: "other.example", sans: ["other.example"] });
		const server = await serve(elsewhere);
		const { fetch } = pinnedFor([elsewhere.pin]);
		expect((await fetch(`${server.url}/`)).status).toBe(200);
	});

	test("an expired self-signed certificate with the right pin: 200", async () => {
		const expired = makeCert({ cn: "controller.example", sans: ["127.0.0.1"], notBefore: new Date(Date.now() - 3 * 86400000), days: 1 });
		expect(new X509Certificate(expired.cert).validToDate.getTime()).toBeLessThan(Date.now());
		const server = await serve(expired);
		const { fetch } = pinnedFor([expired.pin]);
		expect((await fetch(`${server.url}/`)).status).toBe(200);
	});
});

describe("SNI and address forms", () => {
	test("an IP literal sends no SNI", async () => {
		const server = await serve(own);
		const { fetch } = pinnedFor([own.pin]);
		await fetch(`${server.url}/`);
		expect(server.stats.handshakes.map((handshake) => handshake.servername)).toEqual([false]);
	});

	test("localhost sends its name", async () => {
		const server = await serve(own);
		const { fetch } = pinnedFor([own.pin]);
		await fetch(`https://localhost:${server.port}/`);
		expect(server.stats.handshakes.map((handshake) => handshake.servername)).toEqual(["localhost"]);
	});

	test("an IPv6 loopback literal works", async ({ skip }) => {
		let server;
		try {
			server = await serve(own, { host: "::1" });
		} catch (err) {
			if (err?.code === "EADDRNOTAVAIL" || err?.code === "EAFNOSUPPORT") skip(`no IPv6 loopback in this environment (${err.code})`);
			throw err;
		}
		const { fetch } = pinnedFor([own.pin]);
		expect((await fetch(`${server.url}/`)).status).toBe(200);
	});
});

describe("no TLS session is ever resumed", () => {
	test("three fresh connections from one pinned fetch: none resumes a session", async () => {
		const server = await serve(own, {
			handler: (_req, res) => {
				res.setHeader("connection", "close");
				res.end("ok");
			}
		});
		const { fetch } = pinnedFor([own.pin]);
		for (let i = 0; i < 3; i++) expect(await (await fetch(`${server.url}/`)).text()).toBe("ok");
		expect(server.stats.handshakes).toHaveLength(3);
		expect(server.stats.handshakes.map((handshake) => handshake.reused)).toEqual([false, false, false]);
	});

	/** Connects and returns a session ticket (TLS 1.2 gives it at once, TLS 1.3 in a later event). */
	async function sessionFrom(server, version) {
		return new Promise((resolve, reject) => {
			const socket = tls.connect({
				host: server.host,
				port: server.port,
				rejectUnauthorized: false,
				minVersion: version,
				maxVersion: version
			});
			socket.once("session", (session) => {
				socket.destroy();
				resolve(session);
			});
			socket.once("error", reject);
		});
	}

	/** Connects offering `session`. */
	async function resume(server, session, version) {
		return new Promise((resolve, reject) => {
			const socket = tls.connect(
				{ host: server.host, port: server.port, rejectUnauthorized: false, session, minVersion: version, maxVersion: version },
				() => resolve(socket)
			);
			socket.once("error", reject);
		});
	}

	test.each([["TLSv1.2"], ["TLSv1.3"]])("a real resumed %s socket has no certificate to hash: refused", async (version) => {
		const server = await serve(own);
		const session = await sessionFrom(server, version);
		const socket = await resume(server, session, version);
		try {
			expect(socket.isSessionReused()).toBe(true);
			const failure = verifyPeer(socket, [parseSpkiPin(own.pin)], { host: server.host, port: server.port });
			expect(failure?.name).toBe("TlsPinError");
			expect(failure.code).toBe("TLS_PIN_NO_CERTIFICATE");
		} finally {
			socket.destroy();
		}
	});

	test("a reused session is refused even if a certificate were present", () => {
		const certificate = new X509Certificate(own.cert);
		const socket = { isSessionReused: () => true, getPeerX509Certificate: () => certificate };
		const failure = verifyPeer(socket, [parseSpkiPin(own.pin)], { host: "127.0.0.1", port: 443 });
		expect(failure?.code).toBe("TLS_PIN_NO_CERTIFICATE");
	});
});

describe("verifyPeer", () => {
	const where = { host: "127.0.0.1", port: 443 };

	test("a matching pin gives null, a non-matching one a mismatch that names the observed pin", () => {
		const socket = { isSessionReused: () => false, getPeerX509Certificate: () => new X509Certificate(own.cert) };
		expect(verifyPeer(socket, [parseSpkiPin(own.pin)], where)).toBeNull();
		const failure = verifyPeer(socket, [parseSpkiPin(OTHER_PIN)], where);
		expect(failure?.code).toBe("TLS_PIN_MISMATCH");
		expect(failure.observedPin).toBe(own.pin);
	});

	test("no peer certificate: TLS_PIN_NO_CERTIFICATE", () => {
		const socket = { isSessionReused: () => false, getPeerX509Certificate: () => undefined };
		expect(verifyPeer(socket, [parseSpkiPin(own.pin)], where)?.code).toBe("TLS_PIN_NO_CERTIFICATE");
	});

	test("a certificate that cannot be read becomes TLS_PIN_NO_CERTIFICATE, never an exception", () => {
		const socket = {
			isSessionReused: () => false,
			getPeerX509Certificate: () => {
				throw new Error("unreadable certificate");
			}
		};
		expect(verifyPeer(socket, [parseSpkiPin(own.pin)], where)?.code).toBe("TLS_PIN_NO_CERTIFICATE");
	});
});

describe("connections", () => {
	test("two requests on one pinned fetch share one verified connection", async () => {
		const server = await serve(own);
		const { fetch } = pinnedFor([own.pin]);
		await (await fetch(`${server.url}/a`)).text();
		await (await fetch(`${server.url}/b`)).text();
		expect(server.stats.requests).toHaveLength(2);
		expect(server.stats.connections).toBe(1);
		expect(server.stats.handshakes).toHaveLength(1);
	});

	test("concurrent requests on a mismatching key each get their own TlsPinError", async () => {
		const server = await serve(own);
		const { fetch } = pinnedFor([OTHER_PIN]);
		const settled = await Promise.allSettled([fetch(`${server.url}/a`), fetch(`${server.url}/b`), fetch(`${server.url}/c`)]);
		const errors = settled.map((entry) => entry.reason);
		expect(settled.every((entry) => entry.status === "rejected")).toBe(true);
		expect(errors.every((err) => err?.code === "TLS_PIN_MISMATCH" && err.observedPin === own.pin)).toBe(true);
		expect(new Set(errors).size).toBe(3);
		expect(server.stats.requests).toHaveLength(0);
	});

	test("a timeout signal aborts a connect that never handshakes", async () => {
		const sockets = new Set();
		const silent = net.createServer((socket) => {
			sockets.add(socket);
			socket.on("close", () => sockets.delete(socket));
			socket.on("error", () => {});
			socket.resume();
		});
		await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve));
		const { fetch } = pinnedFor([own.pin]);
		const started = Date.now();
		try {
			const err = await rejection(fetch(`https://127.0.0.1:${silent.address().port}/`, { signal: AbortSignal.timeout(300) }));
			expect(err?.name).toBe("TimeoutError");
			expect(Date.now() - started).toBeLessThan(5000);
		} finally {
			for (const socket of sockets) socket.destroy();
			await new Promise((resolve) => silent.close(resolve));
		}
	});
});

describe("what the pinned fetch refuses to do", () => {
	test("an http:// URL is refused in connect and nothing is sent", async () => {
		let plainRequests = 0;
		let plainConnections = 0;
		const plain = http.createServer((_req, res) => {
			plainRequests += 1;
			res.end("plain");
		});
		plain.on("connection", () => {
			plainConnections += 1;
		});
		await new Promise((resolve) => plain.listen(0, "127.0.0.1", resolve));
		try {
			const { fetch } = pinnedFor([own.pin]);
			const err = await rejection(fetch(`http://127.0.0.1:${plain.address().port}/`, { headers: { "X-API-KEY": "doc-api-key" } }));
			expect(err?.name).toBe("TlsPinError");
			expect(err.code).toBe("TLS_PIN_NOT_HTTPS");
			expect(plainRequests).toBe(0);
			expect(plainConnections).toBe(0);
		} finally {
			plain.closeAllConnections();
			await new Promise((resolve) => plain.close(resolve));
		}
	});

	test('redirect: "follow" is refused before any connection', async () => {
		const server = await serve(own);
		const { fetch } = pinnedFor([own.pin]);
		const err = await rejection(fetch(`${server.url}/`, { redirect: "follow" }));
		expect(err?.name).toBe("ValidationError");
		expect(err.code).toBe("VALIDATION_PINNED_REDIRECT");
		expect(server.stats.connections).toBe(0);
	});

	test("an unknown redirect mode is refused too", async () => {
		const server = await serve(own);
		const { fetch } = pinnedFor([own.pin]);
		expect((await rejection(fetch(`${server.url}/`, { redirect: "manual-ish" })))?.code).toBe("VALIDATION_PINNED_REDIRECT");
		expect(server.stats.connections).toBe(0);
	});

	test('redirect: "error" is kept: a 3xx rejects instead of being followed', async () => {
		const server = await serve(own, {
			handler: (_req, res) => {
				res.statusCode = 302;
				res.setHeader("location", "https://redirect-target.example/");
				res.end();
			}
		});
		const { fetch } = pinnedFor([own.pin]);
		const err = await rejection(fetch(`${server.url}/`, { redirect: "error" }));
		expect(err).toBeInstanceOf(TypeError);
		expect(err.message).toBe("fetch failed");
		expect(server.stats.requests).toHaveLength(1);
	});

	test("with no redirect option a 302 comes back as the 302 and is not followed", async () => {
		const server = await serve(own, {
			handler: (_req, res) => {
				res.statusCode = 302;
				res.setHeader("location", "https://redirect-target.example/");
				res.end();
			}
		});
		const { fetch } = pinnedFor([own.pin]);
		const res = await fetch(`${server.url}/`);
		expect(res.status).toBe(302);
		expect(res.ok).toBe(false);
		expect(res.redirected).toBe(false);
		expect(res.type).not.toBe("opaqueredirect");
		expect(res.headers.get("location")).toBe("https://redirect-target.example/");
		expect(server.stats.requests).toHaveLength(1);
	});

	test("a Request object is refused: its own redirect mode and headers would bypass the checks", async () => {
		const server = await serve(own);
		const { fetch } = pinnedFor([own.pin]);
		const err = await rejection(fetch(new Request(`${server.url}/`)));
		expect(err?.name).toBe("ValidationError");
		expect(err.code).toBe("VALIDATION_PINNED_INPUT");
		expect(server.stats.connections).toBe(0);
	});

	test("a URL object is accepted", async () => {
		const server = await serve(own);
		const { fetch } = pinnedFor([own.pin]);
		expect((await fetch(new URL(`${server.url}/`))).status).toBe(200);
	});

	test.each([["dispatcher"], ["agent"]])("init.%s set to a lenient https.Agent is ignored: a mismatch still refuses", async (key) => {
		const server = await serve(own);
		const { fetch } = pinnedFor([OTHER_PIN]);
		const lenient = new https.Agent({ rejectUnauthorized: false });
		try {
			const err = await rejection(fetch(`${server.url}/`, { [key]: lenient }));
			expect(err?.code).toBe("TLS_PIN_MISMATCH");
			expect(server.stats.requests).toHaveLength(0);
			expect(server.stats.bytes).toBe(0);
		} finally {
			lenient.destroy();
		}
	});

	test("a Buffer body is refused before any connection", async () => {
		const server = await serve(own);
		const { fetch } = pinnedFor([own.pin]);
		const err = await rejection(fetch(`${server.url}/`, { method: "POST", body: Buffer.from("doc-body") }));
		expect(err?.name).toBe("ValidationError");
		expect(err.code).toBe("VALIDATION_PINNED_BODY");
		expect(server.stats.connections).toBe(0);
	});

	test("init.credentials is accepted and ignored", async () => {
		const server = await serve(own);
		const { fetch } = pinnedFor([own.pin]);
		expect((await fetch(`${server.url}/`, { credentials: "omit" })).status).toBe(200);
	});
});

describe("the mismatch holds on TLS 1.2 and TLS 1.3 servers, under concurrency", () => {
	test.each([["TLSv1.2"], ["TLSv1.3"]])(
		"50 concurrent POSTs with a body and an API key against a %s server: 0 requests, 0 decrypted bytes",
		async (version) => {
			const server = await serve(own, { tlsOptions: { minVersion: version, maxVersion: version } });
			const { fetch } = pinnedFor([OTHER_PIN]);
			const settled = await Promise.allSettled(
				Array.from({ length: 50 }, (_, index) =>
					fetch(`${server.url}/api/${index}`, {
						method: "POST",
						headers: { "X-API-KEY": "doc-api-key", "Content-Type": "application/json" },
						body: JSON.stringify({ filler: "x".repeat(2000) })
					})
				)
			);
			const errors = settled.map((entry) => entry.reason);
			expect(settled.every((entry) => entry.status === "rejected")).toBe(true);
			expect(errors.every((err) => err?.name === "TlsPinError" && err.code === "TLS_PIN_MISMATCH" && err.observedPin === own.pin)).toBe(
				true
			);
			// Every caller got an error object of its own.
			expect(new Set(errors).size).toBe(50);
			// Let the server see every dropped handshake before reading its counters.
			await expect.poll(() => server.stats.closed, { timeout: 10000 }).toBe(server.stats.connections);
			expect(server.stats.requests).toHaveLength(0);
			expect(server.stats.bytes).toBe(0);
		}
	);

	test("the same pinned fetch works against a TLS 1.2 server with the right pin", async () => {
		const server = await serve(own, { tlsOptions: { minVersion: "TLSv1.2", maxVersion: "TLSv1.2" } });
		const { fetch } = pinnedFor([own.pin]);
		expect((await fetch(`${server.url}/`)).status).toBe(200);
		expect(server.stats.handshakes.map((handshake) => handshake.reused)).toEqual([false]);
	});
});

describe("what the adapter reads from a response", () => {
	test("two Set-Cookie headers and X-Csrf-Token are readable the way auth-client reads them", async () => {
		const server = await serve(own, {
			handler: (_req, res) => {
				res.setHeader("set-cookie", ["TOKEN=doc-one; Path=/", "unifises=doc-two; Path=/"]);
				res.setHeader("x-csrf-token", "doc-csrf-token-0001");
				res.end("");
			}
		});
		const { fetch } = pinnedFor([own.pin]);
		const res = await fetch(`${server.url}/`);
		expect(res.headers.getSetCookie()).toEqual(["TOKEN=doc-one; Path=/", "unifises=doc-two; Path=/"]);
		expect(res.headers.get("x-csrf-token")).toBe("doc-csrf-token-0001");
		expect(res.headers.get("set-cookie")).toContain("doc-two");
	});

	test.each([[204], [304]])("a %i answer has a null body and reads as an empty text", async (status) => {
		const server = await serve(own, {
			handler: (_req, res) => {
				res.statusCode = status;
				res.end();
			}
		});
		const { fetch } = pinnedFor([own.pin]);
		const res = await fetch(`${server.url}/`);
		expect(res.status).toBe(status);
		expect(res.body).toBeNull();
		expect(await res.text()).toBe("");
	});

	test("a HEAD answer has a null body", async () => {
		const server = await serve(own, {
			handler: (_req, res) => {
				res.setHeader("content-length", "5");
				res.end();
			}
		});
		const { fetch } = pinnedFor([own.pin]);
		const res = await fetch(`${server.url}/`, { method: "HEAD" });
		expect(res.status).toBe(200);
		expect(res.body).toBeNull();
	});

	test("statusText is the server's reason phrase, and ok follows the status", async () => {
		const server = await serve(own, {
			handler: (_req, res) => {
				res.statusCode = 418;
				res.statusMessage = "Doc Teapot";
				res.end("short");
			}
		});
		const { fetch } = pinnedFor([own.pin]);
		const res = await fetch(`${server.url}/`);
		expect(res.status).toBe(418);
		expect(res.statusText).toBe("Doc Teapot");
		expect(res.ok).toBe(false);
		expect(await res.text()).toBe("short");
	});

	test("a gzip-encoded JSON body is decoded", async () => {
		const server = await serve(own, {
			handler: (_req, res) => {
				res.setHeader("content-encoding", "gzip");
				res.setHeader("content-type", "application/json");
				res.end(gzipSync(JSON.stringify({ doc: "packed" })));
			}
		});
		const { fetch } = pinnedFor([own.pin]);
		expect(await (await fetch(`${server.url}/`)).json()).toEqual({ doc: "packed" });
	});

	test("an unknown Content-Encoding rejects with a TypeError", async () => {
		const server = await serve(own, {
			handler: (_req, res) => {
				res.setHeader("content-encoding", "doc-codec");
				res.end("x");
			}
		});
		const { fetch } = pinnedFor([own.pin]);
		const err = await rejection(fetch(`${server.url}/`));
		expect(err).toBeInstanceOf(TypeError);
		expect(err.message).toBe("fetch failed");
	});

	test("the body is a web stream: getReader() reads it and cancel() releases the connection", async () => {
		const server = await serve(own, {
			handler: (_req, res) => {
				res.write("x".repeat(1000));
			}
		});
		const { fetch } = pinnedFor([own.pin]);
		const res = await fetch(`${server.url}/`);
		const reader = res.body.getReader();
		const first = await reader.read();
		expect(first.done).toBe(false);
		expect(first.value.byteLength).toBeGreaterThan(0);
		await reader.cancel();
		await expect.poll(() => server.stats.closed, { timeout: 5000 }).toBe(1);
	});

	test("a request header set to a character HTTP refuses rejects with a TypeError, nothing sent", async () => {
		const server = await serve(own);
		const { fetch } = pinnedFor([own.pin]);
		const err = await rejection(fetch(`${server.url}/`, { headers: { "X-Doc": "a\u0000b" } }));
		expect(err).toBeInstanceOf(TypeError);
		expect(server.stats.requests).toHaveLength(0);
	});

	test("a status outside 200-599 (a raw TLS server answering 600) rejects with a TypeError", async () => {
		const sockets = new Set();
		const odd = tls.createServer({ cert: own.cert, key: own.key }, (socket) => {
			sockets.add(socket);
			socket.on("error", () => {});
			socket.once("data", () => socket.end("HTTP/1.1 600 Doc\r\ncontent-length: 0\r\n\r\n"));
		});
		await new Promise((resolve) => odd.listen(0, "127.0.0.1", resolve));
		try {
			const { fetch } = pinnedFor([own.pin]);
			const err = await rejection(fetch(`https://127.0.0.1:${odd.address().port}/`));
			expect(err).toBeInstanceOf(TypeError);
			expect(err.message).toBe("fetch failed");
		} finally {
			for (const socket of sockets) socket.destroy();
			await new Promise((resolve) => odd.close(resolve));
		}
	});
});

describe("aborts, timeouts and failures keep real fetch's shapes", () => {
	/** Starts a TCP server that accepts and never speaks. */
	async function silentServer() {
		const sockets = new Set();
		const silent = net.createServer((socket) => {
			sockets.add(socket);
			socket.on("close", () => sockets.delete(socket));
			socket.on("error", () => {});
			// Read (and discard) so the socket sees the peer's FIN and closes.
			socket.resume();
		});
		await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve));
		return {
			url: `https://127.0.0.1:${silent.address().port}`,
			sockets,
			async close() {
				for (const socket of sockets) socket.destroy();
				await new Promise((resolve) => silent.close(resolve));
			}
		};
	}

	test("AbortSignal.timeout(200) against a server that never handshakes: rejects in about 200 ms with the signal's own TimeoutError", async () => {
		const silent = await silentServer();
		try {
			const { fetch } = pinnedFor([own.pin], { connectTimeoutMs: 8000 });
			const signal = AbortSignal.timeout(200);
			const started = Date.now();
			const err = await rejection(fetch(`${silent.url}/`, { signal }));
			expect(err?.name).toBe("TimeoutError");
			expect(err).toBe(signal.reason);
			expect(Date.now() - started).toBeLessThan(3000);
		} finally {
			await silent.close();
		}
	});

	test("a manual abort before the response is an AbortError", async () => {
		const silent = await silentServer();
		try {
			const { fetch } = pinnedFor([own.pin], { connectTimeoutMs: 8000 });
			const controller = new AbortController();
			const pending = rejection(fetch(`${silent.url}/`, { signal: controller.signal }));
			setTimeout(() => controller.abort(), 50);
			const err = await pending;
			expect(err?.name).toBe("AbortError");
		} finally {
			await silent.close();
		}
	});

	test("an already-aborted signal rejects at once and connects to nothing", async () => {
		const server = await serve(own);
		const { fetch } = pinnedFor([own.pin]);
		const controller = new AbortController();
		controller.abort(new Error("doc-reason"));
		const err = await rejection(fetch(`${server.url}/`, { signal: controller.signal }));
		expect(err?.message).toBe("doc-reason");
		expect(server.stats.connections).toBe(0);
	});

	test("a timeout in the middle of a body rejects text() with the TimeoutError and raises no unhandled error", async () => {
		const server = await serve(own, {
			handler: (_req, res) => {
				res.setHeader("content-type", "text/plain");
				res.write("first part");
				// Never ends: the body stalls after the headers and some bytes.
			}
		});
		const { fetch } = pinnedFor([own.pin]);
		const signal = AbortSignal.timeout(300);
		const res = await fetch(`${server.url}/`, { signal });
		expect(res.status).toBe(200);
		const err = await rejection(res.text());
		expect(err?.name).toBe("TimeoutError");
		expect(err).toBe(signal.reason);
		// Give a late socket error time to surface: vitest fails the run on an unhandled error.
		await new Promise((resolve) => setTimeout(resolve, 200));
	});

	test("a refused port rejects with TypeError('fetch failed') and a cause", async () => {
		const probe = net.createServer();
		await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
		const { port } = probe.address();
		await new Promise((resolve) => probe.close(resolve));
		const { fetch } = pinnedFor([own.pin]);
		const err = await rejection(fetch(`https://127.0.0.1:${port}/`));
		expect(err).toBeInstanceOf(TypeError);
		expect(err.message).toBe("fetch failed");
		expect(err.cause).toBeInstanceOf(Error);
	});

	test("the agent's own handshake timer ends a handshake nobody aborts", async () => {
		const silent = await silentServer();
		try {
			const { fetch } = pinnedFor([own.pin], { connectTimeoutMs: 300 });
			const started = Date.now();
			const err = await rejection(fetch(`${silent.url}/`));
			expect(err).toBeInstanceOf(TypeError);
			expect(err.cause?.code).toBe("TRANSPORT_TLS_HANDSHAKE_TIMEOUT");
			expect(Date.now() - started).toBeLessThan(5000);
			await expect.poll(() => silent.sockets.size, { timeout: 5000 }).toBe(0);
		} finally {
			await silent.close();
		}
	});

	test("close() destroys a handshake still in flight inside the agent", async () => {
		const silent = await silentServer();
		try {
			const pinned = pinnedFor([own.pin], { connectTimeoutMs: 8000 });
			const pending = rejection(pinned.fetch(`${silent.url}/`));
			await expect.poll(() => silent.sockets.size, { timeout: 5000 }).toBe(1);
			pinned.close();
			const err = await pending;
			expect(err).toBeInstanceOf(Error);
			await expect.poll(() => silent.sockets.size, { timeout: 5000 }).toBe(0);
		} finally {
			await silent.close();
		}
	});
});

describe("a request aborted while its handshake is pending", () => {
	/** A TCP proxy to a TLS server that holds the client's bytes until `release()` is called. */
	async function delayedProxy(target) {
		const held = [];
		const proxy = net.createServer((client) => {
			client.pause();
			client.on("error", () => {});
			held.push(client);
		});
		await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
		return {
			url: `https://127.0.0.1:${proxy.address().port}`,
			connections: () => held.length,
			release() {
				for (const client of held) {
					const upstream = net.connect(target.port, target.host);
					upstream.on("error", () => client.destroy());
					client.on("close", () => upstream.destroy());
					upstream.on("close", () => client.destroy());
					client.pipe(upstream);
					upstream.pipe(client);
					client.resume();
				}
			},
			async close() {
				for (const client of held) client.destroy();
				await new Promise((resolve) => proxy.close(resolve));
			}
		};
	}

	test("the handshake later verifies: no error escapes and the verified socket goes to the pool for a later request", async () => {
		const server = await serve(own);
		const proxy = await delayedProxy(server);
		try {
			const { fetch } = pinnedFor([own.pin], { connectTimeoutMs: 8000 });
			const controller = new AbortController();
			const pending = rejection(fetch(`${proxy.url}/first`, { signal: controller.signal }));
			await expect.poll(() => proxy.connections(), { timeout: 5000 }).toBe(1);
			controller.abort();
			expect((await pending)?.name).toBe("AbortError");
			proxy.release();
			await expect.poll(() => server.stats.handshakes.length, { timeout: 5000 }).toBe(1);
			// The aborted request never reached the server, and its verified socket now serves the next one.
			expect(server.stats.requests).toHaveLength(0);
			expect((await fetch(`${proxy.url}/second`)).status).toBe(200);
			expect(server.stats.requests.map((request) => request.path)).toEqual(["/second"]);
			expect(server.stats.handshakes).toHaveLength(1);
		} finally {
			await proxy.close();
		}
	});

	test("the handshake later mismatches: the socket is closed and nothing is sent", async () => {
		const server = await serve(own);
		const proxy = await delayedProxy(server);
		try {
			const { fetch } = pinnedFor([OTHER_PIN], { connectTimeoutMs: 8000 });
			const controller = new AbortController();
			const pending = rejection(fetch(`${proxy.url}/first`, { signal: controller.signal, method: "POST", body: "doc-body" }));
			await expect.poll(() => proxy.connections(), { timeout: 5000 }).toBe(1);
			controller.abort();
			expect((await pending)?.name).toBe("AbortError");
			proxy.release();
			await expect.poll(() => server.stats.closed, { timeout: 5000 }).toBe(1);
			expect(server.stats.requests).toHaveLength(0);
			expect(server.stats.bytes).toBe(0);
		} finally {
			await proxy.close();
		}
	});
});

describe("the pinned fetch object", () => {
	test("it exposes fetch and close only, frozen, and no pin value anywhere on it", () => {
		const pinned = pinnedFor([own.pin]);
		expect(Object.keys(pinned).sort()).toEqual(["close", "fetch"]);
		expect(Object.isFrozen(pinned)).toBe(true);
		expect(JSON.stringify(pinned)).not.toContain("sha256");
	});

	test("close(): a later fetch is refused, closing twice is fine, and the pooled connection is closed", async () => {
		const server = await serve(own);
		const pinned = pinnedFor([own.pin]);
		await (await pinned.fetch(`${server.url}/`)).text();
		expect(server.stats.closed).toBe(0);
		expect(pinned.close()).toBeUndefined();
		expect(pinned.close()).toBeUndefined();
		const err = await rejection(pinned.fetch(`${server.url}/`));
		expect(err?.name).toBe("TransportError");
		expect(err.code).toBe("TRANSPORT_PINNED_FETCH_CLOSED");
		await expect.poll(() => server.stats.closed, { timeout: 5000 }).toBe(1);
		expect(server.stats.requests).toHaveLength(1);
	});

	test("the options are validated with the config codes", () => {
		expect(() => createPinnedFetch({ spkiPins: [] })).toThrow(expect.objectContaining({ code: "CONFIG_TLS_PINS_INVALID" }));
		expect(() => createPinnedFetch({ spkiPins: ["pin"] })).toThrow(expect.objectContaining({ code: "CONFIG_TLS_PIN_INVALID" }));
		expect(() => createPinnedFetch({})).toThrow(expect.objectContaining({ code: "CONFIG_TLS_PINS_INVALID" }));
		expect(() => createPinnedFetch({ spkiPins: [own.pin], connectTimeoutMs: 1.5 })).toThrow(
			expect.objectContaining({ code: "CONFIG_TIMEOUT_INVALID" })
		);
	});
});

afterAll(() => {
	for (const pinned of fetchers.splice(0)) pinned.close();
});
