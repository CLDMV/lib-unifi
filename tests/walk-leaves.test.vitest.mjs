/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/walk-leaves.test.vitest.mjs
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
 * @fileoverview The plain reads and single-lane writes on the shared walk (lib-unifi#33 stage 6): sites, networks, clients, devices and
 * port profiles. A list read tries the official row first and the legacy rows after it (the walk reports the fallback); an operation
 * that takes an id, and a read-modify-write, stays in the lane of the list its id came from and fails closed instead of crossing; the
 * row cache is per instance, a refresh drops it and `restart()` clears it; a dry run names the row it would use and sends nothing.
 *
 * The official surface is "broken" after the probe by a route whose `match` reads a switch, so the probe sees a working official lane
 * and the leaf's own request is the one refused.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import {
	officialRoutes,
	legacyRoutes,
	mockFetch,
	CONTROLLER,
	OFFICIAL_ROOT,
	SITE_ID,
	DEVICE_ID,
	CLIENT_DETAIL_ID
} from "./helpers/routes.mjs";

const BOTH_CREDS = { apiKey: "doc-api-key", legacy: { username: "digby", password: "doc-password" } };
const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const SITE = `${OFFICIAL_ROOT}/sites/${SITE_ID}`;
const PROBLEM = { statusCode: 404, statusName: "NOT_FOUND", code: "api.not-found", message: "gone" };

const OFFICIAL_NETWORK = "11111111-2222-4333-8444-555555555555";
const LEGACY_NETWORK = "11111111222243338444555555555555";

/** A switch the tests flip after the probe; a route that reads it answers 404 only once it is on. */
function breaker() {
	const state = { on: false };
	const refuse = (path, method = "GET") => ({ method, path, status: 404, body: PROBLEM, match: () => state.on });
	return { state, refuse };
}

/** Both surfaces, with the given routes (a refusing route first) in front. */
const bothSurfaces = (...front) => mockFetch([...front, ...officialRoutes(), ...legacyRoutes()]);
const legacyRequests = (fetch, fragment) =>
	fetch.calls.filter((c) => c.pathname.startsWith("/proxy/network/api/") && c.pathname.includes(fragment));

describe("a list read tries the official row first, the legacy rows after it", () => {
	const cases = [
		{
			op: "sites.list",
			path: `${OFFICIAL_ROOT}/sites`,
			call: (u) => u.sites.list(),
			legacyRow: "sites.list@legacy:stat-sites",
			officialRow: "sites.list@official:sites",
			check: (answer) => expect(answer[0]).toMatchObject({ id: "5e5e5e5e5e5e5e5e5e5e5e5e", internalReference: "default" })
		},
		{
			op: "networks.list",
			path: `${SITE}/networks`,
			call: (u) => u.networks.list(),
			legacyRow: "networks.list@legacy:rest-networkconf",
			officialRow: "networks.list@official:networks",
			check: (answer) => expect(answer).toHaveLength(2)
		},
		{
			op: "clients.list",
			path: `${SITE}/clients`,
			call: (u) => u.clients.list(),
			legacyRow: "clients.list@legacy:stat-sta",
			officialRow: "clients.list@official:clients",
			check: (answer) => expect(answer[0]).toMatchObject({ mac: "00:00:5e:00:53:01", active: true })
		},
		{
			op: "devices.list",
			path: `${SITE}/devices`,
			call: (u) => u.devices.list(),
			legacyRow: "devices.list@legacy:stat-device",
			officialRow: "devices.list@official:devices",
			check: (answer) => expect(answer[0]).toMatchObject({ _id: "b1a2b3c4d5e6f7a8b9c0d1e2", type: "uap" })
		}
	];

	test.each(cases)("$op: the official row answers while it can", async ({ op, call, officialRow }) => {
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: bothSurfaces(), credentials: BOTH_CREDS });
		await unifi.capabilities();
		await call(unifi);
		const entry = (await unifi.capabilities()).operations[op];
		expect(entry).toMatchObject({ status: "answered", row: officialRow, after: [] });
		expect(entry.attempts[0]).toMatchObject({ row: officialRow, lane: "official", outcome: "answered", status: 200 });
		await unifi.slothlet.shutdown();
	});

	test.each(cases)(
		"$op: when the official row refuses, the legacy row answers and the report says fallback",
		async ({ op, path, call, check, legacyRow, officialRow }) => {
			const { state, refuse } = breaker();
			const fetch = bothSurfaces(refuse(path));
			const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
			await unifi.capabilities();
			state.on = true;
			check(await call(unifi));
			const entry = (await unifi.capabilities()).operations[op];
			expect(entry).toMatchObject({ status: "answered", row: legacyRow, reason: "fallback", after: [officialRow] });
			expect(entry.attempts.map((a) => [a.row, a.outcome, a.status])).toEqual([
				[officialRow, "refused", 404],
				[legacyRow, "answered", 200]
			]);
			await unifi.slothlet.shutdown();
		}
	);

	test("the row that answered is cached: the next call starts there, and the plan says so", async () => {
		const { state, refuse } = breaker();
		const fetch = bothSurfaces(refuse(`${SITE}/devices`));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		state.on = true;
		await unifi.devices.list();
		const before = fetch.calls.filter((c) => c.pathname === `${SITE}/devices`).length;
		await unifi.devices.list();
		expect(fetch.calls.filter((c) => c.pathname === `${SITE}/devices`)).toHaveLength(before);
		const entry = (await unifi.capabilities()).operations["devices.list"];
		expect(entry.planned).toMatchObject({ first: "devices.list@legacy:stat-device", reason: "cached" });
		expect(entry).toMatchObject({ row: "devices.list@legacy:stat-device", reason: "cached", after: [] });
		await unifi.slothlet.shutdown();
	});

	test("a legacy-only instance never sends an official request", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		expect(await unifi.networks.list()).toHaveLength(2);
		expect(fetch.calls.some((c) => c.pathname.startsWith(OFFICIAL_ROOT))).toBe(false);
		await unifi.slothlet.shutdown();
	});

	test("an instance with no usable lane says what it always said", async () => {
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch([]), credentials: {} });
		await expect(unifi.networks.list()).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "networks" });
		await expect(unifi.devices.statistics.list()).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE",
			capability: "devices.statistics"
		});
		await unifi.slothlet.shutdown();
	});
});

