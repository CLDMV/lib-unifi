/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/tls-integration.test.vitest.mjs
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

import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { inspect } from "node:util";
import { createHash } from "node:crypto";
import { createUnifi, identifyController } from "@cldmv/lib-unifi";
import { legacyRoutes, officialRoutes } from "./helpers/routes.mjs";
import { routeHandler } from "./helpers/tls-routes.mjs";
import { makeCert } from "./helpers/tls-cert.mjs";
import { startTlsServer } from "./helpers/tls-server.mjs";

/**
 * @fileoverview `createUnifi` and `identifyController` with `tls.spkiPins` against a loopback HTTPS
 * "controller" that serves the recorded fixtures (CLDMV/lib-unifi#29): the pin is enforced on every
 * request, a mismatch is a `TlsPinError` that is never retried, remapped or cached, nothing credentialed
 * reaches a mismatching server, and a shutdown closes the connections. Loopback only.
 */

const OTHER_PIN = `sha256/${createHash("sha256").update("another key").digest("base64")}`;
const API_KEY = "doc-api-key";
const LEGACY = { username: "doc-operator", password: "doc-password" };
const SECRET_HEADERS = ["x-api-key", "cookie", "x-csrf-token"];

let own;
const servers = [];
const instances = [];

/** Starts a tracked loopback controller that serves the fixture routes. */
async function controller(routes, options = {}) {
	const server = await startTlsServer({ cert: own.cert, key: own.key, handler: routeHandler(routes), ...options });
	servers.push(server);
	return server;
}

