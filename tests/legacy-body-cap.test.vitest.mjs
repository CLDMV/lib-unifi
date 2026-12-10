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
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const CHUNKS = 256;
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

	test("a host detection answer is truncated and scanned: the marker ahead of 70 KB of padding is still found", async () => {
		const seen = { pulled: 0, cancelled: false };
		const base = mockFetch(legacyRoutes());
		const fetch = (url, init) => {
			if (new URL(String(url)).pathname !== "/proxy/network/api") return base(url, init);
			const text = `Cannot GET /api${" ".repeat(70 * 1024)}`;
			seen.pulled = 1;
			return new Response(text, { status: 404 });
		};
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const ctx = await unifi.slothlet.context.get();
		const entry = transportsFor(ctx.unifi.handle);
		expect(await entry.call("detect.host", { table: "legacy" })).toBe("udm");
		await unifi.slothlet.shutdown();
	});

	test("a lying Content-Length (small, body huge) is still cut off by the stream count", async () => {
		const seen = { pulled: 0, cancelled: false };
		const base = mockFetch(legacyRoutes());
		const fetch = (url, init) =>
			/\/rest\/networkconf$/.test(new URL(String(url)).pathname) ? bigResponse(seen, 200, { "content-length": "10" }) : base(url, init);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const ctx = await unifi.slothlet.context.get();
		const entry = transportsFor(ctx.unifi.handle);
		await expect(entry.call("networks.list", { table: "legacy" })).rejects.toMatchObject({ code: "TRANSPORT_BODY_TOO_LARGE" });
		expect(seen.pulled).toBeLessThan(CHUNKS / 2);
		expect(seen.cancelled).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("a gzip body that is small on the wire but expands past the limit is cut off", async () => {
		const blanks = new ReadableStream({
			start(controller) {
				for (let i = 0; i < 80; i += 1) controller.enqueue(new Uint8Array(CHUNK_BYTES).fill(32));
				controller.close();
			}
		});
		const gzipped = new Uint8Array(await new Response(blanks.pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
		expect(gzipped.byteLength).toBeLessThan(1024 * 1024);
		const base = mockFetch(legacyRoutes());
		const fetch = (url, init) =>
			/\/rest\/networkconf$/.test(new URL(String(url)).pathname)
				? new Response(new Response(gzipped).body.pipeThrough(new DecompressionStream("gzip")), {
						status: 200,
						headers: { "content-length": String(gzipped.byteLength), "content-encoding": "gzip" }
					})
				: base(url, init);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const ctx = await unifi.slothlet.context.get();
		const entry = transportsFor(ctx.unifi.handle);
		await expect(entry.call("networks.list", { table: "legacy" })).rejects.toMatchObject({ code: "TRANSPORT_BODY_TOO_LARGE" });
		await unifi.slothlet.shutdown();
	});

	test("the official closure reads through the same bounded reader", async () => {
		const seen = { pulled: 0, cancelled: false };
		const base = mockFetch(officialRoutes());
		const fetch = (url, init) => (/\/info$/.test(new URL(String(url)).pathname) ? bigResponse(seen, 200) : base(url, init));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
		const ctx = await unifi.slothlet.context.get();
		const entry = transportsFor(ctx.unifi.handle);
		await expect(entry.call("info", { table: "official" })).rejects.toMatchObject({ code: "TRANSPORT_BODY_TOO_LARGE" });
		expect(seen.pulled).toBeLessThan(CHUNKS / 2);
		expect(seen.cancelled).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("an over-limit list does not turn the capability off: the lane stays and the leaf rejects with the real error", async () => {
		const seen = { pulled: 0, cancelled: false };
		const { unifi } = await open(/\/stat\/sta$/, seen);
		const report = await unifi.capabilities();
		expect(report.clients).toBe("legacy");
		await expect(unifi.clients.list()).rejects.toMatchObject({ code: "TRANSPORT_BODY_TOO_LARGE" });
		await unifi.slothlet.shutdown();
	});

	test("an over-limit official list keeps its lane too", async () => {
		const seen = { pulled: 0, cancelled: false };
		const base = mockFetch(officialRoutes());
		const fetch = (url, init) => (/\/clients$/.test(new URL(String(url)).pathname) ? bigResponse(seen, 200) : base(url, init));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
		expect((await unifi.capabilities()).clients).toBe("official");
		await unifi.slothlet.shutdown();
	});
});
