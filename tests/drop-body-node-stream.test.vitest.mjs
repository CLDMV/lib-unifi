/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/drop-body-node-stream.test.vitest.mjs
 *	@Date: 2026-12-11T00:00:00-08:00 (1796976000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-11T17:36:32-08:00 (1797039392)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A response the legacy and official closures do not read is released when its body is a Node stream (a `Readable`, no
 * `getReader`, no `cancel`, as node-fetch v2 hands out): the stream is drained, not destroyed, so the underlying response can finish and
 * free its socket. Covers every unread-body path of the legacy closure. Hand-written routes and
 * documentation values only; each body is a stream whose end is observable.
 */

import { Readable } from "node:stream";
import { describe, expect, test, vi } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { transportsFor } from "../src/lib/registry.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };

/** A Node-stream-only response: `seen.ended` goes up when the stream has been read to its end (drained), `seen.destroyed` when destroyed. */
function nodeResponse(seen, status, headers = {}) {
	const body = new Readable({
		read() {
			this.push(Buffer.from("{}"));
			this.push(null);
		}
	});
	body.on("end", () => (seen.ended = true));
	body.on("close", () => (seen.destroyed = body.destroyed && !body.readableEnded));
	return { ok: status >= 200 && status < 300, status, statusText: "", headers: new Headers(headers), body };
}

/** The same status and headers as a mock response, with an observable Node-stream body. */
function nodeLike(seen, res) {
	return nodeResponse(seen, res.status, Object.fromEntries(res.headers));
}

const drained = (seen) => vi.waitFor(() => expect(seen.ended).toBe(true));

async function open(fetch, credentials = LEGACY_CREDS) {
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials });
	const ctx = await unifi.slothlet.context.get();
	return { unifi, entry: transportsFor(ctx.unifi.handle) };
}

describe("an unread Node-stream body is drained", () => {
	test("detectCheck: a non-2xx answer", async () => {
		const seen = {};
		const base = mockFetch(legacyRoutes());
		const fetch = (url, init) => (/\/stat\/sysinfo$/.test(new URL(String(url)).pathname) ? nodeResponse(seen, 500) : base(url, init));
		const { unifi, entry } = await open(fetch);
		await entry.call("session.login", { table: "legacy" });
		expect(await entry.call("detect.sysinfo", { table: "legacy" })).toBeNull();
		await drained(seen);
		expect(seen.destroyed).toBeFalsy();
		await unifi.slothlet.shutdown();
	});

	test("the 401 that triggers a re-login, and the replay still answers", async () => {
		const seen = {};
		const base = mockFetch(legacyRoutes());
		let first = true;
		const fetch = (url, init) => {
			if (/\/rest\/networkconf$/.test(new URL(String(url)).pathname) && first) {
				first = false;
				return nodeResponse(seen, 401);
			}
			return base(url, init);
		};
		const { unifi, entry } = await open(fetch);
		await entry.call("session.login", { table: "legacy" });
		expect(await entry.call("networks.list", { table: "legacy" })).toBeTruthy();
		await drained(seen);
		await unifi.slothlet.shutdown();
	});

	test("a successful UniFi OS login response", async () => {
		const seen = {};
		const base = mockFetch(legacyRoutes());
		const fetch = async (url, init) => {
			const res = await base(url, init);
			return new URL(String(url)).pathname === "/api/auth/login" ? nodeLike(seen, res) : res;
		};
		const { unifi, entry } = await open(fetch);
		expect(await entry.call("session.login", { table: "legacy" })).toEqual({ loginType: "unifi_os" });
		await drained(seen);
		await unifi.slothlet.shutdown();
	});

	test("a failed UniFi OS login response and a successful legacy login response", async () => {
		const osSeen = {};
		const legacySeen = {};
		const base = mockFetch(legacyRoutes({ login: "legacy" }));
		const fetch = async (url, init) => {
			const pathname = new URL(String(url)).pathname;
			if (pathname === "/api/auth/login") return nodeResponse(osSeen, 403);
			const res = await base(url, init);
			return pathname === "/api/login" ? nodeLike(legacySeen, res) : res;
		};
		const { unifi, entry } = await open(fetch);
		expect(await entry.call("session.login", { table: "legacy" })).toEqual({ loginType: "legacy" });
		await drained(osSeen);
		await drained(legacySeen);
		await unifi.slothlet.shutdown();
	});

	test("a failed legacy login response", async () => {
		const osSeen = {};
		const legacySeen = {};
		const fetch = (url) => {
			const pathname = new URL(String(url)).pathname;
			if (pathname === "/api/auth/login") return nodeResponse(osSeen, 403);
			if (pathname === "/api/login") return nodeResponse(legacySeen, 403);
			return new Response("{}", { status: 404 });
		};
		const { unifi, entry } = await open(fetch);
		await expect(entry.call("session.login", { table: "legacy" })).rejects.toMatchObject({ code: "AUTH_LOGIN_FAILED" });
		await drained(osSeen);
		await drained(legacySeen);
		await unifi.slothlet.shutdown();
	});
});
