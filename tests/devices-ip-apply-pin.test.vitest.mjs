/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/devices-ip-apply-pin.test.vitest.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T08:08:53-08:00 (1796918933)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview `devices.ip.apply` with `write: "device-config"` is plan-based like the client-reservation write, so its device-config write is
 * pinned to its one row (`devices.config.update@legacy:rest-device-id`) and never walks (lib-unifi#33 stage 15, design Q2). The request on
 * the wire is the one `devices.ip.set` sends, and `devices.ip.set` (not plan-based) stays unpinned. Hand-written rows, documentation MACs
 * (RFC 7042) and documentation addresses (RFC 5737) only.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const ROW = "devices.config.update@legacy:rest-device-id";
const MAC = "00:00:5e:00:53:01";
const DEVICE_ID = "b1a2b3c4d5e6f7a8b9c0d101";
const T = (n) => `198.51.100.${n}`;
const RULES = {
	sections: [
		{ id: "room", pattern: "\\bR(?<n>\\d{2})\\b", flags: "i", second: "n", ip: { third: 100, fourth: "second", fourthOffset: 40 } }
	],
	ip: { prefix: "198.51" }
};
const NETWORK = { type: "static", netmask: "255.255.255.0", gateway: T(1), dns1: T(2), dnssuffix: "example.test", bonding_enabled: false };
const deviceRow = {
	_id: DEVICE_ID,
	mac: MAC,
	ip: T(201),
	name: "R01 switch",
	type: "usw",
	model: "US8",
	adopted: true,
	config_network: { ...NETWORK, ip: T(201) }
};

const ok = { meta: { rc: "ok" }, data: [] };
const putCalls = (fetch) => fetch.calls.filter((call) => call.method === "PUT");

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

async function open(put = { status: 200, body: ok }) {
	const fetch = mockFetch([
		{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: [deviceRow] } },
		{ path: /\/rest\/user$/, body: { meta: { rc: "ok" }, data: [{ _id: "u1a2b3c4d5e6f7a8b9c0d101", mac: MAC, name: "doc-client" }] } },
		{ path: /\/stat\/sta$/, body: { meta: { rc: "ok" }, data: [] } },
		{ method: "PUT", path: /\/rest\/device\/[^/]+$/, ...put },
		...legacyRoutes({ devices: false, userRecords: false, sta: false })
	]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	return { unifi, fetch };
}

describe('devices.ip.apply { write: "device-config" } is pinned to its one row', () => {
	test("the write is reported on the pinned row, not a range match", async () => {
		const { unifi } = await open();
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES), { write: "device-config" });
		expect(result).toMatchObject({ ok: true, applied: 1 });
		const operation = (await unifi.capabilities()).operations["devices.config.update"];
		expect(operation).toMatchObject({ status: "answered", row: ROW, reason: "pinned" });
		await unifi.slothlet.shutdown();
	});

	test("an apply after a set still reports the pinned row, not the cached one", async () => {
		const { unifi } = await open();
		await unifi.devices.ip.set(MAC, T(60), { netmask: NETWORK.netmask, gateway: T(1), dns1: T(2) });
		await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES), { write: "device-config" });
		const operation = (await unifi.capabilities()).operations["devices.config.update"];
		expect(operation).toMatchObject({ status: "answered", row: ROW, reason: "pinned" });
		await unifi.slothlet.shutdown();
	});

	test("a dry run sends no PUT and names the pinned row in the request", async () => {
		const { unifi, fetch } = await open();
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES), { write: "device-config", dryRun: true });
		expect(result.requests[0]).toMatchObject({ dryRun: true, row: { id: ROW, reason: "pinned" } });
		expect(putCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a 404 fails the entry after one PUT", async () => {
		const { unifi, fetch } = await open({ status: 404, body: { meta: { rc: "error", msg: "api.err.Doc" }, data: [] } });
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES), { write: "device-config" });
		expect(result.results[0]).toMatchObject({ status: "failed", error: { status: 404 } });
		expect(putCalls(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("the request on the wire is the one devices.ip.set sends: PUT rest/device/{id} with the config_network body", async () => {
		const { unifi, fetch } = await open();
		await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES), { write: "device-config" });
		const puts = putCalls(fetch);
		expect(puts).toHaveLength(1);
		expect(puts[0].pathname).toMatch(new RegExp(`/api/s/[^/]+/rest/device/${DEVICE_ID}$`));
		expect(JSON.parse(puts[0].body)).toEqual({ config_network: { ...NETWORK, ip: T(41) } });
		await unifi.slothlet.shutdown();
	});

	test("devices.ip.set, which is not plan-based, stays unpinned", async () => {
		const { unifi } = await open();
		await unifi.devices.ip.set(MAC, T(60), { netmask: NETWORK.netmask, gateway: T(1), dns1: T(2) });
		const operation = (await unifi.capabilities()).operations["devices.config.update"];
		expect(operation).toMatchObject({ status: "answered", row: ROW });
		expect(operation.reason).not.toBe("pinned");
		await unifi.slothlet.shutdown();
	});
});
