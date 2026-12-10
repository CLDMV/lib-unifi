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
	const { fetch, use } = controllers(first, second);
	return { fetch, switchController: () => use(1) };
}

/** A fetch that answers from the route set `use(i)` picked last (the first one to start with). `calls` is every set's calls. */
function controllers(...sets) {
	const mocks = sets.map((routes) => mockFetch(routes));
	const state = { index: 0 };
	const fetch = (url, init) => mocks[state.index](url, init);
	Object.defineProperty(fetch, "calls", { get: () => mocks.flatMap((m) => m.calls) });
	return { fetch, use: (index) => (state.index = index) };
}

/** Both sysinfo paths answering with the console fixture, with `patch` applied to its row (a different OS version, say). */
function consoleSysinfo(patch = {}) {
	const body = fixture("legacy/sysinfo-console");
	body.data = [{ ...body.data[0], ...patch }];
	return [`/proxy/network/api/s/default/stat/sysinfo`, `/api/s/default/stat/sysinfo`].map((path) => ({ path, body }));
}

/** Routes that answer 503 for the given legacy paths: a lane that is unreachable for a moment. */
const unreachable = (...paths) => paths.map((path) => ({ path, status: 503, body: "" }));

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

describe("a refresh that cannot read the controller keeps the row cache", () => {
	/** A legacy-only instance on the console sysinfo, warmed (devices.list cached), then the second route set refreshed, then the first again. */
	async function refreshThenRecover(sets, { warmWith = 0 } = {}) {
		const { fetch, use } = controllers(...sets);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		use(warmWith);
		await unifi.capabilities();
		await unifi.devices.list();
		expect((await unifi.capabilities()).operations["devices.list"].planned.reason).toBe("cached");
		return { unifi, use };
	}

	test("the legacy login is unreachable for one refresh", async () => {
		const down = unreachable("/api/auth/login", "/api/login").map((r) => ({ ...r, method: "POST" }));
		const { unifi, use } = await refreshThenRecover([
			[...consoleSysinfo(), ...legacyRoutes({ sysinfo: null })],
			[...down, ...legacyRoutes()],
			[...consoleSysinfo(), ...legacyRoutes({ sysinfo: null })]
		]);
		use(1);
		const failed = await unifi.capabilities({ refresh: true });
		expect(failed.authError).not.toBeNull();
		use(2);
		const recovered = await unifi.capabilities({ refresh: true });
		expect(recovered.authError).toBeNull();
		expect(recovered.operations["devices.list"].planned).toMatchObject({ first: LEGACY_DEVICES, reason: "cached" });
		await unifi.slothlet.shutdown();
	});

	test("sysinfo answers 503 for one refresh (the versions read as unknown)", async () => {
		const down = unreachable("/proxy/network/api/s/default/stat/sysinfo", "/api/s/default/stat/sysinfo");
		const { unifi, use } = await refreshThenRecover([
			[...consoleSysinfo(), ...legacyRoutes({ sysinfo: null })],
			[...down, ...legacyRoutes({ sysinfo: null })]
		]);
		use(1);
		const failed = await unifi.capabilities({ refresh: true });
		expect(failed.controller.network.version).toBeNull();
		expect(failed.operations["devices.list"].planned).toMatchObject({ first: LEGACY_DEVICES, reason: "cached" });
		use(0);
		const recovered = await unifi.capabilities({ refresh: true });
		expect(recovered.operations["devices.list"].planned).toMatchObject({ first: LEGACY_DEVICES, reason: "cached" });
		await unifi.slothlet.shutdown();
	});

	test("a version that was unknown becomes known: not a different controller", async () => {
		const down = unreachable("/proxy/network/api/s/default/stat/sysinfo", "/api/s/default/stat/sysinfo");
		const { unifi, use } = await refreshThenRecover(
			[
				[...down, ...legacyRoutes({ sysinfo: null })],
				[...consoleSysinfo(), ...legacyRoutes({ sysinfo: null })]
			],
			{ warmWith: 0 }
		);
		use(1);
		const known = await unifi.capabilities({ refresh: true });
		expect(known.controller.network.version).not.toBeNull();
		expect(known.operations["devices.list"].planned).toMatchObject({ first: LEGACY_DEVICES, reason: "cached" });
		await unifi.slothlet.shutdown();
	});

	test("the official lane is down and the version falls back to the other source (the two sources differ)", async () => {
		// The default fixtures: the official info says 10.5.67 and sysinfo says 9.3.43.
		const info = { method: "GET", path: `${OFFICIAL_ROOT}/info`, status: 503, body: "" };
		const refusing = officialRefusing();
		const { fetch, use } = controllers(
			[...refusing.routes, ...officialRoutes(), ...legacyRoutes()],
			[...refusing.routes, info, ...officialRoutes(), ...legacyRoutes()]
		);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		const first = await unifi.capabilities();
		expect(first.controller.network.version).toBe("10.5.67");
		refusing.state.on = true;
		await unifi.devices.list();
		use(1);
		const refreshed = await unifi.capabilities({ refresh: true });
		expect(refreshed.official).toBe(false);
		expect(refreshed.controller.network.version).toBe("9.3.43");
		expect(refreshed.operations["devices.list"].planned).toMatchObject({ first: LEGACY_DEVICES, reason: "cached" });
		await unifi.slothlet.shutdown();
	});
});

