/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capabilities-operations.test.vitest.mjs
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
 * @fileoverview The capabilities report's `operations` block (lib-unifi#33 stage 5): one entry per walked operation with the row that
 * answered and why, the attempts, the skipped rows (not-ready, lane-unavailable, derived, pinned) and the plan for the next call; and
 * `endpointVersion` marked deprecated where callers see it. The unit cases drive `buildOperations` with hand-written rows and the real
 * walk over a fake send; the instance cases read the report of a composed instance over the mock controller.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { buildOperations, operationNames } from "../src/lib/operations.mjs";
import { walk } from "../src/lib/walk.mjs";
import { ApiError } from "../src/lib/errors.mjs";
import { ROWS } from "../src/lib/rows/table.mjs";
import { rowCache, walkLog } from "../src/lib/session.mjs";
import { officialRoutes, legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BOTH_CREDS = { apiKey: "doc-api-key", legacy: { username: "digby", password: "doc-password" } };
const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const OFFICIAL_CREDS = { apiKey: "doc-api-key" };

const ANY = { min: null, max: null };

/** A hand-written row: only what the walk and the report read. */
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
const LEG_A = mk("x.list@legacy:a", { family: "a", network: { min: "7.0", max: "9.0" } });
const LEG_B = mk("x.list@legacy:b", { family: "b", network: { min: "6.0", max: "7.0" } });
const HELD = mk("x.list@legacy:held", { family: "h", ready: false, blockedBy: "lib-unifi#38" });
const TABLE = [OFF, LEG_A, LEG_B, HELD];
const UNKNOWN = { surface: null, network: { version: null }, os: { version: null } };
const REPORT = { official: true, endpointVersion: "unifi_os_v2", controller: UNKNOWN };

/** An error from a row's own request, carrying a URL with a host in its message the way the transport's errors do. */
const fail = (row, status) =>
	Object.assign(
		new ApiError(status, null, `GET https://203.0.113.9/proxy/network/${row.path} answered ${status}`, { url: "https://203.0.113.9/x" }),
		{
			route: row.id
		}
	);

/** A fake send: `script` maps a row id to a body or an Error. */
const fakeSend = (script) => async (row) => {
	const value = script[row.id];
	if (value instanceof Error) throw value;
	return value;
};

/** A fresh in-memory walk log with the same surface as the instance's. */
function memoryLog() {
	const records = new Map();
	return { set: (site, op, record) => records.set(`${site}|${op}`, record), get: (site, op) => records.get(`${site}|${op}`) ?? null };
}

/** The hand-written operations count as migrated; the real list is `MIGRATED`. */
const MIGRATED_HERE = new Set(["x.list", "y.get"]);

const reportOf = (log, extra = {}) =>
	buildOperations(REPORT, { table: TABLE, siteKey: "default", epoch: "e1", cache: rowCache, log, migrated: MIGRATED_HERE, ...extra });

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
});

