/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/devices-ip-apply-first-read-list.test.vitest.mjs
 *	@Date: 2026-12-10T10:00:00-08:00 (1796925600)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-10T10:00:00-08:00 (1796925600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview `devices.ip.apply` refuses a first `rest/user` read whose 2xx body is not a real list, before it writes anything
 * (CLDMV/lib-unifi#52). A string body used to iterate as characters and a `null` body used to unwrap to `[]`, so both read as "no
 * reservations" and the target-reserved check ran against nothing. A real empty list is still "no reservations". The plan and the other
 * leaves that read `rest/user` are characterized as unchanged. Hand-written rows, documentation MACs (RFC 7042) and documentation
 * addresses (RFC 5737) only.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const T = (n) => `198.51.100.${n}`;
const RULES = {
	sections: [
		{ id: "room", pattern: "\\bR(?<n>\\d{2})\\b", flags: "i", second: "n", ip: { third: 100, fourth: "second", fourthOffset: 40 } }
	],
	ip: { prefix: "198.51" }
};
const NETWORK = { type: "static", netmask: "255.255.255.0", gateway: T(1), dns1: T(2) };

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
const staticDevice = (n, name, ip) => device(n, name, { ip, config_network: { ...NETWORK, ip } });
// Another MAC's reservation on the address device 144 is planned onto (R05 -> .45); it shows up after the plan was made.
const holder = { _id: "u1a2b3c4d5e6f7a8b9c0d1ff", mac: mac(200), name: "doc-holder", fixed_ip: T(45), use_fixedip: true };
const client = { _id: "u1a2b3c4d5e6f7a8b9c0d190", mac: mac(144), name: "doc-client" };
const ok = { meta: { rc: "ok" }, data: [] };
const putCalls = (fetch) => fetch.calls.filter((call) => call.method === "PUT");
const writes = (fetch) => fetch.calls.filter((call) => call.method !== "GET" && !/\/login$/.test(call.pathname));
const userReads = (fetch) => fetch.calls.filter((call) => call.method === "GET" && /\/rest\/user$/.test(call.pathname));

async function open({ devices, records, sta = [], putPath = /\/rest\/user\/[^/]+$/ }) {
	const users = { path: /\/rest\/user$/, body: { meta: { rc: "ok" }, data: records } };
	const fetch = mockFetch([
		{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: devices } },
		users,
		{ path: /\/stat\/sta$/, body: { meta: { rc: "ok" }, data: sta } },
		{ method: "PUT", path: putPath, body: ok },
		...legacyRoutes({ devices: false, userRecords: false, sta: false })
	]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	return { unifi, fetch, users };
}

const MODES = {
	"client-reservation": {
		options: {},
		// The client also shows in stat/sta, so its id still resolves when a test swaps rest/user for an empty list.
		setup: () => ({ devices: [device(144, "R05 a")], records: [client], sta: [{ _id: client._id, mac: client.mac, ip: "192.0.2.144" }] })
	},
	"device-config": {
		options: { write: "device-config" },
		setup: () => ({
			devices: [staticDevice(144, "R05 a", "192.0.2.144")],
			records: [],
			putPath: /\/rest\/device\/[^/]+$/
		})
	}
};

// Every 2xx body that is not a real list. The string and `null` ones are the two that used to read as "no reservations".
const BAD = {
	"a string body": '"not a list"',
	"a null body": "null",
	"a number body": "5",
	"an empty object": {},
	"an envelope with no data": { meta: { rc: "ok" } },
	"an envelope with null data": { meta: { rc: "ok" }, data: null },
	"an envelope with a string for data": { meta: { rc: "ok" }, data: "not a list" },
	"an envelope with an object for data": { meta: { rc: "ok" }, data: {} }
};

const REFUSAL = {
	name: "TransportError",
	code: "TRANSPORT_BODY_UNPARSEABLE",
	message: "the records read answered with something that is not a list"
};

describe.each(Object.entries(MODES))("devices.ip.apply %s: the first rest/user read is not a list", (_modeName, mode) => {
	test("a real list that holds the target for another MAC is stale (target-reserved) and writes nothing", async () => {
		const { unifi, fetch, users } = await open(mode.setup());
		const plan = await unifi.devices.ip.plan(RULES);
		users.body = { meta: { rc: "ok" }, data: [client, holder] };
		const result = await unifi.devices.ip.apply(plan, mode.options);
		expect(writes(fetch)).toHaveLength(0);
		expect(result.results[0]).toMatchObject({ status: "stale", reason: "target-reserved" });
		await unifi.slothlet.shutdown();
	});

	describe.each(Object.entries(BAD))("%s", (_label, body) => {
		test.each([
			["apply", {}],
			["continueOnError", { continueOnError: true }],
			["dry run", { dryRun: true }]
		])("%s refuses with TRANSPORT_BODY_UNPARSEABLE and sends nothing", async (_name, extra) => {
			const { unifi, fetch, users } = await open(mode.setup());
			const plan = await unifi.devices.ip.plan(RULES);
			expect(plan.entries.find((entry) => entry.mac === mac(144))).toMatchObject({ target: T(45), action: "set" });
			users.body = body;
			const reads = userReads(fetch).length;
			const callsBefore = fetch.calls.length;
			await expect(unifi.devices.ip.apply(plan, { ...mode.options, ...extra })).rejects.toMatchObject(REFUSAL);
			expect(userReads(fetch)).toHaveLength(reads + 1);
			expect(writes(fetch)).toHaveLength(0);
			expect(fetch.calls.length).toBeGreaterThanOrEqual(callsBefore);
			await unifi.slothlet.shutdown();
		});
	});

	describe.each([
		["a bare empty array", "[]"],
		["an envelope with an empty data array", { meta: { rc: "ok" }, data: [] }]
	])("%s is a real empty list", (_label, body) => {
		test("reads as no reservations and the write goes out", async () => {
			const setup = mode.setup();
			const { unifi, fetch, users } = await open(setup);
			const plan = await unifi.devices.ip.plan(RULES);
			users.body = body;
			const result = await unifi.devices.ip.apply(plan, mode.options);
			expect(putCalls(fetch)).toHaveLength(1);
			expect(result).toMatchObject({ ok: true, applied: 1, failed: 0, stale: 0 });
			expect(result.readError).toBeUndefined();
			await unifi.slothlet.shutdown();
		});
	});
});

describe("devices.ip.apply: a later read that is not a list keeps the landed writes", () => {
	test("a null body on the re-read before step 2 is a readError, not a refusal", async () => {
		let users;
		const fetch = mockFetch([
			{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: [device(144, "R05 a"), device(145, "R06 b", { ip: T(45) })] } },
			(users = {
				path: /\/rest\/user$/,
				body: {
					meta: { rc: "ok" },
					data: [
						{ _id: "u1a2b3c4d5e6f7a8b9c0d190", mac: mac(144) },
						{ _id: "u1a2b3c4d5e6f7a8b9c0d191", mac: mac(145) }
					]
				}
			}),
			{ path: /\/stat\/sta$/, body: ok },
			{
				method: "PUT",
				path: /\/rest\/user\/[^/]+$/,
				body: ok,
				match: () => {
					users.body = "null";
					return true;
				}
			},
			...legacyRoutes({ devices: false, userRecords: false, sta: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const plan = await unifi.devices.ip.plan(RULES);
		const result = await unifi.devices.ip.apply(plan);
		expect(putCalls(fetch)).toHaveLength(1);
		expect(result).toMatchObject({ ok: false, applied: 1, notAttempted: 1, batches: 1 });
		expect(result.readError).toMatchObject({
			name: "TransportError",
			code: "TRANSPORT_BODY_UNPARSEABLE",
			message: "the records re-read answered with something that is not a list"
		});
		await unifi.slothlet.shutdown();
	});
});

describe("the other readers of rest/user see what they saw before", () => {
	const rows = { devices: [device(91, "R05 lobby")], records: [] };

	test.each([
		["null", "null", true],
		["a string", '"not a list"', false],
		["an empty object", {}, false],
		["an envelope with null data", { meta: { rc: "ok" }, data: null }, false]
	])("devices.ip.plan on %s body: fixedKnown %s", async (_label, body, fixedKnown) => {
		const { unifi, users, fetch } = await open(rows);
		users.body = body;
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan.fixedKnown).toBe(fixedKnown);
		expect(writes(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("clients.fixed.ip.set still reads a null rest/user body as no records", async () => {
		const { unifi, users } = await open({
			devices: [],
			records: []
		});
		users.body = "null";
		await expect(unifi.clients.fixed.ip.set(mac(144), T(45), { dryRun: true })).rejects.toMatchObject({ status: 404 });
		await unifi.slothlet.shutdown();
	});
});