describe("an operation that takes an id stays in the lane of its list and fails closed", () => {
	const cases = [
		{
			op: "networks.get",
			refused: () => new RegExp(`${SITE}/networks/${OFFICIAL_NETWORK}$`),
			call: (u) => u.networks.get(OFFICIAL_NETWORK),
			legacyFragment: "/rest/networkconf/",
			legacyRow: "networks.get@legacy:rest-networkconf-id"
		},
		{
			op: "clients.get",
			refused: () => `${SITE}/clients/${CLIENT_DETAIL_ID}`,
			call: (u) => u.clients.get(CLIENT_DETAIL_ID),
			legacyFragment: "/stat/user/",
			legacyRow: "clients.get@legacy:stat-user-mac"
		},
		{
			op: "devices.get",
			refused: () => `${SITE}/devices/${DEVICE_ID}`,
			call: (u) => u.devices.get(DEVICE_ID),
			legacyFragment: "/stat/device/",
			legacyRow: "devices.get@legacy:stat-device-mac"
		}
	];

	test.each(cases)(
		"$op: an official id the official row refuses is never sent to the legacy lane",
		async ({ op, refused, call, legacyFragment, legacyRow }) => {
			const { state, refuse } = breaker();
			const fetch = bothSurfaces(refuse(refused()));
			const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
			await unifi.capabilities();
			state.on = true;
			await expect(call(unifi)).rejects.toMatchObject({ name: "ApiError", status: 404 });
			expect(legacyRequests(fetch, legacyFragment)).toHaveLength(0);
			const entry = (await unifi.capabilities()).operations[op];
			expect(entry.attempts).toHaveLength(1);
			expect(entry.skipped).toContainEqual({ row: legacyRow, why: "lane-confined" });
			await unifi.slothlet.shutdown();
		}
	);

	test("networks.update: a refused official write is not repeated on the legacy lane", async () => {
		const { state, refuse } = breaker();
		const fetch = bothSurfaces(refuse(new RegExp(`${SITE}/networks/[^/]+$`), "PUT"));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		state.on = true;
		await expect(unifi.networks.update("66666666-7777-4888-8999-000000000000", { dns: ["192.0.2.53"] })).rejects.toMatchObject({
			status: 404,
			writeState: "not-applied"
		});
		expect(fetch.calls.filter((c) => c.method === "PUT" && c.pathname.startsWith("/proxy/network/api/"))).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a legacy id on a legacy-lane instance walks only legacy rows and answers", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		expect((await unifi.networks.get(LEGACY_NETWORK))._id).toBe(LEGACY_NETWORK);
		const entry = (await unifi.capabilities()).operations["networks.get"];
		expect(entry).toMatchObject({ status: "answered", row: "networks.get@legacy:rest-networkconf-id" });
		await unifi.slothlet.shutdown();
	});
});

