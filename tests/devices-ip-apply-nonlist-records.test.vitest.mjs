/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/devices-ip-apply-nonlist-records.test.vitest.mjs
 *	@Date: 2026-12-10T09:00:00-08:00 (1796922000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-10T09:00:00-08:00 (1796922000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview `devices.ip.apply` and `devices.ip.plan` when `rest/user` answers 2xx with a body that is not a list (CLDMV/lib-unifi#50).
 * The records are re-read before each step. A bad body on the first read, before any write, still rejects and writes nothing; a bad body on a
 * later read, after writes have landed, is a read failure (`readError`) and the results of those writes are kept. The plan reads a bad body as
 * a controller that cannot say what is reserved. Hand-written rows, documentation MACs (RFC 7042) and documentation addresses (RFC 5737) only.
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
const record = (n) => ({ _id: `u1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`, mac: mac(n), name: `doc-client-${n}` });

const ok = { meta: { rc: "ok" }, data: [] };
const putCalls = (fetch) => fetch.calls.filter((call) => call.method === "PUT");
const userReads = (fetch) => fetch.calls.filter((call) => call.method === "GET" && /\/rest\/user$/.test(call.pathname));

/**
 * A legacy controller. `users` is the `rest/user` route: a test swaps its `body` to change what the next read answers.
 * `onPut` runs when a reservation write arrives, before it is answered.
 */
async function open({ devices, records, onPut = () => {}, putPath = /\/rest\/user\/[^/]+$/ }) {
	const users = { path: /\/rest\/user$/, body: { meta: { rc: "ok" }, data: records } };
	const fetch = mockFetch([
		{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: devices } },
		users,
		{ path: /\/stat\/sta$/, body: ok },
		{
			method: "PUT",
			path: putPath,
			body: ok,
			match: () => {
				onPut();
				return true;
			}
		},
		...legacyRoutes({ devices: false, userRecords: false, sta: false })
	]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	return { unifi, fetch, users };
}

// 145 holds the address 144 is planned onto, so 145 moves first (step 0) and 144 waits on it (step 1): two reads of rest/user.
const chain = () => ({
	devices: [device(144, "R05 a"), device(145, "R06 b", { ip: T(45) })],
	records: [record(144), record(145)]
});

describe("devices.ip.apply: rest/user answers a body that is not a list", () => {
	test("on the re-read before step 2, after step 1 wrote: no throw, step 1's result is kept, the read failure is reported", async () => {
		let users;
		const { unifi, fetch, users: route } = await open({ ...chain(), onPut: () => (users.body = {}) });
		users = route;
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan.entries.find((entry) => entry.mac === mac(144))).toMatchObject({ target: T(45), after: [mac(145)] });
		const result = await unifi.devices.ip.apply(plan);
		expect(putCalls(fetch)).toHaveLength(1);
		expect(result).toMatchObject({ ok: false, applied: 1, failed: 0, stale: 0, unknown: 0, notAttempted: 1, batches: 1 });
		expect(result.readError).toMatchObject({
			name: "TransportError",
			code: "TRANSPORT_BODY_UNPARSEABLE",
			message: "the records re-read answered with something that is not a list"
		});
		expect(result.results.find((r) => r.mac === mac(145))).toMatchObject({ status: "applied", target: T(46) });
		expect(result.results.find((r) => r.mac === mac(144))).toMatchObject({ status: "not-attempted", reason: "records-read-failed" });
		await unifi.slothlet.shutdown();
	});

	test("on the first read, before any write: still rejects and nothing is written", async () => {
		const { unifi, fetch, users } = await open(chain());
		const plan = await unifi.devices.ip.plan(RULES);
		users.body = {};
		const reads = userReads(fetch).length;
		await expect(unifi.devices.ip.apply(plan)).rejects.toMatchObject({
			name: "TransportError",
			code: "TRANSPORT_BODY_UNPARSEABLE",
			message: "the records read answered with something that is not a list"
		});
		expect(userReads(fetch)).toHaveLength(reads + 1);
		expect(putCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});

describe('devices.ip.apply { write: "device-config" }: rest/user answers a body that is not a list', () => {
	const NETWORK = { type: "static", netmask: "255.255.255.0", gateway: T(1), dns1: T(2) };
	// Static devices; 145 holds the address 144 is planned onto, so 145 moves first and 144 waits for it (two reads of rest/user).
	const staticDevice = (n, name, ip) => device(n, name, { ip, config_network: { ...NETWORK, ip } });

	test("a string body on the re-read before step 2, after step 1 wrote: one PUT, the read failure is reported", async () => {
		let users;
		const {
			unifi,
			fetch,
			users: route
		} = await open({
			devices: [staticDevice(144, "R05 a", "192.0.2.144"), staticDevice(145, "R06 b", T(45))],
			records: [record(144), record(145)],
			putPath: /\/rest\/device\/[^/]+$/,
			// A JSON string: it iterates as characters, so without the check it reads as "no reservations" and step 2 writes.
			onPut: () => (users.body = '"not a list"')
		});
		users = route;
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan.entries.find((entry) => entry.mac === mac(144))).toMatchObject({ target: T(45), after: [mac(145)] });
		const result = await unifi.devices.ip.apply(plan, { write: "device-config" });
		expect(putCalls(fetch)).toHaveLength(1);
		expect(result).toMatchObject({ ok: false, applied: 1, notAttempted: 1, batches: 1 });
		expect(result.readError).toMatchObject({ name: "TransportError", code: "TRANSPORT_BODY_UNPARSEABLE" });
		expect(result.results.find((r) => r.mac === mac(144))).toMatchObject({ status: "not-attempted", reason: "records-read-failed" });
		await unifi.slothlet.shutdown();
	});
});

describe("devices.ip.plan: rest/user answers a body that is not a list", () => {
	test("fixedKnown is false and the plan is otherwise as with a 404", async () => {
		const rows = { devices: [device(91, "R05 lobby")], records: [] };
		const bad = await open(rows);
		bad.users.body = {};
		const planBad = await bad.unifi.devices.ip.plan(RULES);
		const gone = await open(rows);
		gone.users.status = 404;
		gone.users.body = { meta: { rc: "error", msg: "api.err.NotFound" }, data: [] };
		const planGone = await gone.unifi.devices.ip.plan(RULES);
		expect(planBad.fixedKnown).toBe(false);
		expect(planBad.entries[0]).toMatchObject({ current: null, action: "set", reason: "reservation-unknown" });
		expect(planBad).toEqual(planGone);
		expect(putCalls(bad.fetch)).toHaveLength(0);
		await bad.unifi.slothlet.shutdown();
		await gone.unifi.slothlet.shutdown();
	});
});