describe("a refresh that sees a different known OS version drops the row cache", () => {
	test("the console reports another UniFi OS version: the next call walks", async () => {
		const { fetch, switchController } = twoControllers(
			[...consoleSysinfo({ console_display_version: "4.1.13" }), ...legacyRoutes({ sysinfo: null })],
			[...consoleSysinfo({ console_display_version: "4.2.0" }), ...legacyRoutes({ sysinfo: null })]
		);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const first = await unifi.capabilities();
		expect(first.controller.os.version).toBe("4.1.13");
		await unifi.devices.list();
		expect((await unifi.capabilities()).operations["devices.list"].planned.reason).toBe("cached");
		switchController();
		const refreshed = await unifi.capabilities({ refresh: true });
		expect(refreshed.controller.os.version).toBe("4.2.0");
		expect(refreshed.operations["devices.list"].planned.reason).not.toBe("cached");
		await unifi.slothlet.shutdown();
	});
});

describe("an upgrade seen through the other version source drops the row cache", () => {
	const infoSays = (applicationVersion) => ({
		method: "GET",
		path: `${OFFICIAL_ROOT}/info`,
		body: { ...fixture("official/info"), applicationVersion }
	});
	const officialDown = { method: "GET", path: `${OFFICIAL_ROOT}/info`, status: 503, body: "" };

	/** Both lanes, the first probe reading 9.3.43 from the official info and from sysinfo; the second route set is the refresh. */
	async function upgraded(refreshRoutes) {
		const refusing = officialRefusing();
		const first = [
			...refusing.routes,
			infoSays("9.3.43"),
			...consoleSysinfo({ version: "9.3.43" }),
			...officialRoutes(),
			...legacyRoutes({ sysinfo: null })
		];
		const second = [...refusing.routes, ...refreshRoutes, ...officialRoutes(), ...legacyRoutes({ sysinfo: null })];
		const { fetch, switchController } = twoControllers(first, second);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		refusing.state.on = true;
		await unifi.devices.list();
		expect((await unifi.capabilities()).operations["devices.list"].planned).toMatchObject({ first: LEGACY_DEVICES, reason: "cached" });
		switchController();
		return unifi;
	}

	test("the official lane is down and sysinfo now says 10.0.160 (it said 9.3.43)", async () => {
		const unifi = await upgraded([officialDown, ...consoleSysinfo({ version: "10.0.160" })]);
		const refreshed = await unifi.capabilities({ refresh: true });
		expect(refreshed.official).toBe(false);
		expect(refreshed.controller.network.version).toBe("10.0.160");
		expect(refreshed.operations["devices.list"].planned.reason).not.toBe("cached");
		await unifi.slothlet.shutdown();
	});

	test("the official lane is back and still says 9.3.43, but sysinfo now says 10.0.160", async () => {
		const unifi = await upgraded([infoSays("9.3.43"), ...consoleSysinfo({ version: "10.0.160" })]);
		const refreshed = await unifi.capabilities({ refresh: true });
		expect(refreshed.controller.network.version).toBe("9.3.43");
		expect(refreshed.operations["devices.list"].planned.reason).not.toBe("cached");
		await unifi.slothlet.shutdown();
	});
});
