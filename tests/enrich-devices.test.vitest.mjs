/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/enrich-devices.test.vitest.mjs
 *	@Date: 2026-12-10T06:27:35-08:00 (1796912855)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T06:27:35-08:00 (1796912855)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview `devices.list` enrichment (CLDMV/lib-unifi#31): `online` from `state`, with the 600-second `last_seen` fallback under an
 * injectable clock (the leaf reads `Date.now`, which the tests pin).
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { legacyRoutes, officialRoutes } from "./helpers/routes.mjs";
import { LEGACY, OFFICIAL, open, since } from "./helpers/enrich.mjs";
import { LEGACY_ROOT } from "./helpers/routes.mjs";

const NOW = new Date("2026-12-10T12:00:00Z");
const nowSeconds = Math.floor(NOW.getTime() / 1000);

const opened = [];
const start = async (...args) => {
	const result = await open(...args);
	opened.push(result.unifi);
	return result;
};
afterEach(async () => {
	vi.useRealTimers();
	for (const unifi of opened.splice(0)) await unifi.slothlet.shutdown();
});

const deviceRoutes = (rows) => {
	const body = { meta: { rc: "ok" }, data: rows };
	return [
		{ path: `${LEGACY_ROOT}/s/default/stat/device`, body },
		{ path: "/api/s/default/stat/device", body }
	];
};
const row = (n, extra) => ({
	_id: `a1b2c3d4e5f6a7b8c9d0e1${String(n).padStart(2, "0")}`,
	mac: `00:00:5e:00:55:${String(n).padStart(2, "0")}`,
	name: `dev-${n}`,
	...extra
});

describe("online", () => {
	test("official: ONLINE rows are online", async () => {
		const { unifi } = await start(officialRoutes(), OFFICIAL);
		const devices = await unifi.devices.list();
		expect(devices).toHaveLength(3);
		expect(devices.every((device) => device.online === true)).toBe(true);
	});

	test("official: any other state is offline, in any case", async () => {
		const page = {
			offset: 0,
			limit: 200,
			count: 2,
			totalCount: 2,
			data: [
				{ id: "a0000000-0000-4000-8000-000000000001", state: "offline" },
				{ id: "a0000000-0000-4000-8000-000000000002", state: "ONLINE" }
			]
		};
		const { unifi } = await start([{ method: "GET", path: /\/sites\/[^/]+\/devices$/, body: page }, ...officialRoutes()], OFFICIAL);
		expect((await unifi.devices.list()).map((device) => device.online)).toEqual([false, true]);
	});

	test("legacy: state 1 is online, any other number is offline", async () => {
		const { unifi } = await start(
			[...deviceRoutes([row(1, { state: 1 }), row(2, { state: 2 }), row(3, { state: 0 })]), ...legacyRoutes()],
			LEGACY
		);
		expect((await unifi.devices.list()).map((device) => device.online)).toEqual([true, false, false]);
	});

	test("the fixture's legacy rows are online", async () => {
		const { unifi } = await start(legacyRoutes(), LEGACY);
		expect((await unifi.devices.list()).map((device) => device.online)).toEqual([true, true]);
	});

	test("a row with no state falls back to last_seen: under 600 seconds ago is online, 600 or more is offline", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(NOW);
		const rows = [
			row(1, { last_seen: nowSeconds - 599 }),
			row(2, { last_seen: nowSeconds - 600 }),
			row(3, { last_seen: nowSeconds - 86_400 })
		];
		const { unifi } = await start([...deviceRoutes(rows), ...legacyRoutes()], LEGACY);
		expect((await unifi.devices.list()).map((device) => device.online)).toEqual([true, false, false]);
	});

	test("the fallback follows the clock", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(NOW);
		const { unifi } = await start([...deviceRoutes([row(1, { last_seen: nowSeconds - 100 })]), ...legacyRoutes()], LEGACY);
		expect((await unifi.devices.list())[0].online).toBe(true);
		vi.setSystemTime(new Date(NOW.getTime() + 600_000));
		expect((await unifi.devices.list())[0].online).toBe(false);
	});

	test("state wins over last_seen", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(NOW);
		const { unifi } = await start([...deviceRoutes([row(1, { state: 0, last_seen: nowSeconds })]), ...legacyRoutes()], LEGACY);
		expect((await unifi.devices.list())[0].online).toBe(false);
	});

	test("a row with neither state nor a numeric last_seen gets no online key", async () => {
		const { unifi } = await start([...deviceRoutes([row(1, {}), row(2, { last_seen: "yesterday" })]), ...legacyRoutes()], LEGACY);
		for (const device of await unifi.devices.list()) expect(device).not.toHaveProperty("online");
	});

	test("an online key the row already has is kept", async () => {
		const { unifi } = await start([...deviceRoutes([row(1, { state: 1, online: "kept" })]), ...legacyRoutes()], LEGACY);
		expect((await unifi.devices.list())[0].online).toBe("kept");
	});
});

describe("enrich: false", () => {
	test("per call: the rows as the controller sent them, no extra request", async () => {
		const { unifi, fetch } = await start(legacyRoutes(), LEGACY);
		await unifi.capabilities();
		const mark = fetch.calls.length;
		for (const device of await unifi.devices.list({ enrich: false })) expect(device).not.toHaveProperty("online");
		expect(since(fetch, mark).every((call) => call.pathname.endsWith("/stat/device"))).toBe(true);
	});

	test("per instance", async () => {
		const { unifi } = await start(officialRoutes(), OFFICIAL, { enrich: false });
		for (const device of await unifi.devices.list()) expect(device).not.toHaveProperty("online");
		expect((await unifi.devices.list({ enrich: true }))[0].online).toBe(true);
	});

	test("a non-boolean is refused before any request", async () => {
		const { unifi, fetch } = await start(officialRoutes(), OFFICIAL);
		const mark = fetch.calls.length;
		await expect(unifi.devices.list({ enrich: "no" })).rejects.toMatchObject({ code: "VALIDATION_ENRICH_INVALID" });
		expect(since(fetch, mark)).toHaveLength(0);
	});
});