describe("operations over hand-written rows", () => {
	test("an operation nobody has called is untried, with its plan and what is skipped", async () => {
		const out = await reportOf(memoryLog());
		expect(Object.keys(out)).toEqual(["x.list"]);
		expect(out["x.list"]).toEqual({
			status: "untried",
			row: null,
			reason: null,
			after: [],
			planned: { first: OFF.id, reason: "range-match", order: [OFF.id, LEG_A.id, LEG_B.id] },
			attempts: [],
			attemptCount: 0,
			skipped: [{ row: HELD.id, why: "not-ready", blockedBy: "lib-unifi#38" }],
			error: null,
			at: null
		});
	});

	test("a lane the instance cannot use is skipped as lane-unavailable and leaves the plan on the other lane", async () => {
		const out = await buildOperations(
			{ ...REPORT, official: false },
			{
				table: TABLE,
				siteKey: "default",
				epoch: "e1",
				log: memoryLog(),
				migrated: MIGRATED_HERE
			}
		);
		expect(out["x.list"].planned.first).toBe(LEG_A.id);
		expect(out["x.list"].skipped).toContainEqual({ row: OFF.id, why: "lane-unavailable" });
	});

	test("an operation with no usable row plans nothing and says why for every row", async () => {
		const out = await buildOperations(
			{ official: false, endpointVersion: null, controller: UNKNOWN },
			{
				table: TABLE,
				log: memoryLog(),
				migrated: MIGRATED_HERE
			}
		);
		expect(out["x.list"].status).toBe("untried");
		expect(out["x.list"].planned).toEqual({ first: null, reason: "none", order: [] });
		expect(out["x.list"].skipped.map((s) => [s.row, s.why])).toEqual([
			[OFF.id, "lane-unavailable"],
			[LEG_A.id, "lane-unavailable"],
			[LEG_B.id, "lane-unavailable"],
			[HELD.id, "not-ready"]
		]);
	});

	test("a derived row is in the plan (the real call computes it), and the first row is still the direct one", async () => {
		const DERIVED = mk("y.get@legacy:from-list", { family: "y", derived: true, path: null });
		const REAL = mk("y.get@legacy:direct", { family: "y" });
		const out = await buildOperations(REPORT, { table: [REAL, DERIVED], log: memoryLog(), migrated: MIGRATED_HERE });
		expect(out["y.get"].skipped).not.toContainEqual(expect.objectContaining({ row: DERIVED.id }));
		expect(out["y.get"].planned.order).toEqual([REAL.id, DERIVED.id]);
		expect(out["y.get"].planned.first).toBe(REAL.id);
	});

	test("the cached row leads the plan with reason cached; one from another epoch does not", async () => {
		rowCache.set("default", "x.list", { rowId: LEG_B.id, epoch: "e1", reason: "fallback", attempts: [], at: "2026-12-10T00:00:00.000Z" });
		const current = await reportOf(memoryLog());
		expect(current["x.list"].planned).toEqual({ first: LEG_B.id, reason: "cached", order: [LEG_B.id, OFF.id, LEG_A.id] });
		const stale = await reportOf(memoryLog(), { epoch: "e2" });
		expect(stale["x.list"].planned.first).toBe(OFF.id);
		expect(stale["x.list"].planned.reason).not.toBe("cached");
	});

	test("an answered walk reports the row, why it was tried, the rows that did not answer before it, and every attempt", async () => {
		const log = memoryLog();
		await walk("x.list", {
			table: TABLE,
			controller: UNKNOWN,
			siteKey: "default",
			epoch: "e1",
			log,
			cache: rowCache,
			send: fakeSend({ [OFF.id]: fail(OFF, 404), [LEG_A.id]: { data: [1] } })
		});
		const entry = (await reportOf(log))["x.list"];
		expect(entry).toMatchObject({ status: "answered", row: LEG_A.id, reason: "fallback", after: [OFF.id], error: null });
		expect(entry.attempts.map((a) => [a.row, a.outcome, a.status])).toEqual([
			[OFF.id, "refused", 404],
			[LEG_A.id, "answered", 200]
		]);
		expect(entry.skipped).toEqual([{ row: HELD.id, why: "not-ready", blockedBy: "lib-unifi#38" }]);
		expect(typeof entry.at).toBe("string");
	});

	test("a walk where every row refused is unavailable, with the refused rows listed and no row", async () => {
		const log = memoryLog();
		await expect(
			walk("x.list", {
				table: TABLE,
				controller: UNKNOWN,
				siteKey: "default",
				epoch: "e1",
				log,
				cache: rowCache,
				send: fakeSend({ [OFF.id]: fail(OFF, 404), [LEG_A.id]: fail(LEG_A, 400), [LEG_B.id]: fail(LEG_B, 404) })
			})
		).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		const entry = (await reportOf(log))["x.list"];
		expect(entry).toMatchObject({ status: "unavailable", row: null, reason: null, after: [OFF.id, LEG_A.id, LEG_B.id] });
		expect(entry.error.code).toBe("CAPABILITY_UNAVAILABLE");
		expect(entry.attempts).toHaveLength(3);
	});

	test("a terminal error is reported as error with its code and status, never its message or URL", async () => {
		const log = memoryLog();
		await expect(
			walk("x.list", {
				table: TABLE,
				controller: UNKNOWN,
				siteKey: "default",
				epoch: "e1",
				log,
				cache: rowCache,
				send: fakeSend({ [OFF.id]: fail(OFF, 500) })
			})
		).rejects.toMatchObject({ status: 500 });
		const entry = (await reportOf(log))["x.list"];
		expect(entry).toMatchObject({ status: "error", row: null });
		expect(entry.error).toEqual({ code: "API_ERROR", status: 500, message: "API_ERROR" });
		expect(JSON.stringify(entry)).not.toContain("203.0.113.9");
	});

	test("a pinned walk reports the other rows as pinned", async () => {
		const log = memoryLog();
		await walk("x.list", {
			table: TABLE,
			controller: UNKNOWN,
			siteKey: "default",
			epoch: "e1",
			log,
			cache: rowCache,
			pin: LEG_A.id,
			send: fakeSend({ [LEG_A.id]: { data: [1] } })
		});
		const entry = (await reportOf(log))["x.list"];
		expect(entry).toMatchObject({ status: "answered", row: LEG_A.id, reason: "pinned" });
		expect(entry.skipped).toEqual(
			expect.arrayContaining([
				{ row: OFF.id, why: "pinned" },
				{ row: LEG_B.id, why: "pinned" },
				{ row: HELD.id, why: "not-ready", blockedBy: "lib-unifi#38" }
			])
		);
	});

	test("a dry run records nothing in the walk log", async () => {
		const log = memoryLog();
		await walk("x.list", { table: TABLE, controller: UNKNOWN, siteKey: "default", epoch: "e1", log, cache: rowCache, dryRun: true });
		expect(log.get("default", "x.list")).toBe(null);
	});

	test("the records hold nothing but plain data: no body, host, cookie or id", async () => {
		const log = memoryLog();
		await walk("x.list", {
			table: TABLE,
			controller: UNKNOWN,
			siteKey: "default",
			epoch: "e1",
			log,
			cache: rowCache,
			send: fakeSend({ [OFF.id]: fail(OFF, 404), [LEG_A.id]: { data: [{ secret: "doc-secret-body" }] } })
		});
		const text = JSON.stringify((await reportOf(log))["x.list"]);
		expect(text).not.toContain("doc-secret-body");
		expect(text).not.toContain("203.0.113.9");
	});
});