describe("single-lane reads and writes", () => {
	test("legacy-only reads (port profiles, device statistics) are answered by their one legacy row", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		expect((await unifi.switching.ports.list()).length).toBeGreaterThan(0);
		expect((await unifi.devices.statistics.list()).length).toBeGreaterThan(0);
		const { operations } = await unifi.capabilities();
		expect(operations["switching.ports.list"]).toMatchObject({ status: "answered", row: "switching.ports.list@legacy:rest-portconf" });
		expect(operations["devices.statistics.list"]).toMatchObject({ status: "answered", row: "devices.statistics.list@legacy:stat-device" });
		await unifi.slothlet.shutdown();
	});

	test("a legacy-only read on an instance with no legacy login says the legacy path is unavailable", async () => {
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(officialRoutes()), credentials: { apiKey: "doc-api-key" } });
		await expect(unifi.switching.ports.list()).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "switching.ports" });
		await unifi.slothlet.shutdown();
	});

	test("networks.update names the row in the answer, official and legacy", async () => {
		const official = await createUnifi({ baseUrl: CONTROLLER, fetch: bothSurfaces(), credentials: BOTH_CREDS });
		const done = await official.networks.update("66666666-7777-4888-8999-000000000000", { dns: ["192.0.2.53"] });
		expect(done).toMatchObject({ ok: true, capability: "official", row: { id: "networks.update@official:networks-id" } });
		expect(done.attempts.map((a) => a.outcome)).toEqual(["answered"]);
		await official.slothlet.shutdown();

		const legacy = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(legacyRoutes()), credentials: LEGACY_CREDS });
		const legacyDone = await legacy.networks.update(LEGACY_NETWORK, { dns: ["192.0.2.53"] });
		expect(legacyDone).toMatchObject({ ok: true, capability: "legacy", row: { id: "networks.update@legacy:rest-networkconf-id" } });
		await legacy.slothlet.shutdown();
	});

	test("a dry run names the row and the walk order and sends no write", async () => {
		const fetch = bothSurfaces();
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		const plan = await unifi.networks.update("66666666-7777-4888-8999-000000000000", { dns: ["192.0.2.53"] }, { dryRun: true });
		expect(plan).toMatchObject({
			dryRun: true,
			capability: "official",
			request: { method: "PUT" },
			row: { id: "networks.update@official:networks-id" },
			candidates: ["networks.update@official:networks-id"]
		});
		expect(fetch.calls.filter((c) => c.method !== "GET" && !c.pathname.startsWith("/api/"))).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});

describe("the row cache belongs to the instance", () => {
	/** Both surfaces with the official devices route switched off after the probe, so the answering row is the legacy one. */
	async function brokenInstance() {
		const { state, refuse } = breaker();
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: bothSurfaces(refuse(`${SITE}/devices`)), credentials: BOTH_CREDS });
		await unifi.capabilities();
		state.on = true;
		return { unifi, state };
	}

	test("two instances in one process do not share it", async () => {
		const a = await brokenInstance();
		const b = await brokenInstance();
		await a.unifi.devices.list();
		const ofA = (await a.unifi.capabilities()).operations["devices.list"];
		const ofB = (await b.unifi.capabilities()).operations["devices.list"];
		expect(ofA).toMatchObject({ status: "answered", row: "devices.list@legacy:stat-device" });
		expect(ofA.planned.reason).toBe("cached");
		expect(ofB.status).toBe("untried");
		expect(ofB.planned).toMatchObject({ first: "devices.list@official:devices" });
		expect(ofB.planned.reason).not.toBe("cached");
		await a.unifi.slothlet.shutdown();
		await b.unifi.slothlet.shutdown();
	});

	test("a refresh starts a new epoch: the cached row is no longer trusted", async () => {
		const { unifi } = await brokenInstance();
		await unifi.devices.list();
		expect((await unifi.capabilities()).operations["devices.list"].planned.reason).toBe("cached");
		const refreshed = await unifi.capabilities({ refresh: true });
		expect(refreshed.operations["devices.list"].planned.reason).not.toBe("cached");
		await unifi.slothlet.shutdown();
	});

	test("restart() clears it", async () => {
		const { unifi } = await brokenInstance();
		await unifi.devices.list();
		expect((await unifi.capabilities()).operations["devices.list"]).toMatchObject({ status: "answered" });
		await unifi.slothlet.restart();
		const after = (await unifi.capabilities()).operations["devices.list"];
		expect(after.status).toBe("untried");
		expect(after.planned.reason).not.toBe("cached");
		await unifi.slothlet.shutdown();
	});

	test("a re-login after a 401 drops what was cached under the old session and caches the answer under the new one", async () => {
		const arm = { on: false, used: false };
		const fetch = mockFetch([
			{
				path: "/proxy/network/api/s/default/stat/device",
				status: 401,
				body: { meta: { rc: "error", msg: "api.err.LoginRequired" } },
				match: () => arm.on && !arm.used && (arm.used = true)
			},
			...legacyRoutes()
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		// Two operations answer under the first session, so both are cached against it.
		await unifi.clients.list();
		await unifi.devices.list();
		const before = (await unifi.capabilities()).operations;
		expect(before["clients.list"].planned.reason).toBe("cached");
		expect(before["devices.list"].planned.reason).toBe("cached");
		const logins = () => fetch.calls.filter((c) => c.method === "POST" && c.pathname === "/api/auth/login").length;
		const loginsBefore = logins();
		// The 401 makes the closure log in again; the walk of devices.list answers under the new session.
		arm.on = true;
		await unifi.devices.list();
		expect(logins()).toBe(loginsBefore + 1);
		const after = (await unifi.capabilities()).operations;
		// What the first session cached is gone: the clients operation, untouched since, is no longer trusted ...
		expect(after["clients.list"].planned.reason).not.toBe("cached");
		// ... and the answer that arrived after the login is cached under the session that gave it.
		expect(after["devices.list"].planned.reason).toBe("cached");
		await unifi.slothlet.shutdown();
	});
});
