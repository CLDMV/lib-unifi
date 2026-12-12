/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/shutdown-release-node-stream.test.vitest.mjs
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
 * @fileoverview An answer that arrives after the shutdown is released before the refusal is thrown, on both closures, when its body is a
 * Node stream (a `Readable`, no `getReader`, no `cancel`, as node-fetch v2 hands out): the stream is drained so the underlying response can
 * finish. Hand-written routes and documentation values only.
 */

import { Readable } from "node:stream";
import { describe, expect, test, vi } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { transportsFor } from "../src/lib/registry.mjs";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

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

const drained = (seen) => vi.waitFor(() => expect(seen.ended).toBe(true));

async function open(fetch, credentials = LEGACY_CREDS) {
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials });
	const ctx = await unifi.slothlet.context.get();
	return { unifi, entry: transportsFor(ctx.unifi.handle) };
}

describe("an answer that arrives after the shutdown is released before the refusal", () => {
	/** A fetch that holds the request for `pattern` until `release()`, then answers it with `answer()`. */
	function held(pattern, base, answer) {
		let release;
		const gate = new Promise((resolve) => (release = resolve));
		let hit;
		const hitPromise = new Promise((resolve) => (hit = resolve));
		const fetch = (url, init) => {
			if (!pattern.test(new URL(String(url)).pathname)) return base(url, init);
			hit();
			return gate.then(answer);
		};
		return { fetch, hit: hitPromise, release };
	}

	test("legacy send: the answer's Node-stream body is drained and the refusal is thrown", async () => {
		const seen = {};
		const { fetch, hit, release } = held(/\/rest\/networkconf$/, mockFetch(legacyRoutes()), () => nodeResponse(seen, 200));
		const { unifi, entry } = await open(fetch);
		await entry.call("session.login", { table: "legacy" });
		const pending = entry.call("networks.list", { table: "legacy" }).catch((error) => error);
		await hit;
		await unifi.slothlet.shutdown();
		release();
		expect(await pending).toMatchObject({ code: "TRANSPORT_NOT_REGISTERED" });
		await drained(seen);
	});

	test("official send: the answer's Node-stream body is drained and the refusal is thrown", async () => {
		const seen = {};
		const { fetch, hit, release } = held(/\/info$/, mockFetch(officialRoutes()), () => nodeResponse(seen, 200));
		const { unifi, entry } = await open(fetch, { apiKey: "doc-api-key" });
		const pending = entry.call("info", { table: "official" }).catch((error) => error);
		await hit;
		await unifi.slothlet.shutdown();
		release();
		expect(await pending).toMatchObject({ code: "TRANSPORT_NOT_REGISTERED" });
		await drained(seen);
	});
});
