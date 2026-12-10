/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/tls-read-pin.test.vitest.mjs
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

import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { X509Certificate } from "node:crypto";
import net from "node:net";
import { readSpkiPin } from "@cldmv/lib-unifi";
import { makeCert } from "./helpers/tls-cert.mjs";
import { startTlsServer } from "./helpers/tls-server.mjs";

/**
 * @fileoverview `readSpkiPin`, the trust-on-first-use reader (CLDMV/lib-unifi#29): it reads the key a
 * controller presents without sending one HTTP byte, reports what a person needs to check it out of band,
 * and fails with typed errors. Loopback only.
 */

let own;
const servers = [];

/** Starts a tracked loopback server. */
async function serve(cert, options = {}) {
	const server = await startTlsServer({ cert: cert.cert, key: cert.key, ...options });
	servers.push(server);
	return server;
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
	own = makeCert({ cn: "controller.example", sans: ["controller.example", "127.0.0.1"] });
});

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe("what it reports", () => {
	test("a self-signed controller: the pin, the certificate details and the checks", async () => {
		const server = await serve(own);
		const found = await readSpkiPin({ baseUrl: server.url, timeoutMs: 5000 });
		const x509 = new X509Certificate(own.cert);
		expect(found.pin).toBe(own.pin);
		expect(found.host).toBe("127.0.0.1");
		expect(found.port).toBe(server.port);
		expect(found.servername).toBeNull();
		expect(found.subject).toBe("CN=controller.example");
		expect(found.issuer).toBe("CN=controller.example");
		expect(found.subjectAltName).toContain("DNS:controller.example");
		expect(found.subjectAltName).toContain("IP Address:127.0.0.1");
		expect(found.serialNumber).toBe(x509.serialNumber);
		expect(found.notBefore).toBe(x509.validFromDate.toISOString());
		expect(found.notAfter).toBe(x509.validToDate.toISOString());
		expect(found.expired).toBe(false);
		expect(found.notYetValid).toBe(false);
		expect(found.selfSigned).toBe(true);
		expect(found.chainTrusted).toBe(false);
		expect(typeof found.authorizationError).toBe("string");
		expect(found.fingerprint256).toBe(x509.fingerprint256);
		expect(found.keyType).toBe("ec");
		expect(found.protocol).toMatch(/^TLSv1\.[23]$/);
	});

	test("a certificate with no alt names reports a null subjectAltName", async () => {
		const bare = makeCert({ cn: "bare.example" });
		const server = await serve(bare);
		expect((await readSpkiPin({ baseUrl: server.url })).subjectAltName).toBeNull();
	});

	test("a CA-signed leaf is not self-signed", async () => {
		const ca = makeCert({ cn: "ca.example", isCA: true });
		const signed = makeCert({ cn: "controller.example", sans: ["127.0.0.1"], issuer: "ca.example", issuerKey: ca.privateKey });
		const server = await serve(signed);
		const found = await readSpkiPin({ baseUrl: server.url });
		expect(found.selfSigned).toBe(false);
		expect(found.issuer).toBe("CN=ca.example");
		expect(found.pin).toBe(signed.pin);
	});

	test("an expired certificate is reported as expired, with its pin", async () => {
		const expired = makeCert({ cn: "controller.example", notBefore: new Date(Date.now() - 3 * 86400000), days: 1 });
		const server = await serve(expired);
		const found = await readSpkiPin({ baseUrl: server.url });
		expect(found.expired).toBe(true);
		expect(found.notYetValid).toBe(false);
		expect(found.pin).toBe(expired.pin);
	});

	test("a certificate that is not valid yet is reported as such", async () => {
		const later = makeCert({ cn: "controller.example", notBefore: new Date(Date.now() + 2 * 86400000), days: 10 });
		const server = await serve(later);
		const found = await readSpkiPin({ baseUrl: server.url });
		expect(found.notYetValid).toBe(true);
		expect(found.expired).toBe(false);
	});

	test("a baseUrl without a scheme gets https", async () => {
		const server = await serve(own);
		expect((await readSpkiPin({ baseUrl: `127.0.0.1:${server.port}` })).pin).toBe(own.pin);
	});
});

