/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/identify-release-node-stream.test.vitest.mjs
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
 * @fileoverview identifyController releases an answer it does not read. When the body is a Node stream (a `Readable`, no `getReader`, no
 * `cancel`, as node-fetch v2 hands out) it is drained, so the underlying response can finish. Hand-written bodies and documentation
 * addresses only.
 */

import { Readable } from "node:stream";
import { describe, expect, test, vi } from "vitest";
import { identifyController } from "@cldmv/lib-unifi";

const BASE = "https://192.0.2.10";

/** A Node-stream-only body; `seen.ended` goes up when it has been read to its end. */
function nodeBody(seen) {
	const body = new Readable({
		read() {
			this.push(Buffer.from("Not Found"));
			this.push(null);
		}
	});
	body.on("end", () => (seen.ended = true));
	return body;
}

const drained = (seen) => vi.waitFor(() => expect(seen.ended).toBe(true));

describe("identifyController drains an unread Node-stream body", () => {
	test("a root answer that is not read (404)", async () => {
		const seen = {};
		// Only the root answer carries the observable body: the later checks answer a plain 404.
		const fetch = async (url) =>
			new URL(String(url)).pathname === "/"
				? { status: 404, ok: false, headers: new Headers(), body: nodeBody(seen) }
				: new Response("Not Found", { status: 404 });
		await identifyController({ baseUrl: BASE, fetch });
		await drained(seen);
	});

	test("a response that followed a redirect anyway", async () => {
		const seen = {};
		const fetch = async () => ({ status: 200, ok: true, redirected: true, headers: new Headers(), body: nodeBody(seen) });
		await identifyController({ baseUrl: BASE, fetch });
		await drained(seen);
	});

	test("a response with no numeric status", async () => {
		const seen = {};
		const fetch = async () => ({ status: "200", headers: new Headers(), body: nodeBody(seen) });
		await identifyController({ baseUrl: BASE, fetch });
		await drained(seen);
	});

	test("an answer that arrives after the timeout", async () => {
		const seen = {};
		const fetch = () =>
			new Promise((resolve) => setTimeout(() => resolve({ status: 404, headers: new Headers(), body: nodeBody(seen) }), 60));
		await identifyController({ baseUrl: BASE, fetch, timeoutMs: 10 });
		await drained(seen);
	});
});
