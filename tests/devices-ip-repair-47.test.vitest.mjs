/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/devices-ip-repair-47.test.vitest.mjs
 *	@Date: 2026-12-11T17:41:24-08:00 (1797039684)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-11T17:41:24-08:00 (1797039684)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview `devices.ip.set`, `devices.ip.plan` and `devices.ip.apply` repair a non-canonical IPv4 address (trim, drop leading
 * zeros) the way `clients.fixed.ip.set`, `networks.update` and `dns.forward.set` do (CLDMV/lib-unifi#47), and still refuse what is
 * invalid once canonical. Hand-written rows and documentation addresses only (RFC 5737, RFC 7042).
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

const RULES = {
	sections: [
		{ id: "room", pattern: "\\bR(?<n>\\d{2})\\b", flags: "i", second: "n", ip: { third: 100, fourth: "second", fourthOffset: 40 } }
	],
	ip: { prefix: "198.51" }
};

const STATIC = {
	type: "static",
	ip: "192.0.2.10",
	netmask: "255.255.255.0",
	gateway: "192.0.2.1",
	dns1: "192.0.2.2"
};
const device = (n, name, extra = {}) => ({
	_id: `b1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	mac: mac(n),
	ip: `192.0.2.${n % 250}`,
	name,
	type: "uap",
	model: "U7PG2",
	adopted: true,
	config_network: { ...STATIC },
	...extra
});
const record = (n, extra = {}) => ({
	_id: `u1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	mac: mac(n),
	name: `doc-client-${n}`,
	...extra
});

async function open({ devices = [], records = [], clients = [], put = [] } = {}) {
	const fetch = mockFetch([
		{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: devices } },
		{ path: /\/rest\/user$/, body: { meta: { rc: "ok" }, data: records } },
		{ path: /\/stat\/sta$/, body: { meta: { rc: "ok" }, data: clients } },
		...put,
		...legacyRoutes({ devices: false, userRecords: false, sta: false })
	]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	return { unifi, fetch };
}

describe("devices.ip.set repairs the address", () => {
	const DEVICE_PUT = { method: "PUT", path: /\/rest\/device\/[^/]+$/, body: ok };

	test.each([
		["leading zeros", "192.0.2.050", "192.0.2.50"],
		["leading whitespace", " 192.0.2.50", "192.0.2.50"],
		["trailing whitespace", "192.0.2.50 ", "192.0.2.50"],
		["both, with zeros", " 192.000.002.050 ", "192.0.2.50"]
	])("%s: the write and the answer carry the canonical address", async (_label, given, canonical) => {
		const { unifi, fetch } = await open({ devices: [device(49, "doc-ap")], put: [DEVICE_PUT] });
		const result = await unifi.devices.ip.set(mac(49), given);
		expect(result).toMatchObject({ ok: true, ip: canonical });
		const [put] = putCalls(fetch);
		expect(bodyOf(put).config_network.ip).toBe(canonical);
		expect(put.body).not.toMatch(/\d\s|\s\d|\.0\d/);
		await unifi.slothlet.shutdown();
	});

	test("a dry run carries the canonical address and sends nothing", async () => {
		const { unifi, fetch } = await open({ devices: [device(49, "doc-ap")], put: [DEVICE_PUT] });
		const dry = await unifi.devices.ip.set(mac(49), " 192.0.2.050", { dryRun: true });
		expect(dry).toMatchObject({ dryRun: true, ip: "192.0.2.50" });
		expect(JSON.stringify(dry.request)).toContain('"ip":"192.0.2.50"');
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test.each([
		["an octet over 255", "192.0.2.256"],
		["an octet over 255, padded", " 192.0.2.300 "],
		["a hostname", "doc-host"],
		["a number", 3232235777],
		["an empty string", ""],
		["only whitespace", "   "],
		["missing", undefined],
		["a loopback address, padded", " 127.0.0.1"],
		["a multicast address, with zeros", "224.000.0.5"],
		["a network address that only canonicalises to it", "192.0.2.000"],
		["a fifth octet", "192.0.2.50.1"],
		["a four-digit octet", "192.0.2.0050"]
	])("still refuses %s", async (_label, ip) => {
		const { unifi, fetch } = await open({ devices: [device(49, "doc-ap")], put: [DEVICE_PUT] });
		await expect(unifi.devices.ip.set(mac(49), ip)).rejects.toMatchObject({ code: "VALIDATION_IP" });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});

describe("devices.ip.plan reads a padded live address as the address it is", () => {
	test("a padded live address equal to the target is `not-reserved`, not `changed`", async () => {
		const { unifi } = await open({ devices: [device(11, "R05 lobby", { ip: ` ${T("045")}` })], records: [record(11)] });
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan.entries[0]).toMatchObject({ target: T(45), action: "set", reason: "not-reserved" });
		await unifi.slothlet.shutdown();
	});

	test("a padded live address held by another device is still a holder of that address", async () => {
		const { unifi } = await open({
			devices: [device(11, "R05 lobby"), device(12, "x no section", { ip: " 198.51.100.045" })],
			records: [record(11), record(12)]
		});
		const plan = await unifi.devices.ip.plan(RULES);
		const lobby = plan.entries.find((entry) => entry.mac === mac(11));
		expect(lobby).toMatchObject({ target: T(45), action: "skip", reason: "ip-in-use", conflictsWith: [mac(12)] });
		await unifi.slothlet.shutdown();
	});
});

describe("devices.ip.apply repairs the plan's addresses", () => {
	const REC_PUT = { method: "PUT", path: /\/rest\/user\/[^/]+$/, body: ok };
	const entry = (n, extra = {}) => ({
		id: "a",
		mac: mac(n),
		name: "n",
		kind: "ap",
		ip: "192.0.2.1",
		current: null,
		target: T(45),
		action: "set",
		reason: "changed",
		rule: "room",
		after: [],
		...extra
	});
	const planOf = (...entries) => ({
		version: 1,
		fixedKnown: true,
		entries,
		conflicts: [],
		summary: { set: 1, unchanged: 0, skip: 0, total: entries.length }
	});
	const world = () => ({ devices: [device(1, "R05 a"), device(2, "R06 b")], records: [record(1), record(2)], put: [REC_PUT] });

	test.each([
		["leading zeros", "198.51.100.045"],
		["leading whitespace", " 198.51.100.45"],
		["trailing whitespace", "198.51.100.45 "]
	])("a target with %s is written, dry run and real, as the canonical address", async (_label, target) => {
		const { unifi, fetch } = await open(world());
		const dry = await unifi.devices.ip.apply(planOf(entry(1, { target })), { dryRun: true });
		expect(dry.requests[0]).toMatchObject({ dryRun: true, mac: mac(1), ip: T(45) });
		expect(writeCalls(fetch)).toHaveLength(0);
		const result = await unifi.devices.ip.apply(planOf(entry(1, { target })));
		expect(result).toMatchObject({ ok: true, applied: 1 });
		expect(result.results[0].target).toBe(T(45));
		expect(bodyOf(putCalls(fetch)[0]).fixed_ip).toBe(T(45));
		await unifi.slothlet.shutdown();
	});

	test("the device-config write carries the canonical target", async () => {
		const { unifi, fetch } = await open({
			devices: [
				device(1, "R05 a", {
					ip: "198.51.100.30",
					config_network: { ...STATIC, ip: "198.51.100.30", netmask: "255.255.255.0", gateway: "198.51.100.1" }
				})
			],
			records: [record(1)],
			put: [{ method: "PUT", path: /\/rest\/device\/[^/]+$/, body: ok }]
		});
		const result = await unifi.devices.ip.apply(planOf(entry(1, { target: " 198.51.100.045 ", ip: "198.51.100.30" })), {
			write: "device-config"
		});
		expect(result).toMatchObject({ ok: true, applied: 1 });
		expect(bodyOf(putCalls(fetch)[0]).config_network.ip).toBe(T(45));
		await unifi.slothlet.shutdown();
	});

	test("a padded current is the same address as a canonical target: the entry's own reservation", async () => {
		const { unifi, fetch } = await open(world());
		const plan = planOf(entry(1, { current: "198.51.100.045" }));
		await expect(unifi.devices.ip.apply(plan)).rejects.toMatchObject({
			code: "VALIDATION_PLAN_INVALID",
			message: expect.stringContaining("its own current")
		});
		await expect(unifi.devices.ip.apply(plan, { dryRun: true })).rejects.toMatchObject({
			code: "VALIDATION_PLAN_INVALID",
			message: expect.stringContaining("its own current")
		});
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a padded current on a set entry is accepted and collides with another entry's canonical target", async () => {
		const { unifi, fetch } = await open(world());
		const mover = entry(2, { target: T(46), current: " 198.51.100.045" });
		const plan = planOf(entry(1), mover);
		await expect(unifi.devices.ip.apply(plan)).rejects.toMatchObject({
			code: "VALIDATION_PLAN_INVALID",
			message: expect.stringContaining("is held by")
		});
		expect(writeCalls(fetch)).toHaveLength(0);
		// With the order stated, the same padded current passes validation.
		const ordered = planOf(entry(1, { after: [mac(2)] }), mover);
		const result = await unifi.devices.ip.apply(ordered, { dryRun: true });
		expect(result.requests).toHaveLength(2);
		await unifi.slothlet.shutdown();
	});

	test("a padded target equal to another set entry's target is the same address", async () => {
		const { unifi, fetch } = await open(world());
		const plan = planOf(entry(1), entry(2, { target: "198.51.100.045" }));
		await expect(unifi.devices.ip.apply(plan)).rejects.toMatchObject({
			code: "VALIDATION_PLAN_INVALID",
			message: expect.stringContaining("two set entries for the address")
		});
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test.each([
		["an octet over 255", "198.51.100.256"],
		["an octet over 255, padded", " 198.51.100.300"],
		["a hostname", "doc-host"],
		["a number", 3232235777],
		["an empty string", ""],
		["a network address, padded", " 198.51.100.0"],
		["a broadcast address, with zeros", "198.51.100.0255"],
		["a loopback target, padded", " 127.0.0.1"],
		["a multicast target, with zeros", "224.000.0.5"]
	])("still refuses a target that is %s", async (_label, target) => {
		const { unifi, fetch } = await open(world());
		const plan = planOf(entry(1, { target }));
		await expect(unifi.devices.ip.apply(plan)).rejects.toMatchObject({
			code: "VALIDATION_PLAN_INVALID",
			message: expect.stringContaining("target must be a host IPv4 address")
		});
		await expect(unifi.devices.ip.apply(plan, { dryRun: true })).rejects.toMatchObject({
			code: "VALIDATION_PLAN_INVALID",
			message: expect.stringContaining("target must be a host IPv4 address")
		});
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test.each([
		["an octet over 255", "192.0.2.256"],
		["a hostname", "doc-host"],
		["a number", 5]
	])("still refuses a current that is %s", async (_label, current) => {
		const { unifi, fetch } = await open(world());
		await expect(unifi.devices.ip.apply(planOf(entry(1, { current })))).rejects.toMatchObject({
			code: "VALIDATION_PLAN_INVALID",
			message: expect.stringContaining("current must be null or a host IPv4 address")
		});
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a skip entry whose ip or current is padded or zero-led holds the address", async () => {
		const { unifi, fetch } = await open(world());
		for (const patch of [
			{ ip: " 198.51.100.45" },
			{ ip: "198.51.100.045" },
			{ current: " 198.51.100.45" },
			{ current: "198.51.100.045" }
		]) {
			const skip = entry(2, { action: "skip", reason: "no-section", target: null, ...patch });
			await expect(unifi.devices.ip.apply(planOf(entry(1), skip))).rejects.toMatchObject({
				code: "VALIDATION_PLAN_INVALID",
				message: expect.stringContaining("is held by")
			});
		}
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});
