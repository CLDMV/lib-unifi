/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/walk-review-r2.test.vitest.mjs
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
 * @fileoverview The review round on lib-unifi#33 stages 5 and 6: lane choice for id-bearing operations (no lane named by the probe means no
 * request; a re-login does not lose the lane the ids came from), the probe's per-collection verdict, official-first list reads when the
 * version is unknown, the cache and log of a confined walk, the status of a refused single-row walk, bounded attempt records, terminal
 * errors never falling through to the legacy lane, write state after a 5xx, the error identity leaves have always carried, and a
 * `capabilities()` report that is a copy.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { buildOperations } from "../src/lib/operations.mjs";
import { lanesForOp } from "../src/lib/lanes.mjs";
import { walk, KEPT_ATTEMPTS } from "../src/lib/walk.mjs";
import { ApiError, TlsPinError } from "../src/lib/errors.mjs";
import { rowCache, walkLog } from "../src/lib/session.mjs";
import { officialRoutes, legacyRoutes, mockFetch, CONTROLLER, LEGACY_ROOT, OFFICIAL_ROOT, SITE_ID } from "./helpers/routes.mjs";

const BOTH_CREDS = { apiKey: "doc-api-key", legacy: { username: "digby", password: "doc-password" } };
const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const SITE = `${OFFICIAL_ROOT}/sites/${SITE_ID}`;
const PROBLEM = { statusCode: 404, statusName: "NOT_FOUND", code: "api.not-found", message: "gone" };
const OFFICIAL_NETWORK = "66666666-7777-4888-8999-000000000000";
const LEGACY_NETWORK = "66666666777748888999000000000000";

/** A switch the tests flip; a route that reads it answers with its status only while it is on. */
function gate(initial = false) {
	const state = { on: initial };
	const route = (path, status, method = "GET", body = PROBLEM) => ({ method, path, status, body, match: () => state.on });
	return { state, route };
}

const loginPosts = (fetch) => fetch.calls.filter((c) => c.method === "POST" && c.pathname === "/api/auth/login").length;
const legacyCalls = (fetch, from = 0) => fetch.calls.slice(from).filter((c) => c.pathname.startsWith("/proxy/network/api/"));
const officialCalls = (fetch, from = 0) => fetch.calls.slice(from).filter((c) => c.pathname.startsWith(OFFICIAL_ROOT));
const puts = (fetch) => fetch.calls.filter((c) => c.method === "PUT");

// ----- hand-written rows for the unit cases -----

const ANY = { min: null, max: null };
const mk = (id, over = {}) => {
	const [opAndLane] = id.split(":");
	const [op, lane] = opAndLane.split("@");
	return {
		id,
		op,
		lane,
		family: "f",
		derived: false,
		kind: "read",
		method: "GET",
		path: "api/s/{site}/stat/x",
		prefix: lane === "official" ? "official-site" : "session",
		surface: "any",
		network: ANY,
		os: null,
		forms: [],
		batch: false,
		empty: "conclusive",
		ready: true,
		blockedBy: null,
		...over
	};
};
const OFF = mk("x.list@official:new", { family: "x", network: { min: "9.0", max: null }, path: "x" });
const LEG = mk("x.list@legacy:any", { family: "a" });
const fail = (row, status) => Object.assign(new ApiError(status, null, `answered ${status}`), { route: row.id });
const sendOf = (script) => async (row) => {
	const value = script[row.id];
	if (value instanceof Error) throw value;
	return value;
};
const memoryLog = () => {
	const records = new Map();
	return { set: (site, op, record) => records.set(`${site}|${op}`, record), get: (site, op) => records.get(`${site}|${op}`) ?? null };
};
const UNKNOWN = { surface: null, network: { version: null }, os: { version: null } };
const walkOptions = (send, extra = {}) => ({
	table: [OFF, LEG],
	controller: UNKNOWN,
	siteKey: "default",
	epoch: "e1",
	send,
	log: memoryLog(),
	...extra
});

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
});