describe("it sends no HTTP and no credential", () => {
	test("the server sees a handshake and no request and no decrypted byte", async () => {
		const server = await serve(own);
		await readSpkiPin({ baseUrl: server.url, timeoutMs: 5000 });
		await expect.poll(() => server.stats.closed, { timeout: 5000 }).toBe(1);
		expect(server.stats.connections).toBe(1);
		expect(server.stats.requests).toHaveLength(0);
		expect(server.stats.bytes).toBe(0);
	});

	test("a credentials object and a fetch in the options are ignored and never used", async () => {
		const server = await serve(own);
		const fetch = vi.fn();
		const found = await readSpkiPin({
			baseUrl: server.url,
			fetch,
			credentials: { apiKey: "doc-api-key", legacy: { username: "doc-user", password: "doc-password" } }
		});
		expect(found.pin).toBe(own.pin);
		expect(fetch).not.toHaveBeenCalled();
		await expect.poll(() => server.stats.closed, { timeout: 5000 }).toBe(1);
		expect(server.stats.requests).toHaveLength(0);
		expect(server.stats.bytes).toBe(0);
	});

	test("an IP literal sends no SNI", async () => {
		const server = await serve(own);
		await readSpkiPin({ baseUrl: server.url });
		await expect.poll(() => server.stats.closed, { timeout: 5000 }).toBe(1);
		expect(server.stats.sni).toEqual([]);
	});

	test("a DNS name is sent as SNI, and reported", async () => {
		const server = await serve(own);
		const found = await readSpkiPin({ baseUrl: `https://localhost:${server.port}` });
		expect(found.servername).toBe("localhost");
		expect(found.host).toBe("localhost");
		expect(found.pin).toBe(own.pin);
		expect(server.stats.sni).toEqual(["localhost"]);
	});

	test("an IPv6 literal is read with its brackets stripped", async ({ skip }) => {
		let server;
		try {
			server = await serve(own, { host: "::1" });
		} catch (err) {
			if (err?.code === "EADDRNOTAVAIL" || err?.code === "EAFNOSUPPORT") skip(`no IPv6 loopback in this environment (${err.code})`);
			throw err;
		}
		const found = await readSpkiPin({ baseUrl: server.url });
		expect(found.host).toBe("::1");
		expect(found.servername).toBeNull();
		expect(found.pin).toBe(own.pin);
	});
});

describe("failures are typed", () => {
	test("a server that never handshakes ends at the timeout and its socket is destroyed", async () => {
		const sockets = new Set();
		const silent = net.createServer((socket) => {
			sockets.add(socket);
			socket.on("close", () => sockets.delete(socket));
			socket.on("error", () => {});
			// Read (and discard) so the socket sees the peer's FIN and closes.
			socket.resume();
		});
		await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve));
		try {
			const started = Date.now();
			const err = await rejection(readSpkiPin({ baseUrl: `https://127.0.0.1:${silent.address().port}`, timeoutMs: 200 }));
			expect(err?.name).toBe("TransportError");
			expect(err.code).toBe("TRANSPORT_TLS_READ_TIMEOUT");
			expect(Date.now() - started).toBeLessThan(5000);
			await expect.poll(() => sockets.size, { timeout: 5000 }).toBe(0);
		} finally {
			for (const socket of sockets) socket.destroy();
			await new Promise((resolve) => silent.close(resolve));
		}
	});

	test("a refused connection is TRANSPORT_TLS_READ_FAILED and names only the host and port", async () => {
		const probe = net.createServer();
		await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
		const { port } = probe.address();
		await new Promise((resolve) => probe.close(resolve));
		const err = await rejection(readSpkiPin({ baseUrl: `https://127.0.0.1:${port}`, timeoutMs: 5000 }));
		expect(err?.name).toBe("TransportError");
		expect(err.code).toBe("TRANSPORT_TLS_READ_FAILED");
		expect(err.message).toContain(`127.0.0.1:${port}`);
		expect(err.cause).toBeInstanceOf(Error);
	});

	test("a peer that is not TLS at all is TRANSPORT_TLS_READ_FAILED", async () => {
		const sockets = new Set();
		const plain = net.createServer((socket) => {
			sockets.add(socket);
			socket.on("error", () => {});
			socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
		});
		await new Promise((resolve) => plain.listen(0, "127.0.0.1", resolve));
		try {
			const err = await rejection(readSpkiPin({ baseUrl: `https://127.0.0.1:${plain.address().port}`, timeoutMs: 5000 }));
			expect(err?.code).toBe("TRANSPORT_TLS_READ_FAILED");
		} finally {
			for (const socket of sockets) socket.destroy();
			await new Promise((resolve) => plain.close(resolve));
		}
	});
});

describe("the options are validated like createUnifi's", () => {
	test.each([
		["a missing baseUrl", {}, "CONFIG_BASE_URL_REQUIRED"],
		["a blank baseUrl", { baseUrl: "  " }, "CONFIG_BASE_URL_REQUIRED"],
		["userinfo", { baseUrl: "https://op:doc-secret@192.0.2.1" }, "CONFIG_BASE_URL_USERINFO"],
		["a query", { baseUrl: "https://192.0.2.1?a=1" }, "CONFIG_BASE_URL_QUERY"],
		["a fragment", { baseUrl: "https://192.0.2.1#a" }, "CONFIG_BASE_URL_FRAGMENT"],
		["plain http", { baseUrl: "http://192.0.2.1" }, "CONFIG_BASE_URL_SCHEME"],
		["a path", { baseUrl: "https://192.0.2.1/some/path" }, "CONFIG_BASE_URL_PATH"],
		["an unusable URL", { baseUrl: "https://" }, "CONFIG_BASE_URL_INVALID"],
		["a fractional timeout", { baseUrl: "https://192.0.2.1", timeoutMs: 1500.5 }, "CONFIG_TIMEOUT_INVALID"]
	])("%s -> %s, before any connection", async (_label, options, code) => {
		const err = await rejection(readSpkiPin(options));
		expect(err?.name).toBe("ConfigError");
		expect(err.code).toBe(code);
		expect(err.message).not.toContain("doc-secret");
	});

	test("no options at all", async () => {
		expect((await rejection(readSpkiPin()))?.code).toBe("CONFIG_BASE_URL_REQUIRED");
		expect((await rejection(readSpkiPin(null)))?.code).toBe("CONFIG_BASE_URL_REQUIRED");
	});
});
