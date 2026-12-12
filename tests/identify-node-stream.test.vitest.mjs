/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/identify-node-stream.test.vitest.mjs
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
 * @fileoverview identifyController reads each answer through a bounded reader. A body that is a Node stream (a `Readable`, no
 * `getReader`, as node-fetch v2 hands out) gets the same 64 MiB cap as a web stream: past it the read stops with what was read and the
 * stream is destroyed. Hand-written bodies and documentation addresses only; the oversized body is a generated stream of blanks.
 */

import { Readable } from "node:stream";
import { describe, expect, test } from "vitest";
import { identifyController } from "@cldmv/lib-unifi";

const BASE = "https://192.0.2.10";
const CHUNKS = 80;
const CHUNK_BYTES = 1024 * 1024;
const STANDALONE_STARTING = '<!doctype html><html><head><base href="/manage/"><title>Starting</title></head><body></body></html>';

/** A fetch-like response whose body is a Node `Readable` only; `text()` loads the whole stream, like node-fetch v2. */
function nodeResponse(readable, status = 200) {
	return {
		ok: status >= 200 && status < 300,
		status,
		statusText: "",
		headers: new Headers({ "Content-Type": "text/html" }),
		body: readable,
		async text() {
			const parts = [];
			for await (const chunk of readable) parts.push(Buffer.from(chunk));
			return Buffer.concat(parts).toString("utf8");
		}
	};
}

/** A `Readable` of `lead` followed by `CHUNKS` chunks of blanks, pulled lazily; `seen.pulled` counts the pulls. */
function blanks(seen, lead) {
	let next = 0;
	return new Readable({
		highWaterMark: 1,
		read() {
			next += 1;
			seen.pulled = next;
			if (next === 1) return this.push(Buffer.from(lead));
			if (next > CHUNKS) return this.push(null);
			return this.push(Buffer.alloc(CHUNK_BYTES, 32));
		}
	});
}

/** A fetch answering "/" with `make()` and everything else 404. */
const fetchWith = (make) => async (url) =>
	new URL(String(url)).pathname === "/" ? make() : nodeResponse(Readable.from([Buffer.from("Not Found")]), 404);

describe("identifyController reads a Node-stream body through the bounded reader", () => {
	test("a small Node-stream body is read and identified", async () => {
		const fetch = fetchWith(() => nodeResponse(Readable.from([Buffer.from(STANDALONE_STARTING)])));
		expect((await identifyController({ baseUrl: BASE, fetch })).kind).toBe("standalone");
	});

	test("a body over the cap is cut at the cap, still identified from what was read, and the stream is destroyed early", async () => {
		const seen = { pulled: 0 };
		const body = blanks(seen, STANDALONE_STARTING);
		const result = await identifyController({ baseUrl: BASE, fetch: fetchWith(() => nodeResponse(body)) });
		expect(result.kind).toBe("standalone");
		expect(seen.pulled).toBeLessThan(CHUNKS - 8);
		expect(body.destroyed).toBe(true);
	});
});