describe("lanesForOp follows the probe's verdict for the collection", () => {
	const report = (over) => ({
		official: true,
		endpointVersion: "unifi_os_v2",
		networks: "official",
		clients: "official",
		devices: "official",
		...over
	});

	test.each([
		["official", { official: true, legacy: true }],
		["legacy", { official: false, legacy: true }],
		["none", { official: false, legacy: false }]
	])("networks.list with the verdict %s", (verdict, lanes) => {
		expect(lanesForOp(report({ networks: verdict }), "networks.list")).toEqual(lanes);
		expect(lanesForOp(report({ networks: verdict }), "networks.update")).toEqual(lanes);
	});

	test("clients.list is strict, clients.get and devices only need a legacy login", () => {
		expect(lanesForOp(report({ clients: "none" }), "clients.list")).toEqual({ official: false, legacy: false });
		expect(lanesForOp(report({ clients: "none" }), "clients.get")).toEqual({ official: false, legacy: true });
		expect(lanesForOp(report({ devices: "none" }), "devices.list")).toEqual({ official: false, legacy: true });
		expect(lanesForOp(report({ devices: "none", endpointVersion: null }), "devices.get")).toEqual({ official: false, legacy: false });
	});

	test("an operation with no collection verdict follows the instance", () => {
		expect(lanesForOp(report({ networks: "none" }), "sites.list")).toEqual({ official: true, legacy: true });
		expect(lanesForOp(report({ official: false }), "switching.ports.list")).toEqual({ official: false, legacy: true });
	});
});

describe("S2: a list read stays official-first when the version is unknown or below 9.0 and the official lane is usable", () => {
	test.each([
		["unknown", UNKNOWN],
		["8.7.4", { surface: "unifi-os", network: { version: "8.7.4" }, os: { version: null } }]
	])("version %s", async (_name, controller) => {
		const usable = await walk("x.list", { ...walkOptions(null), controller, dryRun: true, officialUsable: true });
		expect(usable.row).toEqual({ id: OFF.id, reason: "range-match" });
		expect(usable.order).toEqual([OFF.id, LEG.id]);
		// Without the official lane known usable the old rule stands: the bounded row never covers an unreadable version.
		const plain = await walk("x.list", { ...walkOptions(null), controller, dryRun: true });
		expect(plain.row.id).toBe(LEG.id);
	});

	test("a covering legacy row with a narrower range still wins by specificity", async () => {
		const NARROW = mk("x.list@legacy:narrow", { family: "n", network: { min: "9.5", max: "9.9" } });
		const out = await walk("x.list", {
			...walkOptions(null),
			table: [OFF, NARROW, LEG],
			controller: { surface: "unifi-os", network: { version: "9.6.1" }, os: { version: null } },
			dryRun: true,
			officialUsable: true
		});
		expect(out.row.id).toBe(NARROW.id);
	});

	test("on an instance: with an unreadable version and a readable 8.7.4, the first request of a list read is the official one", async () => {
		for (const [label, info, sysinfo] of [
			["unknown", {}, null],
			["8.7.4", { applicationVersion: "8.7.4" }, null]
		]) {
			const fetch = mockFetch([
				{ path: `${OFFICIAL_ROOT}/info`, body: info },
				...officialRoutes({ info: false }),
				...legacyRoutes({ sysinfo })
			]);
			const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
			const report = await unifi.capabilities();
			expect(report.controller.network.version, label).toBe(label === "unknown" ? null : "8.7.4");
			expect(report.operations["networks.list"].planned.first, label).toBe("networks.list@official:networks");
			const mark = fetch.calls.length;
			await unifi.networks.list();
			expect(fetch.calls.slice(mark)[0].pathname, label).toBe(`${SITE}/networks`);
			await unifi.slothlet.shutdown();
		}
	});
});

