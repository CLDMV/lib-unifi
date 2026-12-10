/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/walk-review-r3.test.vitest.mjs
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
 * @fileoverview Round 3 on lib-unifi#33: an id belongs to the lane that returned it. A transient official refusal that moves the next list
 * read to the legacy lane must not move the ids of the earlier official list with it, and an id whose shape does not fit the chosen lane
 * (a UUID on a legacy id route, an ObjectId on an official one) is refused before any request. The remembered lane is per instance and
 * survives a re-login; when it is no longer usable the call fails closed.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { officialRoutes, legacyRoutes, mockFetch, CONTROLLER, LEGACY_ROOT, OFFICIAL_ROOT, SITE_ID } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const BOTH_CREDS = { apiKey: "doc-api-key", legacy: { username: "digby", password: "doc-password" } };
const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const OFFICIAL_CREDS = { apiKey: "doc-api-key" };
const SITE = `${OFFICIAL_ROOT}/sites/${SITE_ID}`;
const PROBLEM = { statusCode: 404, statusName: "NOT_FOUND", code: "api.not-found", message: "gone" };

const NETWORK_UUID = "66666666-7777-4888-8999-000000000000";
const CLIENT_UUID = "c1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c";
const DEVICE_UUID = "b1a2b3c4-d5e6-4f7a-8b9c-1a2b3c4d5e6f";

/** One refusal of an official collection: the first request to `path` after `arm()` answers 404, every later one is served normally. */
function once(path) {
	const state = { armed: false, used: false };
	return {
		arm: () => (state.armed = true),
		route: { method: "GET", path, status: 404, body: PROBLEM, match: () => state.armed && !state.used && (state.used = true) }
	};
}

const puts = (fetch) => fetch.calls.filter((c) => c.method === "PUT");
const legacyIdCalls = (fetch, fragment) => fetch.calls.filter((c) => c.pathname.startsWith(LEGACY_ROOT) && c.pathname.includes(fragment));

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

