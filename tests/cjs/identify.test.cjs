/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/cjs/identify.test.cjs
 *	@Date: 2026-12-09T14:30:00-08:00 (1796855400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T14:30:00-08:00 (1796855400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Requires the BUILT package (dist/index.cjs) and checks that `identifyController`
 * is exported beside the factory, then makes one stubbed call through dist/ (a fake fetch, no
 * network). Run after `npm run build`: `node tests/cjs/identify.test.cjs`.
 */

const assert = require("node:assert");
const path = require("node:path");

const dist = path.resolve(__dirname, "..", "..", "dist");
const lib = require(path.join(dist, "index.cjs"));
const { identifyController, createUnifi } = lib;

assert.strictEqual(typeof identifyController, "function", "require(dist).identifyController must be exported");
assert.strictEqual(typeof createUnifi, "function", "require(dist).createUnifi must still be the factory");
assert.strictEqual(lib.default, createUnifi, "require(dist).default must still be the factory");

(async () => {
	const requests = [];
	const fetch = async (url, init) => {
		requests.push({ url: String(url), init });
		const pathname = new URL(String(url)).pathname;
		if (pathname === "/") return new Response("<html><body>Console</body></html>", { status: 200 });
		if (pathname === "/proxy/network/api") return new Response("Cannot GET /api", { status: 404 });
		return new Response("Not Found", { status: 404 });
	};
	const result = await identifyController({ baseUrl: "https://192.0.2.1", fetch });
	assert.strictEqual(result.kind, "unifi-os");
	assert.deepStrictEqual(result.unverified, ["proxy-network-api"]);
	assert.deepStrictEqual(
		requests.map((r) => new URL(r.url).pathname),
		["/", "/proxy/network/api"]
	);
	for (const { init } of requests) {
		assert.strictEqual(init.redirect, "manual");
		assert.strictEqual(init.method, "GET");
		assert.strictEqual(init.credentials, "omit");
		for (const name of Object.keys(init.headers ?? {})) {
			assert.ok(
				!["cookie", "authorization", "x-api-key", "x-csrf-token"].includes(name.toLowerCase()),
				`credential header ${name} was sent`
			);
		}
	}
	console.log("test:cjs identify: dist/ exports identifyController and answers a stubbed call");
})().catch((err) => {
	console.error(err);
	process.exit(1);
});
