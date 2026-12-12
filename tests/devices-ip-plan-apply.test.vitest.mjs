/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/devices-ip-plan-apply.test.vitest.mjs
 *	@Date: 2026-12-09T14:40:00-08:00 (1796856000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T14:43:37-08:00 (1796856217)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

// Hand-written rows only: documentation MACs (RFC 7042) and documentation addresses (RFC 5737): live addresses are
// 192.0.2.x, targets are 198.51.100.x (the rules carry a literal third octet, only the fourth varies).
const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const T = (n) => `198.51.100.${n}`;

const RULES = {
	sections: [
		{
			id: "recorder",
			pattern: "\\bREC(?<n>\\d)\\b",
			second: "n",
			appliesTo: ["nvr"],
			ip: { third: 100, fourth: "second", fourthOffset: 200 }
		},
		{
			id: "camera",
			pattern: "\\bCAM(?<n>\\d{2})\\b",
			second: "n",
			appliesTo: ["camera"],
			ip: { third: 100, fourth: "second", fourthOffset: 100 }
		},
		{ id: "room", pattern: "\\bR(?<n>\\d{2})\\b", flags: "i", second: "n", ip: { third: 100, fourth: "second", fourthOffset: 40 } }
	],
	ip: { prefix: "198.51" }
};

/** A legacy stat/device row (adopted gear). */
const device = (n, name, extra = {}) => ({
	_id: `b1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	mac: mac(n),
	ip: `192.0.2.${n % 250}`,
	name,
	type: "uap",
	model: "U7PG2",
	adopted: true,
	...extra
});
/** A legacy stat/sta client row; cameras and recorders arrive here, with their model in the ucore block. */
const client = (n, name, model, extra = {}) => ({
	_id: `c1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	user_id: `u1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	mac: mac(n),
	ip: `192.0.2.${n % 250}`,
	hostname: name,
	name,
	...(model ? { unifi_device_info_from_ucore: { product_model: model } } : {}),
	...extra
});
/** A legacy rest/user record. */
const record = (n, extra = {}) => ({
	_id: `u1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	mac: mac(n),
	name: `doc-client-${n}`,
	...extra
});
const idOf = (n) => record(n)._id;

const ok = { meta: { rc: "ok" }, data: [] };
const putCalls = (fetch) => fetch.calls.filter((call) => call.method === "PUT");
const getsOf = (fetch, pattern) => fetch.calls.filter((call) => call.method === "GET" && pattern.test(call.pathname));
const writeCalls = (fetch) => fetch.calls.filter((call) => call.method !== "GET" && !/\/auth\/login$|\/api\/login$/.test(call.pathname));
const bodyOf = (call) => JSON.parse(call.body);
const OK_PUT = { method: "PUT", path: /\/rest\/user\/[^/]+$/, body: ok };
const REJECT = { status: 400, body: { meta: { rc: "error", msg: "api.err.InvalidPayload" }, data: [] } };
const failFor = (n) => ({ ...OK_PUT, ...REJECT, match: ({ url }) => url.pathname.endsWith(idOf(n)) });

/** A legacy controller serving these device rows, client rows and client records (arrays are served by reference, so a test can change them). */
async function open({ devices = [], clients = [], records = [], put = [], wrap = (fetch) => fetch, staStatus = 200 } = {}) {
	const fetch = mockFetch([
		{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: devices } },
		{ path: /\/rest\/user$/, body: { meta: { rc: "ok" }, data: records } },
		{ path: /\/stat\/sta$/, status: staStatus, body: { meta: { rc: "ok" }, data: clients } },
		...put,
		...legacyRoutes({ devices: false, userRecords: false, sta: false })
	]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: wrap(fetch), credentials: LEGACY_CREDS });
	return { unifi, fetch };
}

const entryOf = (plan, n) => plan.entries.find((entry) => entry.mac === mac(n));

