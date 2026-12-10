/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/tls-hardening.test.vitest.mjs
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

import tls from "node:tls";
import { X509Certificate, createPrivateKey, createPublicKey } from "node:crypto";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { createPinnedFetch, readSpkiPin } from "@cldmv/lib-unifi";
import { PinnedAgent } from "../src/lib/tls/pinned-agent.mjs";
import { formatSpkiPin, parseSpkiPin, spkiDigestOf } from "../src/lib/tls/pins.mjs";
import { makeCert } from "./helpers/tls-cert.mjs";
import { startTlsServer } from "./helpers/tls-server.mjs";
import { RSA_CERT_PEM, RSA_KEY_DER_BASE64, RSA_PIN, RSA_SPKI_DER_BASE64 } from "./helpers/tls-rsa-vector.mjs";

/**
 * @fileoverview Hardening cases for the SPKI pinning review (CLDMV/lib-unifi#29): a signal that is not an AbortSignal, a
 * known-answer RSA pin computed by openssl, the socket handed to the agent only after the check, userinfo in a URL, a body
 * that is cut off mid-stream, and the strict colon rule of hex pins. Loopback only.
 */

const OTHER_PIN = "sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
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
	own = makeCert({ cn: "controller.example", sans: ["127.0.0.1"] });
});