describe("S3: a confined walk keeps its own cache entry and does not replace the unconfined record", () => {
	test("the unconfined order is not moved by a walk confined to a lane", async () => {
		const log = memoryLog();
		const base = { ...walkOptions(null), log, officialUsable: true };
		await walk("x.list", { ...base, send: sendOf({ [OFF.id]: { data: [1] } }) });
		await walk("x.list", { ...base, confine: { lane: "legacy" }, send: sendOf({ [LEG.id]: { data: [2] } }) });
		const next = await walk("x.list", { ...base, send: sendOf({ [OFF.id]: { data: [3] } }) });
		expect(next.row).toEqual({ id: OFF.id, reason: "cached" });
		expect(rowCache.get("default", "x.list", "e1").rowId).toBe(OFF.id);
		expect(rowCache.get("default", "x.list#legacy", "e1").rowId).toBe(LEG.id);
		expect(log.get("default", "x.list").confined).toBe(null);
	});

	test("a confined record stands only until an unconfined walk of the same operation replaces it", async () => {
		const log = memoryLog();
		const base = { ...walkOptions(null), log, officialUsable: true };
		await walk("x.list", { ...base, confine: { lane: "legacy" }, send: sendOf({ [LEG.id]: { data: [2] } }) });
		expect(log.get("default", "x.list").confined).toBe("legacy");
		await walk("x.list", { ...base, send: sendOf({ [OFF.id]: { data: [1] } }) });
		expect(log.get("default", "x.list")).toMatchObject({ row: OFF.id, confined: null });
	});

	test("on an instance: devices.get does not change what devices.list answers", async () => {
		const { state, route } = gate();
		const make = async () => {
			const fetch = mockFetch([route(`${SITE}/devices`, 500), ...officialRoutes(), ...legacyRoutes()]);
			const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
			await unifi.capabilities();
			return unifi;
		};
		state.on = true;
		const alone = await make();
		const aloneRows = await alone.devices.list();
		await alone.slothlet.shutdown();
		const both = await make();
		await both.devices.get("b1a2b3c4d5e6f7a8b9c0d1e2");
		const afterGet = await both.devices.list();
		expect(Object.keys(afterGet[0]).sort()).toEqual(Object.keys(aloneRows[0]).sort());
		await both.slothlet.shutdown();
	});
});

describe("S4: a walk whose every attempt was refused is unavailable, whatever the caller got", () => {
	test("a lone row answering 404 is rethrown as its ApiError and recorded unavailable", async () => {
		const log = memoryLog();
		await expect(
			walk("x.list", { ...walkOptions(null), table: [LEG], log, send: sendOf({ [LEG.id]: fail(LEG, 404) }) })
		).rejects.toBeInstanceOf(ApiError);
		const entry = (
			await buildOperations(
				{ official: false, endpointVersion: "x", controller: UNKNOWN },
				{ table: [LEG], log, migrated: new Set(["x.list"]) }
			)
		)["x.list"];
		expect(entry.status).toBe("unavailable");
		expect(entry.error).toMatchObject({ code: "API_ERROR", status: 404 });
	});

	test("a lone row stopped by a terminal error stays error", async () => {
		const log = memoryLog();
		await expect(
			walk("x.list", { ...walkOptions(null), table: [LEG], log, send: sendOf({ [LEG.id]: fail(LEG, 500) }) })
		).rejects.toBeInstanceOf(ApiError);
		expect(log.get("default", "x.list").status).toBe("error");
	});

	test("a refusal followed by a terminal error is an error, not unavailable", async () => {
		const log = memoryLog();
		await expect(
			walk("x.list", {
				...walkOptions(null),
				log,
				officialUsable: true,
				send: sendOf({ [OFF.id]: fail(OFF, 404), [LEG.id]: fail(LEG, 500) })
			})
		).rejects.toBeInstanceOf(ApiError);
		expect(log.get("default", "x.list").status).toBe("error");
	});
});

