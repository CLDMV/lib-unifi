/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/devices-ip-repair-47-wire.test.vitest.mjs
 *	@Date: 2026-12-11T18:22:13-08:00 (1797042133)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-11T18:22:13-08:00 (1797042133)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview What goes on the wire when `devices.ip.set` and `devices.ip.apply` repair a non-canonical IPv4 address (CLDMV/lib-unifi#47):
 * exactly one write, carrying the canonical address, and the dry run and the result report it. Hand-written rows, documentation addresses.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const T = (n) => `198.51.100.${n}`;
const ok = { meta: { rc: "ok" }, data: [] };
const bodyOf = (call) => JSON.parse(call.body);
const putCalls = (fetch) => fetch.calls.filter((call) => call.method === "PUT");
const writeCalls = (fetch) => fetch.calls.filter((call) => call.method !== "GET" && !/\/auth\/login$|\/api\/login$/.test(call.pathname));

const STATIC = { type: "static", ip: "192.0.2.10", netmask: "255.255.255.0", gateway: "192.0.2.1", dns1: "192.0.2.2" };
const device = (n, name) => ({
	_id: `b1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	mac: mac(n),
	ip: `192.0.2.${n % 250}`,
	name,
	type: "uap",
	model: "U7PG2",
	adopted: true,
	config_network: { ...STATIC }
});
const record = (n) => ({ _id: `u1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`, mac: mac(n), name: `doc-client-${n}` });

async function open({ devices, records = [], put }) {
	const fetch = mockFetch([
		{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: devices } },
		{ path: /\/rest\/user$/, body: { meta: { rc: "ok" }, data: records } },
		{ path: /\/stat\/sta$/, body: { meta: { rc: "ok" }, data: [] } },
		put,
		...legacyRoutes({ devices: false, userRecords: false, sta: false })
	]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	return { unifi, fetch };
}

describe("devices.ip.set: one write, canonical", () => {
	test.each([
		["leading zeros", "192.0.2.050"],
		["leading whitespace", " 192.0.2.50"],
		["trailing whitespace", "192.0.2.50 "]
	])("%s: exactly one PUT, with the canonical address", async (_label, ip) => {
		const { unifi, fetch } = await open({
			devices: [device(49, "doc-ap")],
			put: { method: "PUT", path: /\/rest\/device\/[^/]+$/, body: ok }
		});
		await unifi.devices.ip.set(mac(49), ip);
		expect(putCalls(fetch)).toHaveLength(1);
		expect(writeCalls(fetch)).toHaveLength(1);
		expect(bodyOf(putCalls(fetch)[0]).config_network.ip).toBe("192.0.2.50");
		await unifi.slothlet.shutdown();
	});
});

describe("devices.ip.apply: one write per entry, canonical, reported", () => {
	const entry = (target) => ({
		id: "a",
		mac: mac(1),
		name: "n",
		kind: "ap",
		ip: "192.0.2.1",
		current: null,
		target,
		action: "set",
		reason: "changed",
		rule: "room",
		after: []
	});
	const planOf = (target) => ({
		version: 1,
		fixedKnown: true,
		entries: [entry(target)],
		conflicts: [],
		summary: { set: 1, unchanged: 0, skip: 0, total: 1 }
	});
	const world = () => ({
		devices: [device(1, "R05 a")],
		records: [record(1)],
		put: { method: "PUT", path: /\/rest\/user\/[^/]+$/, body: ok }
	});

	test.each([
		["a leading zero", "198.51.100.045"],
		["a leading space", " 198.51.100.45"],
		["a trailing space", "198.51.100.45 "]
	])("a target with %s: the dry run reports the canonical ip and sends nothing", async (_label, target) => {
		const { unifi, fetch } = await open(world());
		const dry = await unifi.devices.ip.apply(planOf(target), { dryRun: true });
		expect(dry.requests).toHaveLength(1);
		expect(dry.requests[0].ip).toBe(T(45));
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test.each([
		["a leading zero", "198.51.100.045"],
		["a leading space", " 198.51.100.45"],
		["a trailing space", "198.51.100.45 "]
	])("a target with %s: the result reports the canonical target and exactly one PUT is sent", async (_label, target) => {
		const { unifi, fetch } = await open(world());
		const result = await unifi.devices.ip.apply(planOf(target));
		expect(result).toMatchObject({ ok: true, applied: 1 });
		expect(result.results[0].target).toBe(T(45));
		expect(putCalls(fetch)).toHaveLength(1);
		expect(writeCalls(fetch)).toHaveLength(1);
		expect(bodyOf(putCalls(fetch)[0]).fixed_ip).toBe(T(45));
		await unifi.slothlet.shutdown();
	});
});
