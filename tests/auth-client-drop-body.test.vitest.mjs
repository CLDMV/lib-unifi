/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/auth-client-drop-body.test.vitest.mjs
 *	@Date: 2026-12-11T00:00:00-08:00 (1796976000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-11T17:36:26-08:00 (1797039386)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A response the legacy auth closure does not read is released: the body stream is cancelled. Covers the detection
 * check's non-2xx answer, the 401 that triggers a re-login (the first response, not the replay), and both login answers once their
 * headers are read. Hand-written routes and documentation values only; each body is a stream whose cancel is observable.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { transportsFor } from "../src/lib/registry.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };

/** A response with a small body stream; `seen.cancelled` goes up when the stream is cancelled, `seen.read` when it is read. */
function observed(seen, status, headers = {}) {
	const stream = new ReadableStream({
		start(controller) {
			controller.enqueue(new TextEncoder().encode("{}"));
		},
		cancel() {
			seen.cancelled = true;
		}
	});
	return new Response(stream, { status, headers });
}

/** Wraps a mock response's status and headers around an observable body. */
async function observedLike(seen, res) {
	return observed(seen, res.status, res.headers);
}

async function open(fetch) {
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	const ctx = await unifi.slothlet.context.get();
	return { unifi, entry: transportsFor(ctx.unifi.handle) };
}

describe("a response that is not read is released", () => {
	test("detectCheck: a non-2xx answer is cancelled", async () => {
		const seen = { cancelled: false };
		const base = mockFetch(legacyRoutes());
		const fetch = (url, init) => (/\/stat\/sysinfo$/.test(new URL(String(url)).pathname) ? observed(seen, 500) : base(url, init));
		const { unifi, entry } = await open(fetch);
		await entry.call("session.login", { table: "legacy" });
		expect(await entry.call("detect.sysinfo", { table: "legacy" })).toBeNull();
		expect(seen.cancelled).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("the 401 that triggers a re-login is cancelled, and the replay still answers", async () => {
		const seen = { cancelled: false };
		const base = mockFetch(legacyRoutes());
		let first = true;
		const fetch = (url, init) => {
			if (/\/rest\/networkconf$/.test(new URL(String(url)).pathname) && first) {
				first = false;
				return observed(seen, 401);
			}
			return base(url, init);
		};
		const { unifi, entry } = await open(fetch);
		await entry.call("session.login", { table: "legacy" });
		const rows = await entry.call("networks.list", { table: "legacy" });
		expect(rows).toBeTruthy();
		expect(first).toBe(false);
		expect(seen.cancelled).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("a successful UniFi OS login response is cancelled", async () => {
		const seen = { cancelled: false };
		const base = mockFetch(legacyRoutes());
		const fetch = async (url, init) => {
			const res = await base(url, init);
			return new URL(String(url)).pathname === "/api/auth/login" ? observedLike(seen, res) : res;
		};
		const { unifi, entry } = await open(fetch);
		expect(await entry.call("session.login", { table: "legacy" })).toEqual({ loginType: "unifi_os" });
		expect(seen.cancelled).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("a failed UniFi OS login response is cancelled", async () => {
		const osSeen = { cancelled: false };
		const legacySeen = { cancelled: false };
		const base = mockFetch(legacyRoutes({ login: "legacy" }));
		const fetch = async (url, init) => {
			const pathname = new URL(String(url)).pathname;
			if (pathname === "/api/auth/login") return observed(osSeen, 403);
			const res = await base(url, init);
			return pathname === "/api/login" ? observedLike(legacySeen, res) : res;
		};
		const { unifi, entry } = await open(fetch);
		expect(await entry.call("session.login", { table: "legacy" })).toEqual({ loginType: "legacy" });
		expect(osSeen.cancelled).toBe(true);
		expect(legacySeen.cancelled).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("a failed legacy login response is cancelled", async () => {
		const osSeen = { cancelled: false };
		const legacySeen = { cancelled: false };
		const fetch = (url) => {
			const pathname = new URL(String(url)).pathname;
			if (pathname === "/api/auth/login") return observed(osSeen, 403);
			if (pathname === "/api/login") return observed(legacySeen, 403);
			return new Response("{}", { status: 404 });
		};
		const { unifi, entry } = await open(fetch);
		await expect(entry.call("session.login", { table: "legacy" })).rejects.toMatchObject({ code: "AUTH_LOGIN_FAILED" });
		expect(osSeen.cancelled).toBe(true);
		expect(legacySeen.cancelled).toBe(true);
		await unifi.slothlet.shutdown();
	});
});
