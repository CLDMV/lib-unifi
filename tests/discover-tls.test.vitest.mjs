/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/discover-tls.test.vitest.mjs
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
 * @fileoverview `discoverController`'s TLS behaviour (lib-unifi#59): the key read by handshake when neither pins nor a fetch
 * is given (a self-signed console on first contact, `pinned: false`), the pins walk (a mismatch on one port moves on, the error
 * is thrown only when no port matched), a key that changes partway through (the answers from then on are `no-answer`), the
 * caller's fetch (the certificate stays invisible), and plain http. Everything runs against local servers with test-built
 * certificates; no device is contacted. The walk's ports 8443 and 11443 are used for the walk tests (443 cannot be listened on
 * without privileges, and stays dead in the pod).
 */

import { afterEach, describe, expect, test } from "vitest";
import http from "node:http";
import https from "node:https";
import { discoverController } from "@cldmv/lib-unifi";
import { makeCert } from "./helpers/tls-cert.mjs";

/** A hand-written UniFi OS console start page. */
const START_PAGE = '<!doctype html><html><head><title>UniFi OS</title></head><body><div id="app"></div></body></html>';
/** The JSON the 401 of an application the console answers `found` carries. */
const APP_ERROR = JSON.stringify({ error: { code: "unauthorized", message: "no session" } });
/** The JSON a console's /api/system answers with (made-up hardware name). */
const SYSTEM_INFO = JSON.stringify({ name: "Example console", hardware: { shortname: "EXAMPLE-MODEL" } });

const CONSOLE_ROUTES = {
	"/": { body: START_PAGE },
	"/api/system": { body: SYSTEM_INFO, type: "application/json" },
	"/proxy/no-such-app/api": { body: START_PAGE },
	"/proxy/network/api": { status: 401, body: APP_ERROR, type: "application/json" },
	"/proxy/protect/api": { body: START_PAGE },
	"/proxy/access/api": { body: START_PAGE },
	"/proxy/talk/api": { body: START_PAGE },
	"/proxy/connect/api": { body: START_PAGE }
};

const servers = [];

/**
 * Starts a local server (https, or plain http with `plain`) that answers its routes and closes every connection after a
 * response, so each request makes its own handshake. Records every request path.
 * @param {{ cert: string, key: string, pin: string }} cert
 * @param {Record<string, { status?: number, body: string, type?: string }>} routes
 * @param {{ plain?: boolean, port?: number, onServed?: (path: string) => void }} [options]
 * @returns {Promise<{ port: number, url: string, calls: string[], close: () => Promise<void> }>}
 */
async function startServer(cert, routes, { plain = false, port = 0, onServed } = {}) {
	const calls = [];
	const server = (plain ? http : https).createServer({ ...(plain ? {} : { cert: cert.cert, key: cert.key }) }, (req, res) => {
		const path = req.url.split("?")[0];
		calls.push(path);
		const route = routes[path] ?? { status: 404, body: "Not Found" };
		res.writeHead(route.status ?? 200, { "Content-Type": route.type ?? "text/html", Connection: "close" });
		res.end(route.body ?? "");
		onServed?.(path);
	});
	const listening = await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, "127.0.0.1", () => resolve(server.address().port));
	});
	servers.push(server);
	return {
		port: listening,
		url: `${plain ? "http" : "https"}://127.0.0.1:${listening}`,
		calls,
		close: () => new Promise((resolve) => server.close(resolve))
	};
}

// Every server of a test is closed before the next one runs: the walk tests bind fixed ports.
afterEach(() => Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve)))));

describe("first contact without a pin: the key is read by handshake", () => {
	test("a self-signed console is read, and the result says nobody vouched for the key", async () => {
		const cert = makeCert({ cn: "controller.example", sans: ["127.0.0.1"] });
		const fake = await startServer(cert, CONSOLE_ROUTES);
		const result = await discoverController({ baseUrl: fake.url });
		expect(result.kind).toBe("unifi-os");
		expect(result.model).toBe("EXAMPLE-MODEL");
		expect(result.apps.network).toEqual({ state: "found", reason: null, version: null });
		expect(result.certificate).toEqual({
			pin: cert.pin,
			fingerprint256: expect.stringMatching(/^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){31}$/),
			selfSigned: true,
			chainTrusted: false,
			pinned: false
		});
	});

	test("a port whose key cannot be read is skipped, and nothing is asked", async () => {
		// Every port of the walk is dead: no handshake anywhere, no request anywhere.
		const result = await discoverController({ baseUrl: "https://127.0.0.1:1" });
		expect(result.kind).toBe("unknown");
		expect(result.apps).toEqual({});
		expect(result.certificate).toBe(null);
		expect(result.evidence).toEqual([]);
	});

	test("a key that changes partway through: the answers from then on are no-answer, and nothing is thrown", async () => {
		const certA = makeCert({ cn: "controller.example", sans: ["127.0.0.1"] });
		const certB = makeCert({ cn: "controller.example", sans: ["127.0.0.1"] });
		let swapped = false;
		let swapDone = Promise.resolve();
		let current = await startServer(certA, CONSOLE_ROUTES, {
			onServed: (path) => {
				if (path !== "/" || swapped) return;
				swapped = true;
				// The console's key changes after the root answer: the server is replaced by one holding a
				// different key on the same port. The next handshake presents it, and the fetch pinned to the
				// first key refuses it — an answer of no-answer, never a throw.
				const port = current.port;
				swapDone = current
					.close()
					.then(() => startServer(certB, CONSOLE_ROUTES, { port }))
					.then((next) => {
						current = next;
					});
			}
		});
		const url = current.url;
		const result = await discoverController({ baseUrl: url });
		await swapDone;
		expect(result.kind).toBe("unifi-os");
		expect(result.model).toBe(null);
		expect(result.name).toBe(null);
		expect(result.certificate.pin).toBe(certA.pin);
		for (const app of ["network", "protect", "access", "talk", "connect"]) {
			expect(result.apps[app]).toEqual({ state: "unknown", reason: "no-answer", version: null });
		}
	});
});