afterEach(async () => {
	vi.restoreAllMocks();
	for (const pinned of fetchers.splice(0)) pinned.close();
	await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe("S-1: a signal that is not an AbortSignal", () => {
	test("a look-alike is a TypeError, no request is created, and a later close() raises nothing", async () => {
		const server = await serve(own);
		const pinned = pinnedFor([own.pin]);
		const lookAlike = { aborted: false, addEventListener() {}, removeEventListener: undefined };
		const err = await rejection(pinned.fetch(`${server.url}/`, { signal: lookAlike }));
		expect(err).toBeInstanceOf(TypeError);
		expect(err.message).toMatch(/signal/);
		// Nothing was connected: the request was refused before it existed.
		await new Promise((resolve) => setTimeout(resolve, 150));
		expect(server.stats.connections).toBe(0);
		pinned.close();
		// A later destroy of a request that must not exist would throw from an event handler; give it time to.
		await new Promise((resolve) => setTimeout(resolve, 150));
	});

	test.each([[{}], ["x"], [5], [{ aborted: true }]])("%j is refused too", async (signal) => {
		const server = await serve(own);
		const { fetch } = pinnedFor([own.pin]);
		expect(await rejection(fetch(`${server.url}/`, { signal }))).toBeInstanceOf(TypeError);
		expect(server.stats.connections).toBe(0);
	});

	test("null and undefined are fine", async () => {
		const server = await serve(own);
		const { fetch } = pinnedFor([own.pin]);
		expect((await fetch(`${server.url}/`, { signal: null })).status).toBe(200);
		expect((await fetch(`${server.url}/`, { signal: undefined })).status).toBe(200);
	});
});

describe("S-2: RSA and a known-answer pin", () => {
	const rsaKey = () =>
		createPrivateKey({ key: Buffer.from(RSA_KEY_DER_BASE64, "base64"), format: "der", type: "pkcs1" }).export({
			type: "pkcs1",
			format: "pem"
		});

	test("the vector is what it says: an RSA certificate whose SPKI is the stored one", () => {
		const certificate = new X509Certificate(RSA_CERT_PEM);
		expect(certificate.publicKey.asymmetricKeyType).toBe("rsa");
		expect(certificate.publicKey.export({ type: "spki", format: "der" }).toString("base64")).toBe(RSA_SPKI_DER_BASE64);
		// The stored public key alone gives the same SPKI: nothing here depends on the certificate wrapper.
		const fromSpki = createPublicKey({ key: Buffer.from(RSA_SPKI_DER_BASE64, "base64"), format: "der", type: "spki" });
		expect(fromSpki.asymmetricKeyType).toBe("rsa");
	});

	test("spkiDigestOf gives the pin openssl printed", () => {
		expect(formatSpkiPin(spkiDigestOf(new X509Certificate(RSA_CERT_PEM)))).toBe(RSA_PIN);
		expect(parseSpkiPin(RSA_PIN)).toHaveLength(32);
	});

	test("readSpkiPin gives the pin openssl printed", async () => {
		const server = await serve({ cert: RSA_CERT_PEM, key: rsaKey() });
		const found = await readSpkiPin({ baseUrl: server.url, timeoutMs: 5000 });
		expect(found.pin).toBe(RSA_PIN);
		expect(found.keyType).toBe("rsa");
		expect(found.selfSigned).toBe(true);
		expect(found.fingerprint256).toBe(new X509Certificate(RSA_CERT_PEM).fingerprint256);
	});

	test("the pinned fetch connects to the RSA key with the known pin and refuses another", async () => {
		const server = await serve({ cert: RSA_CERT_PEM, key: rsaKey() });
		expect((await pinnedFor([RSA_PIN]).fetch(`${server.url}/`)).status).toBe(200);
		const err = await rejection(pinnedFor([OTHER_PIN]).fetch(`${server.url}/`));
		expect(err?.code).toBe("TLS_PIN_MISMATCH");
		expect(err.observedPin).toBe(RSA_PIN);
	});
});

describe("S-3: the socket reaches the agent only after the check", () => {
	/** Runs PinnedAgent#createConnection against the server and records what the callback saw. */
	async function connect(server, pins) {
		const agent = new PinnedAgent({ pins, connectTimeoutMs: 5000 });
		const sockets = [];
		const real = tls.connect;
		vi.spyOn(tls, "connect").mockImplementation((...args) => {
			const socket = real.apply(tls, args);
			sockets.push(socket);
			return socket;
		});
		const calls = [];
		let settled;
		const done = new Promise((resolve) => (settled = resolve));
		const returned = agent.createConnection({ host: server.host, port: server.port, servername: "" }, (...args) => {
			calls.push({ args, handshakeDone: sockets[0].secureConnecting === false && sockets[0].encrypted === true });
			settled();
		});
		// It returns nothing, so the agent waits for the callback; and the callback has not run yet.
		expect(returned).toBeUndefined();
		expect(calls).toHaveLength(0);
		await done;
		// Anything the mutation under test would do a tick later has happened by now.
		await new Promise((resolve) => setTimeout(resolve, 100));
		return { agent, calls, socket: sockets[0] };
	}

	test("a matching pin: the callback runs once, after the handshake, with the socket", async () => {
		const server = await serve(own);
		const { agent, calls, socket } = await connect(server, [parseSpkiPin(own.pin)]);
		try {
			expect(calls).toHaveLength(1);
			expect(calls[0].args[0]).toBeNull();
			expect(calls[0].args[1]).toBe(socket);
			expect(calls[0].handshakeDone).toBe(true);
			expect(socket.destroyed).toBe(false);
		} finally {
			socket.destroy();
			agent.close();
		}
	});

	test("a mismatch: the callback runs once, with the error and no socket, and the socket is destroyed", async () => {
		const server = await serve(own);
		const { agent, calls, socket } = await connect(server, [parseSpkiPin(OTHER_PIN)]);
		try {
			expect(calls).toHaveLength(1);
			expect(calls[0].args).toHaveLength(1);
			expect(calls[0].args[0]?.code).toBe("TLS_PIN_MISMATCH");
			expect(socket.destroyed).toBe(true);
		} finally {
			agent.close();
		}
	});
});

describe("N-1: userinfo in the URL", () => {
	test.each([["https://doc-user:doc-pass@127.0.0.1/"], ["https://doc-user@127.0.0.1/"]])(
		"%s is refused and nothing connects",
		async (shape) => {
			const server = await serve(own);
			const { fetch } = pinnedFor([own.pin]);
			const url = shape.replace("127.0.0.1", `127.0.0.1:${server.port}`);
			const err = await rejection(fetch(url));
			expect(err).toBeInstanceOf(TypeError);
			expect(err.message).not.toContain("doc-pass");
			expect(server.stats.connections).toBe(0);
		}
	);
});

describe("N-2: a body cut off mid-stream", () => {
	test("text() rejects with TypeError('terminated') and the original error as the cause", async () => {
		const server = await serve(own, {
			handler: (req, res) => {
				res.writeHead(200, { "content-length": "100" });
				res.write("part of a body");
				setTimeout(() => req.socket.destroy(), 50);
			}
		});
		const { fetch } = pinnedFor([own.pin]);
		const res = await fetch(`${server.url}/`);
		const err = await rejection(res.text());
		expect(err).toBeInstanceOf(TypeError);
		expect(err.message).toBe("terminated");
		expect(err.cause).toBeInstanceOf(Error);
	});

	test("an abort mid-body still rejects with the signal's own reason, not 'terminated'", async () => {
		const server = await serve(own, {
			handler: (_req, res) => {
				res.write("first part");
			}
		});
		const { fetch } = pinnedFor([own.pin]);
		const signal = AbortSignal.timeout(250);
		const res = await fetch(`${server.url}/`, { signal });
		expect(await rejection(res.text())).toBe(signal.reason);
	});

	test("a body that arrives whole is unchanged, in chunks", async () => {
		const big = "x".repeat(300000);
		const server = await serve(own, { handler: (_req, res) => res.end(big) });
		const { fetch } = pinnedFor([own.pin]);
		expect(await (await fetch(`${server.url}/`)).text()).toBe(big);
	});
});

describe("N-5: hex pins take all colons or none", () => {
	const hex = parseSpkiPin(OTHER_PIN).toString("hex");
	const pairs = hex.match(/../g);

	test.each([
		["no colons", hex],
		["a colon between every pair", pairs.join(":")]
	])("%s parses", (_label, text) => {
		expect(parseSpkiPin(text)).toHaveLength(32);
	});

	test.each([
		["only the first pair split off", `${pairs[0]}:${pairs.slice(1).join("")}`],
		["only the last pair split off", `${pairs.slice(0, -1).join("")}:${pairs.at(-1)}`],
		["one colon missing", `${pairs.slice(0, 10).join(":")}${pairs.slice(10).join(":")}`],
		["a trailing colon", `${pairs.join(":")}:`]
	])("%s is refused", (_label, text) => {
		expect(parseSpkiPin(text)).toBeNull();
	});
});