describe("devices.ip.plan", () => {
	test("set / unchanged / skip, from the devices and the reservations the controller holds", async () => {
		const { unifi, fetch } = await open({
			devices: [
				device(11, "R05 lobby"),
				device(12, "R06 hall"),
				device(13, "no section here"),
				device(14, "R07 live match"),
				device(15, "x".repeat(300))
			],
			records: [record(11), record(12, { fixed_ip: T(46), use_fixedip: true }), record(14, { fixed_ip: "192.0.2.200", use_fixedip: true })]
		});
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan.fixedKnown).toBe(true);
		expect(entryOf(plan, 11)).toMatchObject({
			kind: "ap",
			name: "R05 lobby",
			ip: "192.0.2.11",
			current: null,
			target: T(45),
			action: "set",
			reason: "changed",
			rule: "room",
			after: []
		});
		expect(entryOf(plan, 12)).toMatchObject({ current: T(46), target: T(46), action: "unchanged", reason: "reserved" });
		expect(entryOf(plan, 13)).toMatchObject({ target: null, action: "skip", reason: "no-section" });
		expect(entryOf(plan, 14)).toMatchObject({ current: "192.0.2.200", target: T(47), action: "set", reason: "changed" });
		expect(entryOf(plan, 15)).toMatchObject({ target: null, action: "skip", reason: "name-too-long" });
		expect(plan.summary).toEqual({ set: 2, unchanged: 1, skip: 2, total: 5 });
		expect(plan.conflicts).toEqual([]);
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("cameras and recorders come from the stat/sta client rows, which is where the controller lists them", async () => {
		const { unifi, fetch } = await open({
			devices: [device(21, "R05 lobby")],
			clients: [client(22, "CAM03 door", "UVC-G3-Flex"), client(23, "REC1 closet", "UNVR")],
			records: [record(21), record(22), record(23)]
		});
		const plan = await unifi.devices.ip.plan(RULES, { kinds: ["camera", "nvr"] });
		expect(getsOf(fetch, /\/stat\/sta$/).length).toBeGreaterThan(0);
		expect(entryOf(plan, 22)).toMatchObject({ kind: "camera", rule: "camera", target: T(103), action: "set" });
		expect(entryOf(plan, 23)).toMatchObject({ kind: "nvr", rule: "recorder", target: T(201), action: "set" });
		expect(entryOf(plan, 21)).toMatchObject({ kind: "ap", action: "skip", reason: "kind-excluded" });
		await unifi.slothlet.shutdown();
	});

	test("a MAC in both lists is one entry, and the device row wins", async () => {
		const { unifi } = await open({
			devices: [device(24, "R05 from the device list")],
			clients: [client(24, "R09 from the client list", null)],
			records: [record(24)]
		});
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan.entries.filter((entry) => entry.mac === mac(24))).toHaveLength(1);
		expect(entryOf(plan, 24)).toMatchObject({ name: "R05 from the device list", target: T(45), action: "set" });
		await unifi.slothlet.shutdown();
	});

	test("a controller whose stat/sta answers 404 plans from the devices alone", async () => {
		const { unifi } = await open({ devices: [device(25, "R05 lobby")], records: [record(25)], staStatus: 404 });
		const plan = await unifi.devices.ip.plan(RULES);
		expect(entryOf(plan, 25)).toMatchObject({ action: "set", target: T(45) });
		await unifi.slothlet.shutdown();
	});

	test("a live client sitting on the target is a conflict, not a set", async () => {
		const { unifi } = await open({
			devices: [device(31, "R05 lobby")],
			clients: [client(32, "someone's phone", null, { ip: T(45) })],
			records: [record(31)]
		});
		const plan = await unifi.devices.ip.plan(RULES);
		expect(entryOf(plan, 31)).toMatchObject({ action: "skip", reason: "ip-in-use", conflictsWith: [mac(32)] });
		expect(plan.conflicts).toEqual([{ ip: T(45), macs: [mac(31), mac(32)], reason: "ip-in-use" }]);
		await unifi.slothlet.shutdown();
	});

	test("a MAC in both lists occupies the address on either row, not only the one that wins the merge", async () => {
		const { unifi } = await open({
			devices: [
				device(160, "gateway-ish", { ip: "192.0.2.160" }),
				device(161, "R05 a"),
				device(166, "no address", { ip: undefined }),
				device(167, "R06 b")
			],
			clients: [client(160, "gateway-ish", null, { ip: T(45) }), client(166, "no address", null, { ip: T(46) })],
			records: [record(161), record(167)]
		});
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan.entries.filter((entry) => entry.mac === mac(160))).toHaveLength(1);
		expect(entryOf(plan, 161)).toMatchObject({ action: "skip", reason: "ip-in-use", conflictsWith: [mac(160)] });
		expect(entryOf(plan, 167)).toMatchObject({ action: "skip", reason: "ip-in-use", conflictsWith: [mac(166)] });
		await unifi.slothlet.shutdown();
	});

	test("duplicate rest/user records for one MAC: the first decides current, and every record's reservation occupies its address", async () => {
		const twin = (n, ip) => ({
			...record(n, { fixed_ip: ip, use_fixedip: true }),
			_id: `u9a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`
		});
		const { unifi } = await open({
			devices: [device(163, "R10 a"), device(164, "R11 b")],
			records: [record(163, { fixed_ip: T(50), use_fixedip: true }), twin(163, T(51)), record(164)]
		});
		const plan = await unifi.devices.ip.plan(RULES);
		expect(entryOf(plan, 163)).toMatchObject({ current: T(50), action: "unchanged" });
		expect(entryOf(plan, 164)).toMatchObject({ target: T(51), action: "skip", reason: "ip-in-use", conflictsWith: [mac(163)] });
		await unifi.slothlet.shutdown();
	});

	test("a live address that matches the target without a reservation is still a set", async () => {
		const { unifi } = await open({ devices: [device(33, "R05 lobby", { ip: T(45) })], records: [record(33)] });
		const plan = await unifi.devices.ip.plan(RULES);
		expect(entryOf(plan, 33)).toMatchObject({ ip: T(45), current: null, target: T(45), action: "set", reason: "not-reserved" });
		await unifi.slothlet.shutdown();
	});

	test("a record with use_fixedip false is not a reservation", async () => {
		const { unifi } = await open({
			devices: [device(34, "R05 lobby")],
			records: [record(34, { fixed_ip: T(45), use_fixedip: false })]
		});
		const plan = await unifi.devices.ip.plan(RULES);
		expect(entryOf(plan, 34)).toMatchObject({ current: null, action: "set" });
		await unifi.slothlet.shutdown();
	});

	test("a pattern timeout from the target step is a skip with the reason, never a guessed address", async () => {
		const slow = { sections: [{ id: "slow", pattern: `^${".?".repeat(26)}!`, ip: { third: 100, fourth: 9 } }], ip: { prefix: "198.51" } };
		const { unifi } = await open({ devices: [device(35, "x".repeat(60))], records: [record(35)] });
		const plan = await unifi.devices.ip.plan(slow, { timeoutMs: 10 });
		expect(entryOf(plan, 35)).toMatchObject({ target: null, action: "skip", reason: "pattern-timeout", rule: "slow" });
		await unifi.slothlet.shutdown();
	});

	test("two devices mapping to one target are a conflict: both skipped, reported, never set", async () => {
		const { unifi } = await open({
			devices: [device(41, "R05 lobby"), device(42, "R05 annex"), device(43, "R08 other")],
			records: [record(41), record(42), record(43)]
		});
		const plan = await unifi.devices.ip.plan(RULES);
		expect(entryOf(plan, 41)).toMatchObject({ action: "skip", reason: "conflict", target: T(45), conflictsWith: [mac(42)] });
		expect(entryOf(plan, 42)).toMatchObject({ action: "skip", reason: "conflict", conflictsWith: [mac(41)] });
		expect(entryOf(plan, 43)).toMatchObject({ action: "set", target: T(48) });
		expect(plan.conflicts).toEqual([{ ip: T(45), macs: [mac(41), mac(42)], reason: "same-target" }]);
		await unifi.slothlet.shutdown();
	});

	test("a target a device that stays put sits on, or another client has reserved, is a conflict", async () => {
		const { unifi } = await open({
			devices: [device(51, "R05 lobby"), device(52, "R06 hall"), device(53, "other", { ip: T(45) })],
			records: [record(51), record(52), record(54, { fixed_ip: T(46), use_fixedip: true })]
		});
		const plan = await unifi.devices.ip.plan(RULES);
		expect(entryOf(plan, 51)).toMatchObject({ action: "skip", reason: "ip-in-use", conflictsWith: [mac(53)] });
		expect(entryOf(plan, 52)).toMatchObject({ action: "skip", reason: "ip-in-use", conflictsWith: [mac(54)] });
		expect(plan.conflicts).toEqual([
			{ ip: T(45), macs: [mac(51), mac(53)], reason: "ip-in-use" },
			{ ip: T(46), macs: [mac(52), mac(54)], reason: "ip-in-use" }
		]);
		await unifi.slothlet.shutdown();
	});

	describe("ordered moves", () => {
		test("a chain: the device in the way moves first, and the plan says so with `after`", async () => {
			const { unifi } = await open({
				devices: [device(101, "R05 first"), device(102, "R06 second", { ip: T(45) })],
				records: [record(101), record(102)]
			});
			const plan = await unifi.devices.ip.plan(RULES);
			expect(plan.conflicts).toEqual([]);
			expect(entryOf(plan, 101)).toMatchObject({ action: "set", target: T(45), after: [mac(102)] });
			expect(entryOf(plan, 102)).toMatchObject({ action: "set", target: T(46), after: [] });
			await unifi.slothlet.shutdown();
		});

		test("a chain through a reservation orders the same way", async () => {
			const { unifi } = await open({
				devices: [device(103, "R05 first"), device(104, "R06 second")],
				records: [record(103), record(104, { fixed_ip: T(45), use_fixedip: true })]
			});
			const plan = await unifi.devices.ip.plan(RULES);
			expect(entryOf(plan, 103)).toMatchObject({ action: "set", after: [mac(104)] });
			expect(plan.conflicts).toEqual([]);
			await unifi.slothlet.shutdown();
		});

		test("a swap is a cycle: both skipped, reported once as a cycle", async () => {
			const { unifi } = await open({
				devices: [device(111, "R05 a", { ip: T(46) }), device(112, "R06 b", { ip: T(45) })],
				records: [record(111), record(112)]
			});
			const plan = await unifi.devices.ip.plan(RULES);
			expect(entryOf(plan, 111)).toMatchObject({ action: "skip", reason: "move-cycle", conflictsWith: [mac(112)] });
			expect(entryOf(plan, 112)).toMatchObject({ action: "skip", reason: "move-cycle", conflictsWith: [mac(111)] });
			expect(plan.conflicts).toEqual([{ ip: T(45), macs: [mac(111), mac(112)], reason: "cycle" }]);
			await unifi.slothlet.shutdown();
		});

		test("a ring of three is one cycle", async () => {
			const { unifi } = await open({
				devices: [device(121, "R05 a", { ip: T(46) }), device(122, "R06 b", { ip: T(47) }), device(123, "R07 c", { ip: T(45) })],
				records: [record(121), record(122), record(123)]
			});
			const plan = await unifi.devices.ip.plan(RULES);
			expect(plan.entries.map((entry) => entry.reason)).toEqual(["move-cycle", "move-cycle", "move-cycle"]);
			expect(plan.conflicts).toEqual([{ ip: T(45), macs: [mac(121), mac(122), mac(123)], reason: "cycle" }]);
			await unifi.slothlet.shutdown();
		});

		test("a device waiting on a cycle member is blocked with it, not left waiting forever", async () => {
			const { unifi } = await open({
				devices: [device(131, "R05 a", { ip: T(46) }), device(132, "R06 b", { ip: T(45) }), device(133, "R07 c")],
				records: [record(131, { fixed_ip: T(47), use_fixedip: true }), record(132), record(133)]
			});
			const plan = await unifi.devices.ip.plan(RULES);
			expect(entryOf(plan, 133)).toMatchObject({ action: "skip", reason: "ip-in-use", conflictsWith: [mac(131)] });
			expect(plan.conflicts).toEqual([
				{ ip: T(45), macs: [mac(131), mac(132)], reason: "cycle" },
				{ ip: T(47), macs: [mac(133), mac(131)], reason: "ip-in-use" }
			]);
			await unifi.slothlet.shutdown();
		});
	});

	test("the recorder rule: a rule for one kind, a literal third octet and a number from the name", async () => {
		const { unifi } = await open({
			clients: [client(61, "REC1 closet", "UNVR"), client(62, "REC4 rack", "UNVR")],
			records: [record(61), record(62)]
		});
		const plan = await unifi.devices.ip.plan(RULES);
		expect(entryOf(plan, 61)).toMatchObject({ kind: "nvr", target: T(201), rule: "recorder", action: "set" });
		expect(entryOf(plan, 62)).toMatchObject({ kind: "nvr", target: T(204), rule: "recorder", action: "set" });
		await unifi.slothlet.shutdown();
	});

	test("duplicate MACs, rows without a MAC and kinds are skips with their own reasons", async () => {
		const { unifi } = await open({
			devices: [
				device(71, "R05 lobby"),
				device(71, "R06 copy"),
				{ _id: "b1a2b3c4d5e6f7a8b9c0d1ff", ip: "192.0.2.99", name: "R07 nomac", type: "uap" },
				device(74, "R11 switch", { type: "usw", model: "US8" })
			],
			records: [record(71), record(74)]
		});
		const plan = await unifi.devices.ip.plan(RULES, { kinds: ["ap"] });
		expect(plan.entries.filter((entry) => entry.mac === mac(71)).map((entry) => [entry.name, entry.action, entry.reason])).toEqual([
			["R05 lobby", "set", "changed"],
			["R06 copy", "skip", "duplicate-mac"]
		]);
		expect(plan.entries.find((entry) => entry.mac === null)).toMatchObject({ action: "skip", reason: "no-mac" });
		expect(entryOf(plan, 74)).toMatchObject({ kind: "switch", action: "skip", reason: "kind-excluded" });
		await unifi.slothlet.shutdown();
	});

	test("a device left out by kinds still occupies its live address", async () => {
		const { unifi } = await open({
			devices: [device(75, "R05 lobby"), device(76, "R11 switch", { type: "usw", model: "US8", ip: T(45) })],
			records: [record(75), record(76)]
		});
		const plan = await unifi.devices.ip.plan(RULES, { kinds: ["ap"] });
		expect(entryOf(plan, 75)).toMatchObject({ action: "skip", reason: "ip-in-use", conflictsWith: [mac(76)] });
		await unifi.slothlet.shutdown();
	});

	test("a name prefix always skips, even for a device that holds a reservation, and that reservation still occupies", async () => {
		const { unifi } = await open({
			devices: [device(81, "retired R06 old"), device(82, "R06 new")],
			records: [record(81, { fixed_ip: T(46), use_fixedip: true }), record(82)]
		});
		const plan = await unifi.devices.ip.plan(RULES, { skipNamePrefixes: ["RETIRED"] });
		expect(entryOf(plan, 81)).toMatchObject({ action: "skip", reason: "name-prefix", current: T(46) });
		expect(entryOf(plan, 82)).toMatchObject({ action: "skip", reason: "ip-in-use", conflictsWith: [mac(81)] });
		await unifi.slothlet.shutdown();
	});

	test("the official lane: rows the caller holds are planned, and the reservation state is reported unknown", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
		const rows = [
			{
				id: "b1a2b3c4-d5e6-4f7a-8b9c-1a2b3c4d5e6f",
				macAddress: "00:00:5E:00:53:81",
				ipAddress: "192.0.2.81",
				name: "R05 lobby",
				model: "U7 Pro"
			}
		];
		const plan = await unifi.devices.ip.plan(RULES, { rows });
		expect(plan.fixedKnown).toBe(false);
		expect(plan.entries[0]).toMatchObject({
			mac: mac(0x81),
			id: rows[0].id,
			current: null,
			target: T(45),
			action: "set",
			reason: "reservation-unknown"
		});
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a controller with no rest/user collection cannot say what is reserved: fixedKnown is false", async () => {
		const fetch = mockFetch([
			{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: [device(91, "R05 lobby")] } },
			{ path: /\/rest\/user$/, status: 404, body: { meta: { rc: "error", msg: "api.err.NotFound" }, data: [] } },
			{ path: /\/stat\/sta$/, body: ok },
			...legacyRoutes({ devices: false, userRecords: false, sta: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan.fixedKnown).toBe(false);
		expect(plan.entries[0]).toMatchObject({ current: null, action: "set", reason: "reservation-unknown" });
		await unifi.slothlet.shutdown();
	});

	test("invalid rules and options are validation errors", async () => {
		const { unifi } = await open();
		await expect(unifi.devices.ip.plan({ sections: [] })).rejects.toMatchObject({ code: "VALIDATION_RULES_INVALID" });
		await expect(unifi.devices.ip.plan(RULES, { rows: "no" })).rejects.toMatchObject({ code: "VALIDATION_PLAN_OPTIONS" });
		await expect(unifi.devices.ip.plan(RULES, { kinds: ["toaster"] })).rejects.toMatchObject({ code: "VALIDATION_PLAN_OPTIONS" });
		await expect(unifi.devices.ip.plan(RULES, { skipNamePrefixes: [""] })).rejects.toMatchObject({ code: "VALIDATION_PLAN_OPTIONS" });
		await expect(unifi.devices.ip.plan(RULES, { dryRun: true })).rejects.toMatchObject({ code: "VALIDATION_PLAN_OPTIONS" });
		await expect(unifi.devices.ip.plan(RULES, [])).rejects.toMatchObject({ code: "VALIDATION_PLAN_OPTIONS" });
		await unifi.slothlet.shutdown();
	});
});

