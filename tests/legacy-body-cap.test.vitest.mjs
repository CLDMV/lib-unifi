/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/legacy-body-cap.test.vitest.mjs
 *	@Date: 2026-12-10T03:22:40-08:00 (1796901760)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-10T03:22:46-08:00 (1796901766)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The legacy auth closure reads every response body through one bounded reader: past the limit the stream is cancelled
 * and the read fails, so a fast, huge body cannot use unbounded memory. Hand-written routes and documentation values only; the
 * oversized bodies are generated streams of blanks that count how many chunks were pulled.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { transportsFor } from "../src/lib/registry.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const CHUNKS = 128;
const CHUNK_BYTES = 1024 * 1024;

/** A response whose body is `CHUNKS` chunks of blanks, pulled lazily; `seen.pulled` counts the pulls, `seen.cancelled` the release. */
function bigResponse(seen, status, headers = {}) {
	let next = 0;
	const stream = new ReadableStream(
		{
			pull(controller) {
				if (next >= CHUNKS) return controller.close();
				next += 1;
				seen.pulled = next;
				controller.enqueue(new Uint8Array(CHUNK_BYTES).fill(32));
			},
			cancel() {
				seen.cancelled = true;
			}
		},
		{ highWaterMark: 0 }
	);
	return new Response(stream, { status, headers });
}

/** A fetch that answers paths matching `pattern` with the oversized body and everything else from the mock routes. */
function oversizedOn(pattern, seen, status = 200) {
	const base = mockFetch(legacyRoutes());
	const fetch = (url, init) => (pattern.test(new URL(String(url)).pathname) ? bigResponse(seen, status) : base(url, init));
	fetch.calls = base.calls;
	return fetch;
}

async function open(pattern, seen, status) {
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: oversizedOn(pattern, seen, status), credentials: LEGACY_CREDS });
	const ctx = await unifi.slothlet.context.get();
	return { unifi, entry: transportsFor(ctx.unifi.handle) };
}

describe("the legacy closure caps every response body it reads", () => {
	test("a request read over the limit is cut off and fails with TRANSPORT_BODY_TOO_LARGE", async () => {
		const seen = { pulled: 0, cancelled: false };
		const { unifi, entry } = await open(/\/rest\/networkconf$/, seen);
		await expect(entry.call("networks.list", { table: "legacy" })).rejects.toMatchObject({ code: "TRANSPORT_BODY_TOO_LARGE" });
		expect(seen.pulled).toBeLessThan(CHUNKS / 2);
		expect(seen.cancelled).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("a detection check over the limit is cut off and answers null", async () => {
		const seen = { pulled: 0, cancelled: false };
		const { unifi, entry } = await open(/\/stat\/sysinfo$/, seen);
		await entry.call("session.login", { table: "legacy" });
		expect(await entry.call("detect.sysinfo", { table: "legacy" })).toBeNull();
		expect(seen.pulled).toBeLessThan(CHUNKS / 2);
		expect(seen.cancelled).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("a host detection answer over the limit is cut off and the host stays unknown", async () => {
		const seen = { pulled: 0, cancelled: false };
		const { unifi, entry } = await open(/^\/proxy\/(network|protect)\/api$/, seen, 404);
		expect(await entry.call("detect.host", { table: "legacy" })).toBe("unknown");
		expect(seen.pulled).toBeLessThan(CHUNKS / 2);
		expect(seen.cancelled).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("a declared Content-Length over the limit fails before the body is read", async () => {
		const seen = { pulled: 0, cancelled: false };
		const base = mockFetch(legacyRoutes());
		const fetch = (url, init) => {
			if (!/\/rest\/networkconf$/.test(new URL(String(url)).pathname)) return base(url, init);
			return bigResponse(seen, 200, { "content-length": String(CHUNKS * CHUNK_BYTES) });
		};
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const ctx = await unifi.slothlet.context.get();
		const entry = transportsFor(ctx.unifi.handle);
		await expect(entry.call("networks.list", { table: "legacy" })).rejects.toMatchObject({ code: "TRANSPORT_BODY_TOO_LARGE" });
		expect(seen.pulled).toBe(0);
		await unifi.slothlet.shutdown();
	});
});