/** Composes a tracked instance. */
async function compose(config) {
	const unifi = await createUnifi(config);
	instances.push(unifi);
	return unifi;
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

/** True when any request the server parsed carried a credential header. */
const sawCredentials = (server) =>
	server.stats.requests.some((request) => request.headerNames.some((name) => SECRET_HEADERS.includes(name)));

beforeAll(() => {
	own = makeCert({ cn: "controller.example", sans: ["127.0.0.1"] });
});

afterEach(async () => {
	for (const unifi of instances.splice(0)) await unifi.slothlet.shutdown().catch(() => {});
	await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe("the right pin", () => {
	test("capabilities() reaches the server, reports the pins, and a shutdown closes the connections", async () => {
		const server = await controller(officialRoutes());
		const unifi = await compose({ baseUrl: server.url, credentials: { apiKey: API_KEY }, tls: { spkiPins: [own.pin, OTHER_PIN] } });
		const caps = await unifi.capabilities();
		expect(caps.official).toBe(true);
		expect(caps.tls).toEqual({ spkiPins: 2, pinned: true });
		expect(JSON.stringify(caps)).not.toContain("sha256/");
		expect(server.stats.requests.length).toBeGreaterThan(0);
		expect(server.stats.requests.every((request) => request.headerNames.includes("x-api-key"))).toBe(true);
		// Keep-alive: the library's requests share pooled, verified connections, so some are still open.
		expect(server.openSockets()).toBeGreaterThan(0);
		const requestsBefore = server.stats.requests.length;
		await unifi.slothlet.shutdown();
		await expect.poll(() => server.openSockets(), { timeout: 5000 }).toBe(0);
		// A call on a shut-down instance rejects (slothlet refuses it) and sends nothing.
		await expect((async () => unifi.capabilities())()).rejects.toBeDefined();
		expect(server.stats.requests).toHaveLength(requestsBefore);
	});

	test("a legacy-only instance logs in and probes through the pinned fetch", async () => {
		const server = await controller(legacyRoutes());
		const unifi = await compose({ baseUrl: server.url, credentials: { legacy: LEGACY }, tls: { spkiPins: [own.pin] } });
		const caps = await unifi.capabilities();
		expect(caps.authError).toBeNull();
		expect(caps.tls).toEqual({ spkiPins: 1, pinned: true });
		expect(server.stats.requests.some((request) => request.path === "/api/auth/login")).toBe(true);
	});

	test("no pin value and no Agent reach the context, its JSON or its inspect output", async () => {
		const server = await controller(officialRoutes());
		const unifi = await compose({ baseUrl: server.url, credentials: { apiKey: API_KEY }, tls: { spkiPins: [own.pin] } });
		await unifi.capabilities();
		const ctx = await unifi.slothlet.context.get();
		const { fetch: pinnedFetch, handle: _handle, ...settings } = ctx.unifi;
		void _handle;
		expect(typeof pinnedFetch).toBe("function");
		const hex = Buffer.from(own.pin.slice("sha256/".length), "base64").toString("hex");
		for (const text of [JSON.stringify(settings), inspect(settings, { depth: 8 })]) {
			expect(text).not.toContain(own.pin);
			expect(text).not.toContain(hex);
			expect(text).not.toMatch(/\bAgent\b|PinnedAgent/);
		}
		expect(settings.tls).toEqual({ spkiPins: 1, pinned: true });
	});
});

describe("the wrong pin", () => {
	test("capabilities() rejects with TlsPinError, sends nothing credentialed, and caches nothing", async () => {
		const server = await controller(officialRoutes());
		const unifi = await compose({ baseUrl: server.url, credentials: { apiKey: API_KEY }, tls: { spkiPins: [OTHER_PIN] } });
		const first = await rejection(unifi.capabilities());
		expect(first?.name).toBe("TlsPinError");
		expect(first.code).toBe("TLS_PIN_MISMATCH");
		expect(first.observedPin).toBe(own.pin);
		expect(first.message).not.toContain(API_KEY);
		await expect.poll(() => server.stats.closed, { timeout: 5000 }).toBe(server.stats.connections);
		expect(server.stats.requests).toHaveLength(0);
		expect(server.stats.bytes).toBe(0);
		expect(sawCredentials(server)).toBe(false);
		// Nothing was cached: the second call probes again (a new connection) and fails the same way.
		const connectionsAfterFirst = server.stats.connections;
		const second = await rejection(unifi.capabilities());
		expect(second?.code).toBe("TLS_PIN_MISMATCH");
		expect(server.stats.connections).toBeGreaterThan(connectionsAfterFirst);
		expect(server.stats.requests).toHaveLength(0);
	});

	test("one failed probe is one connection: a mismatch is not retried, not re-logged-in, and the legacy half never runs", async () => {
		const server = await controller([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await compose({
			baseUrl: server.url,
			credentials: { apiKey: API_KEY, legacy: LEGACY },
			tls: { spkiPins: [OTHER_PIN] }
		});
		const err = await rejection(unifi.capabilities());
		expect(err?.name).toBe("TlsPinError");
		expect(server.stats.connections).toBe(1);
		expect(server.stats.requests).toHaveLength(0);
	});

	test("a legacy login is a TlsPinError, not an AuthError, and the :443 and :8443 attempts both send nothing", async ({ skip }) => {
		const server = await controller(legacyRoutes());
		// The legacy fallback goes to the same host on :8443. A second mismatching server there proves it sends nothing either.
		let fallback = null;
		try {
			fallback = await controller(legacyRoutes(), { port: 8443 });
		} catch (error) {
			if (error?.code !== "EADDRINUSE" && error?.code !== "EACCES") throw error;
		}
		const unifi = await compose({ baseUrl: server.url, credentials: { legacy: LEGACY }, tls: { spkiPins: [OTHER_PIN] } });
		const err = await rejection(unifi.capabilities());
		expect(err?.name).toBe("TlsPinError");
		expect(err.code).toBe("TLS_PIN_MISMATCH");
		expect(server.stats.requests).toHaveLength(0);
		expect(server.stats.bytes).toBe(0);
		// The :8443 half needs the port: say so when it is taken, instead of passing without it.
		if (!fallback) skip("127.0.0.1:8443 is in use here, so the fallback attempt could not be observed (the :443 half above passed)");
		await expect.poll(() => fallback.stats.closed, { timeout: 5000 }).toBe(fallback.stats.connections);
		expect(fallback.stats.connections).toBeGreaterThan(0);
		expect(fallback.stats.requests).toHaveLength(0);
		expect(fallback.stats.bytes).toBe(0);
	});

	test("a write rejects with the TlsPinError and puts nothing on the wire", async () => {
		const server = await controller(officialRoutes());
		const unifi = await compose({ baseUrl: server.url, credentials: { apiKey: API_KEY }, tls: { spkiPins: [OTHER_PIN] } });
		const err = await rejection(unifi.networks.list());
		expect(err?.name).toBe("TlsPinError");
		expect(server.stats.requests).toHaveLength(0);
		expect(server.stats.bytes).toBe(0);
	});
});

describe("identifyController", () => {
	const standalone = [{ method: "GET", path: "/", headers: { "content-type": "text/html" }, body: '<base href="/manage/">' }];

	test("with the right pin it answers a kind and closes its connections", async () => {
		const server = await controller(standalone);
		const found = await identifyController({ baseUrl: server.url, tls: { spkiPins: [own.pin] }, timeoutMs: 5000 });
		expect(found.kind).toBe("standalone");
		await expect.poll(() => server.stats.closed, { timeout: 5000 }).toBe(server.stats.connections);
		expect(sawCredentials(server)).toBe(false);
	});

	test("with the wrong pin it throws the TlsPinError after one connection and sends nothing", async () => {
		const server = await controller(standalone);
		const err = await rejection(identifyController({ baseUrl: server.url, tls: { spkiPins: [OTHER_PIN] }, timeoutMs: 5000 }));
		expect(err?.name).toBe("TlsPinError");
		expect(err.code).toBe("TLS_PIN_MISMATCH");
		await expect.poll(() => server.stats.closed, { timeout: 5000 }).toBe(1);
		expect(server.stats.connections).toBe(1);
		expect(server.stats.requests).toHaveLength(0);
		expect(server.stats.bytes).toBe(0);
	});
});

describe("config and lifecycle", () => {
	test("a credential getter that throws, with pins: no connection is made", async () => {
		const server = await controller(officialRoutes());
		const err = await rejection(
			createUnifi({
				baseUrl: server.url,
				tls: { spkiPins: [own.pin] },
				credentials: () => {
					throw new Error("doc-secret-store-down");
				}
			})
		);
		expect(err?.message).toBe("doc-secret-store-down");
		expect(server.stats.connections).toBe(0);
	});

	test("neither a fetch nor pins is CONFIG_FETCH_REQUIRED and nothing connects", async () => {
		const server = await controller(officialRoutes());
		const err = await rejection(createUnifi({ baseUrl: server.url, credentials: { apiKey: API_KEY } }));
		expect(err?.code).toBe("CONFIG_FETCH_REQUIRED");
		expect(server.stats.connections).toBe(0);
	});

	test("a fetch and pins together is CONFIG_TLS_PINS_WITH_FETCH and nothing connects", async () => {
		const server = await controller(officialRoutes());
		const err = await rejection(createUnifi({ baseUrl: server.url, fetch: () => {}, tls: { spkiPins: [own.pin] } }));
		expect(err?.code).toBe("CONFIG_TLS_PINS_WITH_FETCH");
		expect(server.stats.connections).toBe(0);
	});
});