describe("N3: not-migrated operations and the plan of a confined operation", () => {
	test("an operation that does not go through the walk is not-migrated, not untried", async () => {
		const out = await buildOperations(
			{ official: true, endpointVersion: "x", controller: UNKNOWN },
			{ table: [OFF, LEG], log: memoryLog(), migrated: new Set() }
		);
		expect(out["x.list"].status).toBe("not-migrated");
		const real = await buildOperations({ official: true, endpointVersion: "unifi_os_v2", controller: UNKNOWN }, { log: memoryLog() });
		// Every official-only operation is on the walk now; `info`, the probe's own read, is the one that is not.
		expect(real.info.status).toBe("not-migrated");
		expect(real["wlans.list"].status).toBe("untried");
		expect(real["radius.users.list"].status).toBe("untried");
		expect(real["networks.list"].status).toBe("untried");
	});

	test("the plan of a confined operation follows the confinement", async () => {
		const out = await buildOperations(
			{ official: true, endpointVersion: "x", controller: UNKNOWN },
			{ table: [OFF, LEG], log: memoryLog(), migrated: new Set(["x.list"]), confine: () => ({ lane: "legacy" }) }
		);
		expect(out["x.list"].planned.first).toBe(LEG.id);
		expect(out["x.list"].skipped).toContainEqual({ row: OFF.id, why: "lane-confined" });
	});

	test("capabilities() plans networks.update on the lane its ids came from", async () => {
		const { state, route } = gate();
		const fetch = mockFetch([route(`${SITE}/networks`, 404), ...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		state.on = true;
		await unifi.networks.list();
		const { operations } = await unifi.capabilities();
		expect(operations["networks.update"].planned.first).toBe("networks.update@legacy:rest-networkconf-id");
		expect(operations["networks.get"].planned.first).toBe("networks.get@legacy:rest-networkconf-id");
		await unifi.slothlet.shutdown();
	});
});

describe("N4: attempt records are bounded", () => {
	test("a batch of many requests keeps the last attempts in the log and the cache, and the count in the log", async () => {
		const BATCH = mk("b.create@legacy:batch", { kind: "create", method: "POST", batch: true, family: "b" });
		const log = memoryLog();
		const size = 50;
		await walk("b.create", {
			...walkOptions(null),
			table: [BATCH],
			log,
			batch: { size },
			send: sendOf({ [BATCH.id]: { meta: { rc: "ok" }, data: [] } })
		});
		const record = log.get("default", "b.create");
		expect(record.attempts).toHaveLength(KEPT_ATTEMPTS);
		expect(record.attemptCount).toBe(size);
		expect(rowCache.get("default", "b.create", "e1").attempts.length).toBeLessThanOrEqual(KEPT_ATTEMPTS);
		const out = await buildOperations(
			{ official: false, endpointVersion: "x", controller: UNKNOWN },
			{ table: [BATCH], log, migrated: new Set(["b.create"]) }
		);
		expect(out["b.create"].attempts).toHaveLength(KEPT_ATTEMPTS);
		expect(out["b.create"].attemptCount).toBe(size);
	});
});

describe("M1: a probe verdict of none names no lane, and no request goes out", () => {
	/** An instance whose official collections and legacy network list failed at probe time. */
	async function noLaneInstance(legacyStatus) {
		const fetch = mockFetch([
			{ path: `${SITE}/networks`, status: 403, body: PROBLEM },
			{ path: `${SITE}/clients`, status: 403, body: PROBLEM },
			{
				path: `${LEGACY_ROOT}/s/default/rest/networkconf`,
				status: legacyStatus,
				body: { meta: { rc: "error", msg: "api.err.NoPermission" } }
			},
			...officialRoutes(),
			...legacyRoutes()
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		const report = await unifi.capabilities();
		expect(report.networks).toBe("none");
		return { unifi, fetch, mark: fetch.calls.length };
	}

	test.each([
		["an official 403 and a legacy 403", 403],
		["an official 403 and a legacy 500", 500]
	])("%s at probe", async (_name, legacyStatus) => {
		const { unifi, fetch, mark } = await noLaneInstance(legacyStatus);
		await expect(unifi.networks.update(OFFICIAL_NETWORK, { dns: ["192.0.2.53"] })).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE",
			capability: "networks"
		});
		await expect(unifi.networks.update(OFFICIAL_NETWORK, { dns: ["192.0.2.53"] }, { dryRun: true })).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE"
		});
		await expect(unifi.networks.get(OFFICIAL_NETWORK)).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "networks" });
		await expect(unifi.networks.list()).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "networks" });
		expect(fetch.calls.slice(mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("clients.get with a none verdict and no legacy login sends nothing either", async () => {
		const fetch = mockFetch([{ path: `${SITE}/clients`, status: 403, body: PROBLEM }, ...officialRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
		expect((await unifi.capabilities()).clients).toBe("none");
		const mark = fetch.calls.length;
		await expect(unifi.clients.get("a1b2c3d4-1111-4222-8333-444455556666")).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE",
			capability: "clients"
		});
		expect(fetch.calls.slice(mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});

describe("M2: a re-login does not lose the lane the ids came from", () => {
	test("call-time fallback: ids listed from the legacy lane are written on the legacy lane after a 401 re-login", async () => {
		const { state, route } = gate();
		const unauthorized = { armed: false, used: false };
		const fetch = mockFetch([
			route(`${SITE}/networks`, 404),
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
		expect((await unifi.capabilities()).networks).toBe("official");
		state.on = true;
		const listed = await unifi.networks.list();
		expect(listed).toHaveLength(2);
		// A 401 on the next legacy call: the closure logs in again and the row cache of the old session is no longer trusted.
		const loginsBefore = loginPosts(fetch);
		unauthorized.armed = true;
		await unifi.switching.ports.list();
		expect(loginPosts(fetch)).toBe(loginsBefore + 1);
		await unifi.networks.update(LEGACY_NETWORK, { dns: ["192.0.2.53"] });
		expect(puts(fetch)).toHaveLength(1);
		expect(puts(fetch)[0].pathname).toBe(`${LEGACY_ROOT}/s/default/rest/networkconf/${LEGACY_NETWORK}`);
		await unifi.slothlet.shutdown();
	});

	test("probe-time official 500: the list answers legacy, and after a re-login the write goes to the legacy route", async () => {
		const probing = gate(true);
		const unauthorized = { armed: false, used: false };
		const fetch = mockFetch([
			probing.route(`${SITE}/networks`, 500),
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
		expect((await unifi.capabilities()).networks).toBe("legacy");
		probing.state.on = false;
		const mark = fetch.calls.length;
		const listed = await unifi.networks.list();
		expect(listed[0]).toHaveProperty("id", "11111111222243338444555555555555");
		unauthorized.armed = true;
		await unifi.switching.ports.list();
		await unifi.networks.update(LEGACY_NETWORK, { dns: ["192.0.2.53"] });
		expect(officialCalls(fetch, mark).filter((c) => c.pathname.includes("/networks"))).toEqual([]);
		expect(puts(fetch).map((c) => c.pathname)).toEqual([`${LEGACY_ROOT}/s/default/rest/networkconf/${LEGACY_NETWORK}`]);
		await unifi.slothlet.shutdown();
	});

	test("an official id after a re-login still goes to the official route", async () => {
		const unauthorized = { armed: false, used: false };
		const fetch = mockFetch([
			{
				path: `${LEGACY_ROOT}/s/default/rest/user`,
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
		unauthorized.armed = true;
		await unifi.clients.list({ active: false });
		await unifi.networks.update(OFFICIAL_NETWORK, { dns: ["192.0.2.53"] });
		expect(puts(fetch).map((c) => c.pathname)).toEqual([`${SITE}/networks/${OFFICIAL_NETWORK}`]);
		await unifi.slothlet.shutdown();
	});
});

describe("S1: the probe's per-collection verdict decides the lane the walk starts from", () => {
	test.each([
		["403", 403],
		["500", 500]
	])("official collections at %s at probe, legacy working: list reads answer from legacy", async (_name, status) => {
		const { state, route } = gate(true);
		const fetch = mockFetch([
			route(`${SITE}/networks`, status),
			route(`${SITE}/clients`, status),
			route(`${SITE}/devices`, status),
			...officialRoutes(),
			...legacyRoutes()
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		const report = await unifi.capabilities();
		expect(report.official).toBe(true);
		expect([report.networks, report.clients, report.devices]).toEqual(["legacy", "legacy", "none"]);
		state.on = false;
		const mark = fetch.calls.length;
		expect(await unifi.networks.list()).toHaveLength(2);
		expect((await unifi.clients.list())[0]).toMatchObject({ mac: "00:00:5e:00:53:01" });
		expect((await unifi.devices.list())[0]).toMatchObject({ _id: "b1a2b3c4d5e6f7a8b9c0d1e2" });
		// Not one request went to the official collections: the probe had found them unusable.
		expect(officialCalls(fetch, mark).filter((c) => /\/(networks|clients|devices)$/.test(c.pathname))).toEqual([]);
		const { operations } = await unifi.capabilities();
		expect(operations["networks.list"]).toMatchObject({ status: "answered", row: "networks.list@legacy:rest-networkconf" });
		expect(operations["networks.list"].skipped).toContainEqual({ row: "networks.list@official:networks", why: "lane-unavailable" });
		await unifi.slothlet.shutdown();
	});

	test("when the probe called the collection official, the per-call walk still falls back to legacy on a 404", async () => {
		const { state, route } = gate();
		const fetch = mockFetch([route(`${SITE}/networks`, 404), ...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		state.on = true;
		expect(await unifi.networks.list()).toHaveLength(2);
		expect((await unifi.capabilities()).operations["networks.list"]).toMatchObject({ reason: "fallback" });
		await unifi.slothlet.shutdown();
	});
});

describe("S5: a terminal error on a walked list never falls through to the legacy lane", () => {
	const lists = [
		["networks.list", `${SITE}/networks`, (u) => u.networks.list(), /\/networks$/],
		["clients.list", `${SITE}/clients`, (u) => u.clients.list(), /\/clients$/],
		["devices.list", `${SITE}/devices`, (u) => u.devices.list(), /\/devices$/],
		["sites.list", `${OFFICIAL_ROOT}/sites`, (u) => u.sites.list(), /\/sites$/]
	];
	const failures = [
		["a 403", { kind: "status", status: 403 }, { name: "ApiError", status: 403 }],
		["a 500", { kind: "status", status: 500 }, { name: "ApiError", status: 500 }],
		[
			"a timeout",
			{ kind: "reject", make: () => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }) },
			{ name: "TransportError" }
		],
		[
			"a pin error",
			{ kind: "reject", make: () => new TlsPinError("TLS_PIN_MISMATCH", "the presented key does not match a pin") },
			{ name: "TlsPinError" }
		]
	];

	for (const [op, path, call, pathRe] of lists) {
		test.each(failures)(`${op}: %s stops on the official row with legacy available`, async (_name, failure, expected) => {
			const state = { on: false };
			const base = mockFetch([
				...(failure.kind === "status" ? [{ path, status: failure.status, body: PROBLEM, match: () => state.on }] : []),
				...officialRoutes(),
				...legacyRoutes()
			]);
			const fetch = async (url, init) => {
				if (
					state.on &&
					failure.kind === "reject" &&
					new URL(String(url)).pathname.match(pathRe) &&
					new URL(String(url)).pathname.startsWith(OFFICIAL_ROOT)
				) {
					throw failure.make();
				}
				return base(url, init);
			};
			fetch.calls = base.calls;
			const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
			await unifi.capabilities();
			state.on = true;
			const mark = base.calls.length;
			await expect(call(unifi)).rejects.toMatchObject(expected);
			expect(legacyCalls({ calls: base.calls }, mark)).toEqual([]);
			await unifi.slothlet.shutdown();
		});
	}
});

describe("S5: a 5xx on a walked write is write state unknown with exactly one PUT", () => {
	test("networks.update, official lane", async () => {
		const { state, route } = gate();
		const fetch = mockFetch([route(new RegExp(`${SITE}/networks/[^/]+$`), 500, "PUT"), ...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		state.on = true;
		await expect(unifi.networks.update(OFFICIAL_NETWORK, { dns: ["192.0.2.53"] })).rejects.toMatchObject({
			status: 500,
			writeState: "unknown"
		});
		expect(puts(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("networks.update, legacy lane", async () => {
		const fetch = mockFetch([
			{ method: "PUT", path: /\/rest\/networkconf\/[^/]+$/, status: 500, body: { meta: { rc: "error", msg: "api.err.Server" } } },
			...legacyRoutes()
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await expect(unifi.networks.update(LEGACY_NETWORK, { dns: ["192.0.2.53"] })).rejects.toMatchObject({
			status: 500,
			writeState: "unknown"
		});
		expect(puts(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("devices.config.update (the write behind devices.ip.set)", async () => {
		const MAC = "00:00:5e:00:53:31";
		const ID = "d1a2b3c4d5e6f7a8b9c0d131";
		const device = {
			_id: ID,
			mac: MAC,
			ip: "192.0.2.10",
			name: "doc-switch",
			type: "usw",
			model: "US8",
			adopted: true,
			state: 1,
			config_network: { type: "static", ip: "192.0.2.10", netmask: "255.255.255.0", gateway: "192.0.2.1", dns1: "192.0.2.2" }
		};
		const fetch = mockFetch([
			{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: [device] } },
			{ method: "PUT", path: /\/rest\/device\/[^/]+$/, status: 500, body: { meta: { rc: "error", msg: "api.err.Server" } } },
			...legacyRoutes({ devices: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50")).rejects.toMatchObject({ status: 500, writeState: "unknown" });
		expect(puts(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});
});

describe("N1: an exhausted walk keeps the leaf's error identity", () => {
	test("capability names the collection, the operation is in its own field", async () => {
		const { state, route } = gate();
		const fetch = mockFetch([
			route(`${SITE}/networks`, 404),
			route(`${LEGACY_ROOT}/s/default/rest/networkconf`, 404),
			...officialRoutes(),
			...legacyRoutes()
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		state.on = true;
		const error = await unifi.networks.list().catch((e) => e);
		expect(error).toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "networks", operation: "networks.list" });
		expect(error.attempts).toHaveLength(2);
		await unifi.slothlet.shutdown();
	});
});

describe("N5: capabilities() returns a copy", () => {
	test("what a caller does to the report never reaches the probe the routing reads", async () => {
		const unifi = await createUnifi({
			baseUrl: CONTROLLER,
			fetch: mockFetch([...officialRoutes(), ...legacyRoutes()]),
			credentials: BOTH_CREDS
		});
		const report = await unifi.capabilities();
		report.networks = "none";
		report.official = false;
		report.controller.surface = "standalone";
		report.dns.records = "none";
		const again = await unifi.capabilities();
		expect(again).not.toBe(report);
		expect(again.networks).toBe("official");
		expect(again.controller.surface).toBe("unifi-os");
		expect(await unifi.networks.list()).toHaveLength(2);
		await unifi.slothlet.shutdown();
	});
});
