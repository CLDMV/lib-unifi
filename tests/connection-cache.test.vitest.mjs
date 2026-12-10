/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/connection-cache.test.vitest.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:00:00-08:00 (1796889600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The row cache belongs to the connection (lib-unifi#33). The row that answered is remembered for as long as the instance
 * talks to the same controller: a 401 re-login is the same connection and keeps it, and so does a refresh whose probe sees the same
 * controller. A probe that sees a different controller (another surface, another version) drops it, so the next call walks again. A
 * remembered row that is refused is still evicted and walked past (see the refusal tests in walk-leaves.test.vitest.mjs and
 * walk.test.vitest.mjs).
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { fixture } from "./helpers/mock-fetch.mjs";
import { officialRoutes, legacyRoutes, mockFetch, CONTROLLER, OFFICIAL_ROOT, SITE_ID } from "./helpers/routes.mjs";

const BOTH_CREDS = { apiKey: "doc-api-key", legacy: { username: "digby", password: "doc-password" } };
const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const SITE = `${OFFICIAL_ROOT}/sites/${SITE_ID}`;
const REFUSED = { statusCode: 404, statusName: "NOT_FOUND", code: "api.not-found", message: "gone" };
const LEGACY_DEVICES = "devices.list@legacy:stat-device";

const loginsOf = (fetch) => fetch.calls.filter((c) => c.method === "POST" && c.pathname === "/api/auth/login").length;
const officialDeviceReads = (fetch) => fetch.calls.filter((c) => c.pathname === `${SITE}/devices`).length;
const legacyDeviceReads = (fetch) => fetch.calls.filter((c) => c.pathname.endsWith("/stat/device")).length;

/**
 * A fetch that answers from one route set until `switchController()` and from another after it: the same origin, a different controller.
 * `calls` is both sets' calls.
 */
function twoControllers(first, second) {
	const a = mockFetch(first);
	const b = mockFetch(second);
	const state = { second: false };
	const fetch = (url, init) => (state.second ? b : a)(url, init);
	Object.defineProperty(fetch, "calls", { get: () => [...a.calls, ...b.calls] });
	return { fetch, switchController: () => (state.second = true) };
}

/** A route that answers 401 once, after `arm.on` is set: the session expired, and the closure logs in again and replays. */
function expiresOnce(path) {
	const arm = { on: false, used: false };
	const route = {
		path,
		status: 401,
		body: { meta: { rc: "error", msg: "api.err.LoginRequired" } },
		match: () => arm.on && !arm.used && (arm.used = true)
	};
	return { arm, route };
}

/** Official devices and clients routes that refuse once `state.on` is set, so the legacy rows are the ones that answer. */
function officialRefusing() {
	const state = { on: false };
	const refuse = (path) => ({ method: "GET", path, status: 404, body: REFUSED, match: () => state.on });
	return { state, routes: [refuse(`${SITE}/devices`), refuse(`${SITE}/clients`)] };
}

/** The legacy-only instance: legacy rows only. The both-lanes one: the official row refused after the probe, so a legacy row answers. */
const INSTANCES = [
	{
		name: "a legacy-only instance",
		build: async (front = []) => {
			const refusing = { state: { on: false } };
			const fetch = mockFetch([...front, ...legacyRoutes()]);
			const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
			return { unifi, fetch, refusing };
		}
	},
	{
		name: "a both-lanes instance",
		build: async (front = []) => {
			const refusing = officialRefusing();
			const fetch = mockFetch([...refusing.routes, ...front, ...officialRoutes(), ...legacyRoutes()]);
			const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
			return { unifi, fetch, refusing };
		}
	}
];

describe.each(INSTANCES)("a 401 re-login keeps the row cache: $name", ({ build }) => {
	test("what was cached before the re-login is still the first row tried, and the next call sends only that row", async () => {
		const { arm, route } = expiresOnce("/proxy/network/api/s/default/stat/sta");
		const { unifi, fetch, refusing } = await build([route]);
		await unifi.capabilities();
		refusing.state.on = true;
		await unifi.devices.list();
		await unifi.clients.list();
		expect((await unifi.capabilities()).operations["devices.list"]).toMatchObject({ row: LEGACY_DEVICES, planned: { reason: "cached" } });

		// The 401 on the clients read makes the closure log in again; the devices entry was made under the session that ended.
		const loginsBefore = loginsOf(fetch);
		arm.on = true;
		await unifi.clients.list();
		expect(loginsOf(fetch)).toBe(loginsBefore + 1);

		const operations = (await unifi.capabilities()).operations;
		expect(operations["devices.list"].planned).toMatchObject({ first: LEGACY_DEVICES, reason: "cached" });
		expect(operations["clients.list"].planned.reason).toBe("cached");

		const officialBefore = officialDeviceReads(fetch);
		const legacyBefore = legacyDeviceReads(fetch);
		await unifi.devices.list();
		expect(officialDeviceReads(fetch)).toBe(officialBefore);
		expect(legacyDeviceReads(fetch)).toBe(legacyBefore + 1);
		const entry = (await unifi.capabilities()).operations["devices.list"];
		expect(entry).toMatchObject({ status: "answered", row: LEGACY_DEVICES, reason: "cached", after: [] });
		expect(entry.attempts.map((a) => [a.row, a.outcome])).toEqual([[LEGACY_DEVICES, "answered"]]);
		await unifi.slothlet.shutdown();
	});
});

describe.each(INSTANCES)("a refresh against the same controller keeps the row cache: $name", ({ build }) => {
	test("the cached row stays and the next call sends only that row", async () => {
		const { unifi, fetch, refusing } = await build();
		await unifi.capabilities();
		refusing.state.on = true;
		await unifi.devices.list();
		const refreshed = await unifi.capabilities({ refresh: true });
		expect(refreshed.operations["devices.list"].planned).toMatchObject({ first: LEGACY_DEVICES, reason: "cached" });
		const officialBefore = officialDeviceReads(fetch);
		await unifi.devices.list();
		expect(officialDeviceReads(fetch)).toBe(officialBefore);
		expect((await unifi.capabilities()).operations["devices.list"]).toMatchObject({ row: LEGACY_DEVICES, reason: "cached", after: [] });
		await unifi.slothlet.shutdown();
	});
});

describe("a refresh that sees a different controller drops the row cache", () => {
	test("a different Network version: the next call walks (legacy-only instance)", async () => {
		const { fetch, switchController } = twoControllers(legacyRoutes(), legacyRoutes({ sysinfo: "sysinfo-7.4" }));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const first = await unifi.capabilities();
		await unifi.devices.list();
		expect((await unifi.capabilities()).operations["devices.list"].planned.reason).toBe("cached");
		switchController();
		const refreshed = await unifi.capabilities({ refresh: true });
		expect(refreshed.controller.network.version).not.toBe(first.controller.network.version);
		expect(refreshed.operations["devices.list"].planned.reason).not.toBe("cached");
		await unifi.devices.list();
		expect((await unifi.capabilities()).operations["devices.list"]).toMatchObject({ status: "answered", row: LEGACY_DEVICES });
		expect((await unifi.capabilities()).operations["devices.list"].reason).not.toBe("cached");
		await unifi.slothlet.shutdown();
	});

	test("a different Network version: the next call walks from the newest row again (both-lanes instance)", async () => {
		const refusing = officialRefusing();
		const newer = { method: "GET", path: `${OFFICIAL_ROOT}/info`, body: { ...fixture("official/info"), applicationVersion: "11.0.1" } };
		const { fetch, switchController } = twoControllers(
			[...refusing.routes, ...officialRoutes(), ...legacyRoutes()],
			[...refusing.routes, newer, ...officialRoutes(), ...legacyRoutes()]
		);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		refusing.state.on = true;
		await unifi.devices.list();
		expect((await unifi.capabilities()).operations["devices.list"].planned).toMatchObject({ first: LEGACY_DEVICES, reason: "cached" });
		switchController();
		const refreshed = await unifi.capabilities({ refresh: true });
		expect(refreshed.controller.network.version).toBe("11.0.1");
		expect(refreshed.operations["devices.list"].planned.reason).not.toBe("cached");
		await unifi.devices.list();
		// The cached row is gone, so the call walks (it does not start from the remembered row).
		const entry = (await unifi.capabilities()).operations["devices.list"];
		expect(entry).toMatchObject({ status: "answered", row: LEGACY_DEVICES });
		expect(entry.reason).not.toBe("cached");
		await unifi.slothlet.shutdown();
	});

	test("an official lane that is briefly unreachable during a refresh is not a different controller: the cache stays", async () => {
		// The same controller (same Network version from either source, same surface); only the official API stops answering.
		const info = (body) => ({ method: "GET", path: `${OFFICIAL_ROOT}/info`, ...body });
		const sameVersion = info({ body: { ...fixture("official/info"), applicationVersion: fixture("legacy/sysinfo").version } });
		const unreachable = info({
			status: 503,
			body: { statusCode: 503, statusName: "SERVICE_UNAVAILABLE", code: "api.unavailable", message: "down" }
		});
		const refusing = officialRefusing();
		const { fetch, switchController } = twoControllers(
			[...refusing.routes, sameVersion, ...officialRoutes(), ...legacyRoutes()],
			[...refusing.routes, unreachable, ...officialRoutes(), ...legacyRoutes()]
		);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		const first = await unifi.capabilities();
		expect(first.official).toBe(true);
		refusing.state.on = true;
		await unifi.devices.list();
		switchController();
		const refreshed = await unifi.capabilities({ refresh: true });
		expect(refreshed.official).toBe(false);
		expect(refreshed.controller).toMatchObject({
			surface: first.controller.surface,
			network: { version: first.controller.network.version }
		});
		expect(refreshed.operations["devices.list"].planned).toMatchObject({ first: LEGACY_DEVICES, reason: "cached" });
		await unifi.slothlet.shutdown();
	});

	test("a different surface: the next call walks (legacy-only instance)", async () => {
		const standalone = legacyRoutes({ login: "legacy", sysinfo: "sysinfo-standalone", sites: false });
		const { fetch, switchController } = twoControllers(legacyRoutes(), standalone);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const first = await unifi.capabilities();
		expect(first.controller.surface).toBe("unifi-os");
		await unifi.devices.list();
		expect((await unifi.capabilities()).operations["devices.list"].planned.reason).toBe("cached");
		switchController();
		const refreshed = await unifi.capabilities({ refresh: true });
		expect(refreshed.controller.surface).toBe("standalone");
		expect(refreshed.operations["devices.list"].planned.reason).not.toBe("cached");
		await unifi.slothlet.shutdown();
	});
});