describe("devices.ip.apply", () => {
	const fiveDevices = () => ({
		devices: [device(201, "R05 a"), device(202, "R06 b"), device(203, "R07 c"), device(204, "R08 d"), device(205, "R09 e")],
		records: [record(201), record(202), record(203), record(204, { fixed_ip: T(48), use_fixedip: true }), record(205)]
	});

	test("applies only the set entries, with the payload and the form the write used, in batches", async () => {
		const { unifi, fetch } = await open({ ...fiveDevices(), put: [OK_PUT] });
		const plan = await unifi.devices.ip.plan(RULES);
		const result = await unifi.devices.ip.apply(plan, { batchSize: 2 });
		expect(result).toMatchObject({ ok: true, applied: 4, failed: 0, stale: 0, unknown: 0, notAttempted: 0, batches: 2 });
		expect(result.results.map((r) => [r.mac, r.status, r.target, r.payloadForm])).toEqual([
			[mac(201), "applied", T(45), "without-network-id"],
			[mac(202), "applied", T(46), "without-network-id"],
			[mac(203), "applied", T(47), "without-network-id"],
			[mac(205), "applied", T(49), "without-network-id"]
		]);
		const puts = putCalls(fetch);
		expect(
			puts
				.map(bodyOf)
				.map((body) => body.fixed_ip)
				.sort()
		).toEqual([T(45), T(46), T(47), T(49)]);
		expect(puts.map(bodyOf).every((body) => body.use_fixedip === true)).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("one stat/sta read and one rest/user read per apply, however many entries", async () => {
		const { unifi, fetch } = await open({ ...fiveDevices(), put: [OK_PUT] });
		const plan = await unifi.devices.ip.plan(RULES);
		const mark = fetch.calls.length;
		await unifi.devices.ip.apply(plan, { batchSize: 2 });
		const after = fetch.calls.slice(mark);
		expect(after.filter((call) => call.method === "GET" && /\/stat\/sta$/.test(call.pathname))).toHaveLength(1);
		expect(after.filter((call) => call.method === "GET" && /\/rest\/user$/.test(call.pathname))).toHaveLength(1);
		expect(after.filter((call) => call.method === "PUT")).toHaveLength(4);
		await unifi.slothlet.shutdown();
	});

	test("the network_id fallback the write took is carried into the entry's result", async () => {
		const { unifi } = await open({
			devices: [device(206, "R05 a")],
			records: [record(206, { network_id: "n1a2b3c4d5e64f7a8b9c0d1e2f3a4b5c" })],
			put: [{ ...OK_PUT, ...REJECT, match: ({ init }) => "network_id" in JSON.parse(init.body) }, OK_PUT]
		});
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES));
		expect(result.results[0]).toMatchObject({
			status: "applied",
			payloadForm: "without-network-id",
			rejected: { form: "with-network-id", status: 400 }
		});
		await unifi.slothlet.shutdown();
	});

	test("dryRun sends nothing, answers what would be sent, and carries the plan unchanged", async () => {
		const { unifi, fetch } = await open({ ...fiveDevices(), put: [OK_PUT] });
		const plan = await unifi.devices.ip.plan(RULES);
		const before = JSON.stringify(plan);
		const mark = fetch.calls.length;
		const result = await unifi.devices.ip.apply(plan, { dryRun: true });
		expect(result.dryRun).toBe(true);
		expect(result.plan).toBe(plan);
		expect(JSON.stringify(plan)).toBe(before);
		expect(result.requests).toHaveLength(4);
		expect(result.requests[0]).toMatchObject({ dryRun: true, mac: mac(201), ip: T(45), payloadForm: "without-network-id" });
		expect(writeCalls(fetch)).toHaveLength(0);
		expect(fetch.calls.slice(mark).filter((call) => /\/stat\/sta$/.test(call.pathname))).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("duplicate rest/user records for one MAC are read the same way by plan and apply: the entry is not stale", async () => {
		const twin = { ...record(165, { fixed_ip: T(51), use_fixedip: true }), _id: "u9a2b3c4d5e6f7a8b9c0d1a5" };
		const { unifi, fetch } = await open({
			devices: [device(165, "R05 x")],
			records: [record(165, { fixed_ip: T(50), use_fixedip: true }), twin],
			put: [OK_PUT]
		});
		const plan = await unifi.devices.ip.plan(RULES);
		expect(entryOf(plan, 165)).toMatchObject({ current: T(50), action: "set", target: T(45) });
		const result = await unifi.devices.ip.apply(plan);
		expect(result).toMatchObject({ ok: true, applied: 1, stale: 0 });
		expect(putCalls(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("the dry run reports an entry it could not resolve as data, and still sends nothing", async () => {
		const { unifi, fetch } = await open({ devices: [device(207, "R05 lobby")], records: [] });
		const plan = await unifi.devices.ip.plan(RULES);
		const result = await unifi.devices.ip.apply(plan, { dryRun: true });
		expect(result.requests[0]).toMatchObject({ dryRun: true, mac: mac(207), ip: T(45), error: { status: 404 } });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a failure in the middle is reported, not hidden: what was applied, what failed, what was not attempted", async () => {
		const { unifi, fetch } = await open({ ...fiveDevices(), put: [failFor(202), OK_PUT] });
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES), { batchSize: 1 });
		expect(result).toMatchObject({ ok: false, applied: 1, failed: 1, notAttempted: 2, batches: 2 });
		expect(result.results.map((r) => [r.mac, r.status])).toEqual([
			[mac(201), "applied"],
			[mac(202), "failed"],
			[mac(203), "not-attempted"],
			[mac(205), "not-attempted"]
		]);
		expect(result.results[1].error).toMatchObject({ code: "API_ERROR", status: 400, controllerCode: "api.err.InvalidPayload" });
		expect(result.results[2].reason).toBe("halted");
		expect(JSON.stringify(result)).not.toContain("doc-password");
		expect(putCalls(fetch)).toHaveLength(2);
		await unifi.slothlet.shutdown();
	});

	test("continueOnError keeps going past a failed batch", async () => {
		const { unifi, fetch } = await open({ ...fiveDevices(), put: [failFor(202), OK_PUT] });
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES), { batchSize: 1, continueOnError: true });
		expect(result).toMatchObject({ ok: false, applied: 3, failed: 1, notAttempted: 0, batches: 4 });
		expect(putCalls(fetch)).toHaveLength(4);
		await unifi.slothlet.shutdown();
	});

	test("both write forms rejected: the typed error's attempts ride in the entry", async () => {
		const { unifi } = await open({
			devices: [device(208, "R05 a")],
			records: [record(208, { network_id: "n1a2b3c4d5e64f7a8b9c0d1e2f3a4b5c" })],
			put: [{ ...OK_PUT, ...REJECT }]
		});
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES));
		expect(result.results[0]).toMatchObject({ status: "failed", error: { code: "FIXED_IP_WRITE_FAILED" } });
		expect(result.results[0].error.attempts.map((a) => a.form)).toEqual(["with-network-id", "without-network-id"]);
		await unifi.slothlet.shutdown();
	});

	test("a transport error leaves the write state unknown: status unknown, never retried, and it halts like a failure", async () => {
		const failPut =
			(fetch) =>
			async (url, init = {}) => {
				if ((init.method ?? "GET").toUpperCase() === "PUT") {
					fetch.calls.push({ method: "PUT", url: String(url), pathname: new URL(String(url)).pathname, body: init.body });
					throw new Error("socket hang up");
				}
				return fetch(url, init);
			};
		const { unifi, fetch } = await open({ ...fiveDevices(), put: [OK_PUT], wrap: failPut });
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES), { batchSize: 1 });
		expect(result).toMatchObject({ ok: false, applied: 0, failed: 0, unknown: 1, notAttempted: 3 });
		expect(result.results[0]).toMatchObject({ mac: mac(201), status: "unknown", error: { code: "TRANSPORT_REQUEST_FAILED" } });
		expect(putCalls(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("the official lane has no fixed-IP write: apply refuses up front and sends nothing", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
		const rows = [
			{ id: "b1a2b3c4-d5e6-4f7a-8b9c-1a2b3c4d5e6f", macAddress: mac(0x82), ipAddress: "192.0.2.82", name: "R05 lobby", model: "U7 Pro" }
		];
		const plan = await unifi.devices.ip.plan(RULES, { rows });
		await expect(unifi.devices.ip.apply(plan)).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		await expect(unifi.devices.ip.apply(plan, { dryRun: true })).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a plan with conflicts is refused, and nothing is sent, dry run or not", async () => {
		const { unifi, fetch } = await open({
			devices: [device(41, "R05 lobby"), device(42, "R05 annex"), device(43, "R08 other")],
			records: [record(41), record(42), record(43)],
			put: [OK_PUT]
		});
		const plan = await unifi.devices.ip.plan(RULES);
		await expect(unifi.devices.ip.apply(plan)).rejects.toMatchObject({ code: "VALIDATION_PLAN_CONFLICTS" });
		await expect(unifi.devices.ip.apply(plan, { dryRun: true })).rejects.toMatchObject({ code: "VALIDATION_PLAN_CONFLICTS" });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("an empty plan applies nothing and reads nothing", async () => {
		const { unifi, fetch } = await open({ devices: [device(209, "no section")], records: [record(209)] });
		const plan = await unifi.devices.ip.plan(RULES);
		const mark = fetch.calls.length;
		const result = await unifi.devices.ip.apply(plan);
		expect(result).toMatchObject({ ok: true, applied: 0, failed: 0, notAttempted: 0, batches: 0, results: [] });
		expect(fetch.calls.length).toBe(mark);
		await unifi.slothlet.shutdown();
	});

	describe("ordered moves", () => {
		const chain = () => ({
			devices: [device(101, "R05 first"), device(102, "R06 second", { ip: T(45) }), device(103, "R07 third")],
			records: [record(101), record(102), record(103)]
		});

		test("the device in the way is written first, and a batch never holds both ends of a dependency", async () => {
			const { unifi, fetch } = await open({ ...chain(), put: [OK_PUT] });
			const plan = await unifi.devices.ip.plan(RULES);
			const result = await unifi.devices.ip.apply(plan, { batchSize: 10 });
			expect(result).toMatchObject({ ok: true, applied: 3, batches: 2 });
			const order = putCalls(fetch).map((call) => call.pathname.split("/").pop());
			expect(order.indexOf(idOf(102))).toBeLessThan(order.indexOf(idOf(101)));
			// 103 has no dependency and goes with 102, in the first batch; 101 waits for the second.
			expect(order.indexOf(idOf(103))).toBeLessThan(order.indexOf(idOf(101)));
			expect(result.results.map((r) => r.mac)).toEqual([mac(101), mac(102), mac(103)]);
			await unifi.slothlet.shutdown();
		});

		test("a dependent entry is not attempted when the move it waits on failed, even with continueOnError", async () => {
			const { unifi, fetch } = await open({ ...chain(), put: [failFor(102), OK_PUT] });
			const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES), { continueOnError: true });
			expect(result).toMatchObject({ ok: false, applied: 1, failed: 1, notAttempted: 1 });
			expect(result.results.find((r) => r.mac === mac(101))).toMatchObject({ status: "not-attempted", reason: "dependency-failed" });
			expect(result.results.find((r) => r.mac === mac(103))).toMatchObject({ status: "applied" });
			expect(putCalls(fetch).some((call) => call.pathname.endsWith(idOf(101)))).toBe(false);
			await unifi.slothlet.shutdown();
		});

		test("the reservations are re-read before each step, so a move that freed the address is seen", async () => {
			const records = [record(104), record(105, { fixed_ip: T(45), use_fixedip: true })];
			const moveFreesTarget = {
				...OK_PUT,
				match: ({ url }) => {
					if (url.pathname.endsWith(idOf(105))) records[1].fixed_ip = T(46);
					return true;
				}
			};
			const { unifi, fetch } = await open({
				devices: [device(104, "R05 first"), device(105, "R06 second")],
				records,
				put: [moveFreesTarget]
			});
			const plan = await unifi.devices.ip.plan(RULES);
			expect(entryOf(plan, 104)).toMatchObject({ after: [mac(105)] });
			const result = await unifi.devices.ip.apply(plan);
			expect(result).toMatchObject({ ok: true, applied: 2, stale: 0 });
			expect(getsOf(fetch, /\/rest\/user$/).length).toBeGreaterThanOrEqual(2);
			await unifi.slothlet.shutdown();
		});
	});

	describe("stale plans", () => {
		test("a target another client has reserved since the plan is dropped as stale, and the rest still apply", async () => {
			const records = [record(141), record(142)];
			const { unifi, fetch } = await open({ devices: [device(141, "R05 a"), device(142, "R06 b")], records, put: [OK_PUT] });
			const plan = await unifi.devices.ip.plan(RULES);
			records.push(record(150, { fixed_ip: T(45), use_fixedip: true }));
			const result = await unifi.devices.ip.apply(plan);
			expect(result).toMatchObject({ ok: false, applied: 1, stale: 1, failed: 0 });
			expect(result.results[0]).toMatchObject({ mac: mac(141), status: "stale", reason: "target-reserved" });
			expect(result.results[1]).toMatchObject({ mac: mac(142), status: "applied" });
			expect(putCalls(fetch)).toHaveLength(1);
			await unifi.slothlet.shutdown();
		});

		test("a reservation that changed since the plan is dropped as stale", async () => {
			const records = [record(143)];
			const { unifi, fetch } = await open({ devices: [device(143, "R05 a")], records, put: [OK_PUT] });
			const plan = await unifi.devices.ip.plan(RULES);
			records[0].fixed_ip = T(99);
			records[0].use_fixedip = true;
			const result = await unifi.devices.ip.apply(plan);
			expect(result.results[0]).toMatchObject({ status: "stale", reason: "current-changed" });
			expect(putCalls(fetch)).toHaveLength(0);
			await unifi.slothlet.shutdown();
		});

		test("an entry that waits on a stale one is not attempted", async () => {
			const records = [record(144), record(145)];
			const { unifi, fetch } = await open({ devices: [device(144, "R05 a"), device(145, "R06 b", { ip: T(45) })], records, put: [OK_PUT] });
			const plan = await unifi.devices.ip.plan(RULES);
			records[1].fixed_ip = T(99);
			records[1].use_fixedip = true;
			const result = await unifi.devices.ip.apply(plan, { continueOnError: true });
			expect(result.results.find((r) => r.mac === mac(145))).toMatchObject({ status: "stale" });
			expect(result.results.find((r) => r.mac === mac(144))).toMatchObject({ status: "not-attempted", reason: "dependency-failed" });
			expect(putCalls(fetch)).toHaveLength(0);
			await unifi.slothlet.shutdown();
		});
	});

	describe("the plan is read once", () => {
		const setEntry = (n, extra = {}) => ({
			id: "a",
			mac: mac(n),
			name: "n",
			kind: "ap",
			ip: `192.0.2.${n}`,
			current: null,
			target: T(45),
			action: "set",
			reason: "changed",
			rule: "room",
			after: [],
			...extra
		});

		test("an entries getter that answers differently the second time cannot smuggle in an unchecked entry", async () => {
			const { unifi, fetch } = await open({ devices: [device(151, "R05 a")], records: [record(151)], put: [OK_PUT] });
			let reads = 0;
			const plan = {
				version: 1,
				fixedKnown: true,
				get entries() {
					reads += 1;
					return reads === 1 ? [] : [setEntry(151)];
				},
				conflicts: []
			};
			const result = await unifi.devices.ip.apply(plan);
			expect(result).toMatchObject({ ok: true, applied: 0 });
			expect(reads).toBe(1);
			expect(writeCalls(fetch)).toHaveLength(0);
			await unifi.slothlet.shutdown();
		});

		test("an entry field that answers differently the second time: what is sent is what was validated", async () => {
			const { unifi, fetch } = await open({ devices: [device(152, "R05 a")], records: [record(152)], put: [OK_PUT] });
			let reads = 0;
			const entry = setEntry(152);
			Object.defineProperty(entry, "target", {
				get() {
					reads += 1;
					return reads === 1 ? T(45) : "0.0.0.0";
				},
				enumerable: true
			});
			const result = await unifi.devices.ip.apply({ version: 1, fixedKnown: true, entries: [entry], conflicts: [] });
			expect(result).toMatchObject({ ok: true, applied: 1 });
			expect(bodyOf(putCalls(fetch)[0]).fixed_ip).toBe(T(45));
			expect(reads).toBe(1);
			await unifi.slothlet.shutdown();
		});
	});

	describe("plan validation", () => {
		const good = () => ({
			version: 1,
			fixedKnown: true,
			entries: [
				{
					id: "a",
					mac: mac(1),
					name: "n",
					kind: "ap",
					ip: "192.0.2.1",
					current: null,
					target: T(45),
					action: "set",
					reason: "changed",
					rule: "room",
					after: []
				}
			],
			conflicts: [],
			summary: { set: 1, unchanged: 0, skip: 0, total: 1 }
		});
		const withEntry = (patch) => ({ ...good(), entries: [{ ...good().entries[0], ...patch }] });
		const second = (patch = {}) => ({
			id: "b",
			mac: mac(2),
			name: "m",
			kind: "ap",
			ip: "192.0.2.2",
			current: null,
			target: T(46),
			action: "set",
			reason: "changed",
			rule: "room",
			after: [],
			...patch
		});
		const withTwo = (patchOfSecond, patchOfFirst = {}) => ({
			...good(),
			entries: [{ ...good().entries[0], ...patchOfFirst }, second(patchOfSecond)]
		});

		test.each([
			["not an object", null],
			["an array", []],
			["no version", { ...good(), version: undefined }],
			["another version", { ...good(), version: 2 }],
			["entries not an array", { ...good(), entries: {} }],
			["conflicts not an array", { ...good(), conflicts: undefined }],
			["an entry that is not an object", { ...good(), entries: ["x"] }],
			["an unknown action", withEntry({ action: "delete" })],
			["a set entry without a target", withEntry({ target: null })],
			["a set entry with a bad target", withEntry({ target: "198.51.100.999" })],
			["a set entry with a bad MAC", withEntry({ mac: "nope" })],
			["a conflict entry marked set", withEntry({ reason: "conflict" })],
			["a set entry with a skip reason", withEntry({ reason: "no-section" })],
			["a set entry carrying conflictsWith", withEntry({ conflictsWith: [mac(9)] })],
			["fixedKnown missing", { ...good(), fixedKnown: undefined }],
			["fixedKnown a string", { ...good(), fixedKnown: "yes" }],
			["a network address (x.x.x.0)", withEntry({ target: T(0) })],
			["a broadcast address (x.x.x.255)", withEntry({ target: T(255) })],
			["0.0.0.0", withEntry({ target: "0.0.0.0" })],
			["255.255.255.255", withEntry({ target: "255.255.255.255" })],
			["a loopback target", withEntry({ target: "127.0.0.1" })],
			["a target in the 0.0.0.0/8 block", withEntry({ target: "0.0.0.1" })],
			["a multicast target", withEntry({ target: "224.0.0.5" })],
			["a reserved-block target", withEntry({ target: "255.255.255.254" })],
			[
				"a target held by a skipped entry whose ip has a space",
				withTwo({ action: "skip", reason: "no-section", target: null, ip: ` ${T(45)}` })
			],
			[
				"a target held by a skipped entry whose ip has a leading zero",
				withTwo({ action: "skip", reason: "no-section", target: null, ip: "198.51.100.045" })
			],
			[
				"a target held by a skipped entry whose current has a space",
				withTwo({ action: "skip", reason: "no-section", target: null, current: ` ${T(45)}` })
			],
			["a set entry whose target is its own current", withEntry({ current: T(45) })],
			["two set entries with the same MAC in different case", withTwo({ mac: mac(1).toUpperCase() })],
			["two set entries with the same target", withTwo({ target: T(45) })],
			["a target equal to another entry's current", withTwo({ current: T(45) }, {})],
			["a target equal to another entry's live ip", withTwo({ ip: T(45) }, {})],
			["a target held by a skipped entry", withTwo({ action: "skip", reason: "no-section", target: null, ip: T(45) })],
			["an after that names an unknown MAC", withEntry({ after: [mac(9)] })],
			["an after that names the entry itself", withEntry({ after: [mac(1)] })],
			["an after that is not an array", withEntry({ after: "x" })],
			["an after that names a skipped entry", withTwo({ action: "skip", reason: "no-section", target: null }, { after: [mac(2)] })],
			["an after cycle", withTwo({ after: [mac(1)] }, { after: [mac(2)] })]
		])("refuses a plan that has %s", async (_label, plan) => {
			const { unifi, fetch } = await open({ put: [OK_PUT] });
			await expect(unifi.devices.ip.apply(plan)).rejects.toMatchObject({ code: "VALIDATION_PLAN_INVALID" });
			await expect(unifi.devices.ip.apply(plan, { dryRun: true })).rejects.toMatchObject({ code: "VALIDATION_PLAN_INVALID" });
			expect(writeCalls(fetch)).toHaveLength(0);
			await unifi.slothlet.shutdown();
		});

		test.each([
			["a leading zero", "198.51.100.045"],
			["a space", " 198.51.100.45"]
		])("repairs a target with %s and sends the canonical address", async (_label, target) => {
			const { unifi, fetch } = await open({ devices: [device(1, "R05 a")], records: [record(1)], put: [OK_PUT] });
			const result = await unifi.devices.ip.apply(withEntry({ target }));
			expect(result).toMatchObject({ ok: true, applied: 1 });
			expect(bodyOf(putCalls(fetch)[0]).fixed_ip).toBe(T(45));
			await unifi.slothlet.shutdown();
		});

		test("an ordered move passes validation: the holder is a set entry the target waits on", async () => {
			const { unifi } = await open({ devices: [device(1, "R05 a"), device(2, "R06 b")], records: [record(1), record(2)], put: [OK_PUT] });
			const plan = withTwo({ ip: T(45) }, { after: [mac(2)] });
			const result = await unifi.devices.ip.apply(plan, { dryRun: true });
			expect(result.requests).toHaveLength(2);
			await unifi.slothlet.shutdown();
		});

		test.each([
			["a string", "2"],
			["zero", 0],
			["over the limit", 51],
			["a fraction", 1.5]
		])("refuses a batchSize that is %s", async (_label, batchSize) => {
			const { unifi } = await open({ put: [OK_PUT] });
			await expect(unifi.devices.ip.apply(good(), { batchSize })).rejects.toMatchObject({ code: "VALIDATION_PLAN_OPTIONS" });
			await unifi.slothlet.shutdown();
		});

		test("a non-object options value and a non-boolean continueOnError are refused", async () => {
			const { unifi } = await open();
			await expect(unifi.devices.ip.apply(good(), { continueOnError: "yes" })).rejects.toMatchObject({ code: "VALIDATION_PLAN_OPTIONS" });
			await expect(unifi.devices.ip.apply(good(), [])).rejects.toMatchObject({ code: "VALIDATION_PLAN_OPTIONS" });
			await unifi.slothlet.shutdown();
		});
	});
});