describe("with the caller's pins", () => {
	test("the matching pin answers, and the certificate stays invisible to the library", async () => {
		const cert = makeCert({ cn: "controller.example", sans: ["127.0.0.1"] });
		const fake = await startServer(cert, CONSOLE_ROUTES);
		const result = await discoverController({ baseUrl: fake.url, tls: { spkiPins: [cert.pin] } });
		expect(result.kind).toBe("unifi-os");
		expect(result.certificate).toBe(null);
		expect(result.apps.network).toEqual({ state: "found", reason: null, version: null });
	});

	test("a written port whose key matches none of the pins is refused before any request", async () => {
		const cert = makeCert({ cn: "controller.example", sans: ["127.0.0.1"] });
		const other = makeCert({ cn: "other.example" });
		const fake = await startServer(cert, CONSOLE_ROUTES);
		await expect(discoverController({ baseUrl: fake.url, tls: { spkiPins: [other.pin] } })).rejects.toMatchObject({
			code: "TLS_PIN_MISMATCH"
		});
		expect(fake.calls).toHaveLength(0);
	});

	test("a mismatch on one port of the walk moves on to the next", async () => {
		// 443 is dead (the pod cannot listen there), 8443 carries a console whose key matches none of the
		// caller's pins, 11443 carries the one that matches: the walk refuses 8443 and decides on 11443.
		const right = makeCert({ cn: "controller.example", sans: ["127.0.0.1"] });
		const wrong = makeCert({ cn: "other.example", sans: ["127.0.0.1"] });
		const refused = await startServer(wrong, { "/": { body: START_PAGE } }, { port: 8443 });
		const consoleServer = await startServer(right, CONSOLE_ROUTES, { port: 11443 });
		const result = await discoverController({ baseUrl: "https://127.0.0.1", tls: { spkiPins: [right.pin] } });
		expect(result.kind).toBe("unifi-os");
		expect(result.baseUrl).toBe("https://127.0.0.1:11443");
		expect(refused.calls).toHaveLength(0);
		expect(consoleServer.calls[0]).toBe("/");
	});

	test("no port of the walk matches the caller's pins: the error is thrown", async () => {
		const wrongA = makeCert({ cn: "a.example", sans: ["127.0.0.1"] });
		const wrongB = makeCert({ cn: "b.example", sans: ["127.0.0.1"] });
		const refusedA = await startServer(wrongA, { "/": { body: START_PAGE } }, { port: 8443 });
		const refusedB = await startServer(wrongB, { "/": { body: START_PAGE } }, { port: 11443 });
		await expect(
			discoverController({ baseUrl: "https://127.0.0.1", tls: { spkiPins: [makeCert({ cn: "c.example" }).pin] } })
		).rejects.toMatchObject({ code: "TLS_PIN_MISMATCH" });
		expect(refusedA.calls).toHaveLength(0);
		expect(refusedB.calls).toHaveLength(0);
	});
});

describe("with the caller's fetch, and over plain http", () => {
	test("the caller's fetch decides the kind, and the certificate is never reported", async () => {
		const cert = makeCert({ cn: "controller.example" });
		const fake = await startServer(cert, CONSOLE_ROUTES, { plain: true });
		const result = await discoverController({ baseUrl: fake.url, fetch: globalThis.fetch });
		expect(result.kind).toBe("unifi-os");
		expect(result.certificate).toBe(null);
	});

	test("plain http, written as http://, uses Node's own fetch and reports no certificate", async () => {
		const cert = makeCert({ cn: "controller.example" });
		const fake = await startServer(cert, CONSOLE_ROUTES, { plain: true });
		const result = await discoverController({ baseUrl: fake.url });
		expect(result.kind).toBe("unifi-os");
		expect(result.baseUrl).toBe(fake.url);
		expect(result.certificate).toBe(null);
		expect(result.evidence.every((entry) => entry.port === fake.port)).toBe(true);
	});
});
