/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/node-stream-body-cap.test.vitest.mjs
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
 * @fileoverview A response body that is a Node stream (a `Readable`, no `getReader`, as node-fetch v2 hands out) gets the same size cap
 * as a web-stream body: over the cap the stream is destroyed and the read fails, and host detection reads at most its 64 KiB. Hand-written
 * routes and documentation values only; the oversized bodies are generated streams of blanks that count how many chunks were pulled.
 */

import { Readable } from "node:stream";
import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { transportsFor } from "../src/lib/registry.mjs";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const CHUNKS = 80;
const CHUNK_BYTES = 1024 * 1024;

/** A fetch-like response whose body is a Node `Readable` only: no `getReader`, and a `text()` that loads the whole stream, like node-fetch v2. */
function nodeResponse(readable, status = 200, headers = {}) {
	return {
		ok: status >= 200 && status < 300,
		status,
		statusText: "",
		headers: new Headers(headers),
		body: readable,
		async text() {
			const parts = [];
			for await (const chunk of readable) parts.push(Buffer.from(chunk));
			return Buffer.concat(parts).toString("utf8");
		}
	};
}

/** A `Readable` of `chunks` blanks pulled lazily (after an optional `lead` text); `seen.pulled` counts the pulls. */
function blanks(seen, { chunks = CHUNKS, chunkBytes = CHUNK_BYTES, lead = "" } = {}) {
	let next = 0;
	return new Readable({
		highWaterMark: 1,
		read() {
			if (next === 0 && lead) {
				next += 1;
				seen.pulled = next;
				return this.push(Buffer.from(lead));
			}
			if (next >= chunks) return this.push(null);
			next += 1;
			seen.pulled = next;
			return this.push(Buffer.alloc(chunkBytes, 32));
		}
	});
}

/** Re-serves a mock response as a Node-stream response. */
async function asNodeStream(res) {
	return nodeResponse(Readable.from([Buffer.from(await res.text())]), res.status, Object.fromEntries(res.headers));
}

async function open(fetch, credentials = LEGACY_CREDS) {
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials });
	const ctx = await unifi.slothlet.context.get();
	return { unifi, entry: transportsFor(ctx.unifi.handle) };
}

/** A fetch that answers paths matching `pattern` with `make()` and everything else from `routes`. */
function overriding(pattern, make, routes = legacyRoutes()) {
	const base = mockFetch(routes);
	return (url, init) => (pattern.test(new URL(String(url)).pathname) ? make() : base(url, init));
}

describe("a Node-stream body is capped like a web-stream body", () => {
	test("under the cap it answers", async () => {
		const base = mockFetch(legacyRoutes());
		const fetch = async (url, init) => {
			const res = await base(url, init);
			return /\/rest\/networkconf$/.test(new URL(String(url)).pathname) ? asNodeStream(res) : res;
		};
		const { unifi, entry } = await open(fetch);
		const rows = await entry.call("networks.list", { table: "legacy" });
		expect(rows).toBeTruthy();
		expect(JSON.stringify(rows).length).toBeGreaterThan(10);
		await unifi.slothlet.shutdown();
	});

	test("over 64 MiB it fails with TRANSPORT_BODY_TOO_LARGE and the stream is destroyed early", async () => {
		const seen = { pulled: 0 };
		const body = blanks(seen);
		const { unifi, entry } = await open(overriding(/\/rest\/networkconf$/, () => nodeResponse(body)));
		await expect(entry.call("networks.list", { table: "legacy" })).rejects.toMatchObject({ code: "TRANSPORT_BODY_TOO_LARGE" });
		expect(seen.pulled).toBeLessThan(CHUNKS - 8);
		expect(body.destroyed).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("the official closure caps a Node-stream body too", async () => {
		const seen = { pulled: 0 };
		const body = blanks(seen);
		const { unifi, entry } = await open(
			overriding(/\/info$/, () => nodeResponse(body), officialRoutes()),
			{ apiKey: "doc-api-key" }
		);
		await expect(entry.call("info", { table: "official" })).rejects.toMatchObject({ code: "TRANSPORT_BODY_TOO_LARGE" });
		expect(seen.pulled).toBeLessThan(CHUNKS - 8);
		expect(body.destroyed).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("host detection reads at most 64 KiB, still scans it, and destroys the stream", async () => {
		const seen = { pulled: 0 };
		const body = blanks(seen, { lead: "Cannot GET /api" });
		const { unifi, entry } = await open(overriding(/^\/proxy\/network\/api$/, () => nodeResponse(body, 404)));
		expect(await entry.call("detect.host", { table: "legacy" })).toBe("udm");
		expect(seen.pulled).toBeLessThan(CHUNKS - 8);
		expect(body.destroyed).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("host detection does not find a marker that starts past the first 64 KiB", async () => {
		const padded = () => nodeResponse(Readable.from([Buffer.from(`${" ".repeat(70 * 1024)}Cannot GET /api`)]), 404);
		const { unifi, entry } = await open(overriding(/^\/proxy\/(network|protect)\/api$/, padded));
		expect(await entry.call("detect.host", { table: "legacy" })).toBe("unknown");
		await unifi.slothlet.shutdown();
	});

	test("the probe still counts an over-limit Node-stream list as the route answering", async () => {
		const seen = { pulled: 0 };
		const body = blanks(seen);
		const { unifi } = await open(overriding(/\/stat\/sta$/, () => nodeResponse(body)));
		const report = await unifi.capabilities();
		expect(report.clients).toBe("legacy");
		expect(seen.pulled).toBeLessThan(CHUNKS - 8);
		expect(body.destroyed).toBe(true);
		await unifi.slothlet.shutdown();
	});
});
