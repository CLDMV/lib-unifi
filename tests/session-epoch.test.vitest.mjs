/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/session-epoch.test.vitest.mjs
 *	@Date: 2026-12-09T23:51:45-08:00 (1796889105)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:02:31-08:00 (1796889751)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The session epoch: a counter that changes whenever a cached route choice could be stale. The legacy closure bumps its
 * own on every login (the first, a 401 re-login) and on `clearAll`, as a count of sessions; the row cache is not keyed to it.
 * `session.mjs` holds the instance-level one, bumped when the probe sees a different controller, and builds the token the row cache is
 * keyed to from it.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { transportsFor } from "../src/lib/registry.mjs";
import { adoptController, bumpEpoch, epochToken, getEpoch } from "../src/lib/session.mjs";
import { legacyRoutes, mockFetch, CONTROLLER, LEGACY_ROOT } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };

async function entryOf(unifi) {
	const ctx = await unifi.slothlet.context.get();
	return transportsFor(ctx.unifi.handle);
}

describe("session.mjs epoch", () => {
	let start;
	beforeEach(() => {
		start = getEpoch();
	});

	test("starts as a number and bumps by one", () => {
		expect(typeof start).toBe("number");
		expect(bumpEpoch()).toBe(start + 1);
		expect(getEpoch()).toBe(start + 1);
	});

	test("the token changes when the epoch bumps, not otherwise", () => {
		const before = epochToken();
		expect(epochToken()).toBe(before);
		bumpEpoch();
		expect(epochToken()).not.toBe(before);
	});

	test("the token also follows the controller the probe saw", () => {
		const report = (version) => ({ official: true, controller: { surface: "unifi-os", network: { version }, os: { version: null } } });
		adoptController(report("10.0.1"));
		const before = epochToken();
		expect(adoptController(report("10.0.1"))).toBe(false);
		expect(epochToken()).toBe(before);
		expect(adoptController(report("10.0.2"))).toBe(true);
		expect(epochToken()).not.toBe(before);
	});
});

describe("the legacy closure's login epoch", () => {
	test("meta carries an epoch that is 0 before any login and bumps on login", async () => {
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(legacyRoutes()), credentials: LEGACY_CREDS });
		const entry = await entryOf(unifi);
		const first = (await entry.call("session.meta", { table: "legacy" })).epoch;
		expect(first).toBe(0);
		await entry.call("session.login", { table: "legacy" });
		const second = (await entry.call("session.meta", { table: "legacy" })).epoch;
		expect(second).toBe(1);
		await entry.call("session.login", { table: "legacy" });
		expect((await entry.call("session.meta", { table: "legacy" })).epoch).toBe(2);
		await unifi.slothlet.shutdown();
	});

	test("a 401 re-login bumps it", async () => {
		let hits = 0;
		const routes = [
			{
				path: `${LEGACY_ROOT}/s/default/rest/networkconf`,
				match: () => (hits += 1) === 1,
				status: 401,
				body: { meta: { rc: "error", msg: "api.err.LoginRequired" } }
			},
			...legacyRoutes()
		];
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(routes), credentials: LEGACY_CREDS });
		const entry = await entryOf(unifi);
		await entry.call("session.login", { table: "legacy" });
		const before = (await entry.call("session.meta", { table: "legacy" })).epoch;
		await entry.call("networks.list", { table: "legacy" });
		expect(hits).toBeGreaterThanOrEqual(1);
		expect((await entry.call("session.meta", { table: "legacy" })).epoch).toBe(before + 1);
		await unifi.slothlet.shutdown();
	});

	test("clearAll (what a refresh runs) bumps it, and a probe refresh does too", async () => {
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(legacyRoutes()), credentials: LEGACY_CREDS });
		const entry = await entryOf(unifi);
		await entry.call("session.login", { table: "legacy" });
		const before = (await entry.call("session.meta", { table: "legacy" })).epoch;
		await entry.call("session.clearAll", { table: "legacy" });
		const cleared = (await entry.call("session.meta", { table: "legacy" })).epoch;
		expect(cleared).toBeGreaterThan(before);
		await unifi.capabilities({ refresh: true });
		expect((await entry.call("session.meta", { table: "legacy" })).epoch).toBeGreaterThan(cleared);
		await unifi.slothlet.shutdown();
	});

	test("the epoch is a bare number: it carries no cookie, token or credential", async () => {
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(legacyRoutes()), credentials: LEGACY_CREDS });
		const entry = await entryOf(unifi);
		await entry.call("session.login", { table: "legacy" });
		const meta = await entry.call("session.meta", { table: "legacy" });
		expect(Number.isInteger(meta.epoch)).toBe(true);
		expect(JSON.stringify(meta)).not.toContain("doc-token-cookie");
		await unifi.slothlet.shutdown();
	});
});
