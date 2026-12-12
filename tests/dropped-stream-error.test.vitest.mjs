/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/dropped-stream-error.test.vitest.mjs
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
 * @fileoverview A Node stream body that errors after it was released (dropped unread and drained) must not crash the process with an
 * unhandled 'error' event: the release swallows the stream's late error. Covered on the legacy closure's detection check and on
 * identifyController. Hand-written routes and documentation values only.
 */

import { Readable } from "node:stream";
import { describe, expect, test } from "vitest";
import { createUnifi, identifyController } from "@cldmv/lib-unifi";
import { transportsFor } from "../src/lib/registry.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

/** A Node-stream-only body that fails with a socket-like error as soon as something reads from it. */
function failingBody() {
	return new Readable({
		read() {
			setImmediate(() => this.destroy(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })));
		}
	});
}

/** Records every uncaught exception while `run` and a short wait for late stream errors go by. */
async function uncaughtDuring(run) {
	const caught = [];
	const listener = (error) => caught.push(error);
	process.on("uncaughtException", listener);
	try {
		const result = await run();
		await new Promise((resolve) => setTimeout(resolve, 50));
		return { result, caught };
	} finally {
		process.off("uncaughtException", listener);
	}
}

describe("a Node stream that errors after it was released", () => {
	test("legacy detection check: the non-2xx answer's late error is swallowed and the check still answers null", async () => {
		const base = mockFetch(legacyRoutes());
		const fetch = (url, init) =>
			/\/stat\/sysinfo$/.test(new URL(String(url)).pathname)
				? { ok: false, status: 500, statusText: "", headers: new Headers(), body: failingBody() }
				: base(url, init);
		const unifi = await createUnifi({
			baseUrl: CONTROLLER,
			fetch,
			credentials: { legacy: { username: "digby", password: "doc-password" } }
		});
		const entry = transportsFor((await unifi.slothlet.context.get()).unifi.handle);
		await entry.call("session.login", { table: "legacy" });
		const { result, caught } = await uncaughtDuring(() => entry.call("detect.sysinfo", { table: "legacy" }));
		expect(result).toBeNull();
		expect(caught).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("identifyController: an unread answer's late error is swallowed and the result is the one a plain 404 gives", async () => {
		const plain = await identifyController({
			baseUrl: "https://192.0.2.10",
			fetch: async () => new Response("Not Found", { status: 404 })
		});
		const fetch = async (url) =>
			new URL(String(url)).pathname === "/"
				? { status: 404, ok: false, headers: new Headers(), body: failingBody() }
				: new Response("Not Found", { status: 404 });
		const { result, caught } = await uncaughtDuring(() => identifyController({ baseUrl: "https://192.0.2.10", fetch }));
		expect(caught).toEqual([]);
		expect(result.kind).toBe(plain.kind);
	});
});