describe("M3: one transient official 404 does not move official ids onto the legacy lane", () => {
	/** The reviewer's sequence up to the id call: list official, one official 404, list again (now answered by legacy). */
	async function sequence({ listPath, list, extra = [] }) {
		const refusal = once(listPath);
		const fetch = mockFetch([refusal.route, ...extra, ...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		await list(unifi);
		refusal.arm();
		await list(unifi);
		const ops = (await unifi.capabilities()).operations;
		return { unifi, fetch, ops };
	}

	test("networks: update and get with an official uuid stay official", async () => {
		const { unifi, fetch, ops } = await sequence({ listPath: `${SITE}/networks`, list: (u) => u.networks.list() });
		expect(ops["networks.list"]).toMatchObject({ status: "answered", row: "networks.list@legacy:rest-networkconf" });
		await unifi.networks.update(NETWORK_UUID, { dns: ["192.0.2.53"] });
		expect(puts(fetch).map((c) => c.pathname)).toEqual([`${SITE}/networks/${NETWORK_UUID}`]);
		await unifi.networks.get(NETWORK_UUID);
		expect(legacyIdCalls(fetch, "/rest/networkconf/")).toEqual([]);
		expect(fetch.calls.some((c) => c.method === "GET" && c.pathname === `${SITE}/networks/${NETWORK_UUID}`)).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("clients: get with an official uuid stays official", async () => {
		const { unifi, fetch, ops } = await sequence({
			listPath: `${SITE}/clients`,
			list: (u) => u.clients.list(),
			extra: [{ path: `${SITE}/clients/${CLIENT_UUID}`, body: fixture("official/clients-detail") }]
		});
		expect(ops["clients.list"]).toMatchObject({ status: "answered", row: "clients.list@legacy:stat-sta" });
		await unifi.clients.get(CLIENT_UUID);
		expect(legacyIdCalls(fetch, "/stat/user/")).toEqual([]);
		expect(fetch.calls.some((c) => c.pathname === `${SITE}/clients/${CLIENT_UUID}`)).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("devices: get with an official uuid stays official", async () => {
		const { unifi, fetch, ops } = await sequence({ listPath: `${SITE}/devices`, list: (u) => u.devices.list() });
		expect(ops["devices.list"]).toMatchObject({ status: "answered", row: "devices.list@legacy:stat-device" });
		await unifi.devices.get(DEVICE_UUID);
		expect(legacyIdCalls(fetch, "/stat/device/")).toEqual([]);
		expect(fetch.calls.some((c) => c.pathname === `${SITE}/devices/${DEVICE_UUID}`)).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("the other way round: a legacy id from a legacy list stays legacy after the list moved back", async () => {
		const fetch = mockFetch([...officialRoutes({ networks: false }), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		const listed = await unifi.networks.list();
		await unifi.networks.update(listed[1].id, { dns: ["192.0.2.53"] });
		expect(puts(fetch).map((c) => c.pathname)).toEqual([`${LEGACY_ROOT}/s/default/rest/networkconf/${listed[1].id}`]);
		await unifi.slothlet.shutdown();
	});

	test("a re-login does not lose it either", async () => {
		const refusal = once(`${SITE}/networks`);
		const unauthorized = { armed: false, used: false };
		const fetch = mockFetch([
			refusal.route,
			{
				path: `${LEGACY_ROOT}/s/default/rest/portconf`,
				status: 401,
				body: { meta: { rc: "error", msg: "api.err.LoginRequired" } },
				match: () => unauthorized.armed && !unauthorized.used && (unauthorized.used = true)
			},
			...officialRoutes(),
			...legacyRoutes()
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		await unifi.networks.list();
		refusal.arm();
		await unifi.networks.list();
		unauthorized.armed = true;
		await unifi.switching.ports.list();
		await unifi.networks.update(NETWORK_UUID, { dns: ["192.0.2.53"] });
		expect(puts(fetch).map((c) => c.pathname)).toEqual([`${SITE}/networks/${NETWORK_UUID}`]);
		await unifi.slothlet.shutdown();
	});
});

describe("an id nothing remembers is checked against the lane's id shape", () => {
	test("a uuid is never sent to a legacy id route: a plain validation error, not a surface error", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		const mark = fetch.calls.length;
		const refused = { name: "ValidationError", code: "VALIDATION_ID_LANE", message: expect.stringContaining("official format") };
		await expect(unifi.networks.update(NETWORK_UUID, { dns: ["192.0.2.53"] })).rejects.toMatchObject(refused);
		await expect(unifi.networks.update(NETWORK_UUID, { dns: ["192.0.2.53"] }, { dryRun: true })).rejects.toMatchObject(refused);
		await expect(unifi.networks.get(NETWORK_UUID)).rejects.toMatchObject(refused);
		await expect(unifi.clients.get(CLIENT_UUID)).rejects.toMatchObject(refused);
		await expect(unifi.devices.get(DEVICE_UUID)).rejects.toMatchObject(refused);
		const error = await unifi.networks.get(NETWORK_UUID).catch((thrown) => thrown);
		expect(error.message).toBe("this id is in the official format and can't be sent to the legacy route");
		expect(fetch.calls.slice(mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a 24-hex ObjectId is never sent to an official id route: a plain validation error", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: OFFICIAL_CREDS });
		await unifi.capabilities();
		const mark = fetch.calls.length;
		const objectId = "5e5e5e5e5e5e5e5e5e5e5e5e";
		const refused = { name: "ValidationError", code: "VALIDATION_ID_LANE", message: expect.stringContaining("legacy format") };
		await expect(unifi.networks.get(objectId)).rejects.toMatchObject(refused);
		await expect(unifi.networks.update(objectId, { dns: ["192.0.2.53"] })).rejects.toMatchObject(refused);
		await expect(unifi.clients.get(objectId)).rejects.toMatchObject(refused);
		await expect(unifi.devices.get(objectId)).rejects.toMatchObject(refused);
		const error = await unifi.devices.get(objectId).catch((thrown) => thrown);
		expect(error.message).toBe("this id is in the legacy format and can't be sent to the official route");
		expect(fetch.calls.slice(mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a MAC is not guarded: the legacy detail reads still take it", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await expect(unifi.clients.get("00:00:5e:00:53:01")).resolves.toBeTruthy();
		expect(legacyIdCalls(fetch, "/stat/user/00:00:5e:00:53:01")).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});
});

describe("a remembered lane that is no longer usable fails closed", () => {
	test("after a refresh finds the official collection unusable, an official id sends nothing until the next list", async () => {
		const state = { on: false };
		const fetch = mockFetch([
			{ method: "GET", path: `${SITE}/networks`, status: 500, body: PROBLEM, match: () => state.on },
			...officialRoutes(),
			...legacyRoutes()
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		await unifi.networks.list();
		state.on = true;
		expect((await unifi.capabilities({ refresh: true })).networks).toBe("legacy");
		const mark = fetch.calls.length;
		await expect(unifi.networks.get(NETWORK_UUID)).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "networks" });
		await expect(unifi.networks.update(NETWORK_UUID, { dns: ["192.0.2.53"] })).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		expect(fetch.calls.slice(mark)).toEqual([]);
		// The next list call records the lane the ids come from now.
		const listed = await unifi.networks.list();
		await expect(unifi.networks.get(listed[0].id)).resolves.toBeTruthy();
		await unifi.slothlet.shutdown();
	});
});

describe("N8: the id memory records only each lane's own key, and a remembered lane is shape-checked too", () => {
	const OBJECT_ID = "5e5e5e5e5e5e5e5e5e5e5e5e";

	/** A legacy network list whose first row also carries an `id` holding an official-format UUID (no known controller sends this). */
	const legacyListWith = (patch) => {
		const networkconf = fixture("legacy/networkconf");
		const data = networkconf.data.map((row, index) => (index === 0 ? { ...row, ...patch } : row));
		return { path: `${LEGACY_ROOT}/s/default/rest/networkconf`, body: { ...networkconf, data } };
	};

	test("a legacy row's `id` is not remembered as a legacy id: the uuid is refused, not sent to rest/networkconf", async () => {
		const refusal = once(`${SITE}/networks`);
		const fetch = mockFetch([refusal.route, legacyListWith({ id: NETWORK_UUID }), ...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		refusal.arm();
		await unifi.networks.list();
		expect((await unifi.capabilities()).operations["networks.list"]).toMatchObject({ row: "networks.list@legacy:rest-networkconf" });
		await expect(unifi.networks.update(NETWORK_UUID, { dns: ["192.0.2.53"] })).rejects.toMatchObject({ code: "VALIDATION_ID_LANE" });
		expect(puts(fetch)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("an official row's `_id` is not remembered as an official id: after the list moved to legacy it goes to legacy", async () => {
		const page = fixture("official/networks-page");
		const data = page.data.map((row, index) => (index === 0 ? { ...row, _id: OBJECT_ID } : row));
		const refusal = once(`${SITE}/networks`);
		const fetch = mockFetch([
			refusal.route,
			{ method: "GET", path: `${SITE}/networks`, body: { ...page, data } },
			...officialRoutes(),
			...legacyRoutes()
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		await unifi.networks.list();
		refusal.arm();
		await unifi.networks.list();
		await unifi.networks.get(OBJECT_ID);
		expect(legacyIdCalls(fetch, `/rest/networkconf/${OBJECT_ID}`)).toHaveLength(1);
		expect(fetch.calls.filter((c) => c.pathname === `${SITE}/networks/${OBJECT_ID}`)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a remembered lane whose id has the other lane's shape is refused too", async () => {
		// A legacy row whose own `_id` is an official-format uuid: remembered as legacy, then refused by the shape guard.
		const fetch = mockFetch([legacyListWith({ _id: NETWORK_UUID }), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.networks.list();
		const mark = fetch.calls.length;
		await expect(unifi.networks.get(NETWORK_UUID)).rejects.toMatchObject({ code: "VALIDATION_ID_LANE" });
		expect(fetch.calls.slice(mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});

describe("the id memory is bounded", () => {
	test("past the bound the oldest ids go", () => {
		for (let i = 0; i < 5100; i += 1) idLanes.set("default", "networks", `id-${i}`, "official");
		expect(idLanes.get("default", "networks", "id-0")).toBe(null);
		expect(idLanes.get("default", "networks", "id-5099")).toBe("official");
	});
});