describe("operationNames", () => {
	test("lists every walked operation once, in table order, without the closure-owned session, detection and Protect routes", () => {
		const names = operationNames();
		expect(new Set(names).size).toBe(names.length);
		expect(names.indexOf("networks.list")).toBeLessThan(names.indexOf("admins.list"));
		expect(names).toContain("firewall.zones.list");
		for (const name of names) expect(name).not.toMatch(/^(session|detect|protect)\./);
		expect(ROWS.some((row) => row.op.startsWith("session."))).toBe(true);
	});
});

describe("capabilities().operations on a composed instance", () => {
	test("every walked operation has an entry of the documented shape, untried before any call", async () => {
		const unifi = await createUnifi({
			baseUrl: CONTROLLER,
			fetch: mockFetch([...officialRoutes(), ...legacyRoutes()]),
			credentials: BOTH_CREDS
		});
		const report = await unifi.capabilities();
		expect(Object.keys(report.operations)).toEqual(operationNames());
		for (const entry of Object.values(report.operations)) {
			expect(Object.keys(entry).sort()).toEqual([
				"after",
				"at",
				"attemptCount",
				"attempts",
				"error",
				"planned",
				"reason",
				"row",
				"skipped",
				"status"
			]);
			expect(Object.keys(entry.planned).sort()).toEqual(["first", "order", "reason"]);
		}
		expect(report.operations["networks.list"].status).toBe("untried");
		expect(report.operations["networks.list"].planned.first).toBe("networks.list@official:networks");
		expect(report.operations["networks.list"].planned.order).toEqual([
			"networks.list@official:networks",
			"networks.list@legacy:rest-networkconf"
		]);
		await unifi.slothlet.shutdown();
	});

	test("rows that are not ready and derived rows show up as skipped, with the issue that blocks them", async () => {
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(legacyRoutes()), credentials: LEGACY_CREDS });
		const { operations } = await unifi.capabilities();
		expect(operations["devices.list"].skipped).toContainEqual({
			row: "devices.list@legacy:v2-devices",
			why: "not-ready",
			blockedBy: "answered 404 in the recording; the singular v2-device row serves this read"
		});
		// The derived row is computed by the real call, so the plan lists it (it is not skipped).
		expect(operations["admins.get"].skipped).not.toContainEqual(expect.objectContaining({ row: "admins.get@legacy:from-list" }));
		expect(operations["admins.get"].planned.order).toContain("admins.get@legacy:from-list");
		await unifi.slothlet.shutdown();
	});

	test("a legacy-only instance skips every official row as lane-unavailable, an official-only one every legacy row", async () => {
		const legacy = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(legacyRoutes()), credentials: LEGACY_CREDS });
		const legacyOps = (await legacy.capabilities()).operations;
		expect(legacyOps["networks.list"].skipped).toContainEqual({ row: "networks.list@official:networks", why: "lane-unavailable" });
		expect(legacyOps["networks.list"].planned.first).toBe("networks.list@legacy:rest-networkconf");
		expect(legacyOps["wlans.list"].planned).toEqual({ first: null, reason: "none", order: [] });
		await legacy.slothlet.shutdown();

		const official = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(officialRoutes()), credentials: OFFICIAL_CREDS });
		const officialOps = (await official.capabilities()).operations;
		expect(officialOps["networks.list"].skipped).toContainEqual({ row: "networks.list@legacy:rest-networkconf", why: "lane-unavailable" });
		expect(officialOps["networks.list"].planned.first).toBe("networks.list@official:networks");
		expect(officialOps["wlans.list"].planned.first).toBe("wlans.list@official:wifi-broadcasts");
		await official.slothlet.shutdown();
	});

	test("the report keeps every field it had, endpointVersion included", async () => {
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(legacyRoutes()), credentials: LEGACY_CREDS });
		const report = await unifi.capabilities();
		for (const key of [
			"networks",
			"clients",
			"devices",
			"fixedIp",
			"dns",
			"version",
			"official",
			"endpointVersion",
			"controller",
			"tls",
			"ip"
		]) {
			expect(report).toHaveProperty(key);
		}
		expect(report.endpointVersion).toBe("unifi_os_v2");
		expect(JSON.stringify(report.operations)).not.toContain("doc-password");
		await unifi.slothlet.shutdown();
	});
});

describe("endpointVersion is marked deprecated where callers see it", () => {
	const read = (rel) => readFileSync(`${ROOT}${rel}`, "utf8");

	test("the capabilities JSDoc", () => {
		expect(read("src/api/capabilities.mjs")).toMatch(/endpointVersion[^\n]*DEPRECATED/);
		expect(read("src/api/capabilities.mjs")).toMatch(/`endpointVersion` is deprecated/);
	});

	test("the report field's own comment in the probe", () => {
		expect(read("src/lib/probe.mjs")).toMatch(/DEPRECATED[^\n]*\n[^\n]*\n\s*endpointVersion: null/);
	});

	test("the README", () => {
		expect(read("README.md")).toMatch(/\*\*`endpointVersion` is deprecated\*\*/);
	});
});
