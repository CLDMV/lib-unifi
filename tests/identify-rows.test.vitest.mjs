/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/identify-rows.test.vitest.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T08:08:55-08:00 (1796918935)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview `identifyController` sends `GET /` and `GET /status` (lib-unifi#33 stage 16). Both routes are rows of the table, of the same
 * not-walked class as the `detect.*` rows (a closure sends them, nothing walks them), so the capabilities report and `docs/api-coverage.md`
 * list every route the library can send. The request sequence of `identifyController` is unchanged, and the plans generated from the table
 * still deep-equal the frozen ones. Hand-written answers, RFC 5737 addresses.
 */

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { identifyController } from "@cldmv/lib-unifi";
import * as crud from "../src/lib/crud.mjs";
import { MIGRATED, operationNames } from "../src/lib/operations.mjs";
import { LEGACY_PLAN_OPS, deriveLegacyPlans, deriveOfficialPlans } from "../src/lib/rows/plans.mjs";
import { ROWS } from "../src/lib/rows/table.mjs";
import { FROZEN_LEGACY_PLANS, FROZEN_OFFICIAL_PLANS } from "./helpers/frozen-plans.mjs";

const BASE = "https://192.0.2.1";
const ROOT_ID = "detect.root@legacy:origin-root";
const STATUS_ID = "detect.status@legacy:status";
const NOT_WALKED = /^(session|detect|protect)\./;

const rowOf = (id) => ROWS.find((row) => row.id === id);

describe("identifyController's routes are rows of the table", () => {
	test.each([
		[ROOT_ID, "detect.root", "/"],
		[STATUS_ID, "detect.status", "/status"]
	])("%s is a ready GET of %s on the origin root, with sources and no credentials", (id, op, path) => {
		const row = rowOf(id);
		expect(row, id).toBeDefined();
		expect(row).toMatchObject({ op, lane: "legacy", method: "GET", path, prefix: "origin-root", ready: true, derived: false });
		expect(row.sources.length).toBeGreaterThan(0);
		expect(row.sources.join(" ")).toMatch(/aiounifi|unpoller|Art-of-WiFi/);
	});

	test("they are marked not-walked: closure-owned operations, never listed or migrated", () => {
		for (const id of [ROOT_ID, STATUS_ID]) expect(rowOf(id).op).toMatch(NOT_WALKED);
		const walked = operationNames();
		expect(walked).not.toContain("detect.root");
		expect(walked).not.toContain("detect.status");
		expect(MIGRATED.has("detect.root")).toBe(false);
		expect(MIGRATED.has("detect.status")).toBe(false);
	});

	test("the committed coverage doc lists them", () => {
		const doc = readFileSync(new URL("../docs/api-coverage.md", import.meta.url), "utf8");
		expect(doc).toContain(`\`${ROOT_ID}\``);
		expect(doc).toContain(`\`${STATUS_ID}\``);
	});

	test("the plans generated from the table still deep-equal the frozen ones", () => {
		expect(deriveLegacyPlans(ROWS)).toEqual(FROZEN_LEGACY_PLANS);
		expect(deriveOfficialPlans(ROWS)).toEqual(FROZEN_OFFICIAL_PLANS);
		expect(LEGACY_PLAN_OPS).not.toContain("detect.root");
		expect(LEGACY_PLAN_OPS).not.toContain("detect.status");
	});
});

describe("the unused no-row write helpers are gone", () => {
	test("crud.mjs no longer exports the no-row read and write helpers, and keeps the helpers the leaves use", () => {
		for (const name of ["officialWrite", "legacyWrite", "legacyRead", "officialRead", "officialGet"])
			expect(crud, name).not.toHaveProperty(name);
		for (const name of ["officialOnlyWrite", "walkWrite", "walkRead", "walkLegacyRows"]) expect(crud, name).toHaveProperty(name);
	});
});

describe("identifyController sends the same requests", () => {
	const html = (body, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/html" } });
	const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
	const STATUS_BODY = { meta: { up: true, server_version: "0.0.0", uuid: "00000000-0000-4000-8000-000000000000" }, data: [] };

	function stub(routes) {
		const calls = [];
		const fetch = async (url, init) => {
			const parsed = new URL(String(url));
			calls.push({ path: parsed.pathname, init });
			const route = routes[parsed.pathname];
			return route ? route() : html("Not Found", 404);
		};
		return { fetch, calls };
	}

	test("a standalone controller answering /status: GET / then GET /status, nothing else", async () => {
		const { fetch, calls } = stub({ "/status": () => json(STATUS_BODY) });
		const found = await identifyController({ baseUrl: BASE, fetch });
		expect(found.kind).toBe("standalone");
		expect(calls.map((call) => call.path)).toEqual(["/", "/status"]);
	});

	test("every request is a bare GET: manual redirect, no credentials, no auth headers", async () => {
		const { fetch, calls } = stub({ "/status": () => json(STATUS_BODY) });
		await identifyController({ baseUrl: BASE, fetch });
		for (const call of calls) {
			expect(call.init).toMatchObject({ method: "GET", redirect: "manual", credentials: "omit" });
			expect(Object.keys(call.init.headers)).toEqual(["Accept"]);
		}
	});

	test("a UniFi OS console: GET / then the proxy paths, never GET /status", async () => {
		const { fetch, calls } = stub({
			"/": () => html("<html><body></body></html>"),
			"/proxy/network/api": () => html("Cannot GET /api", 404)
		});
		const found = await identifyController({ baseUrl: BASE, fetch });
		expect(found.kind).toBe("unifi-os");
		expect(calls.map((call) => call.path)).toEqual(["/", "/proxy/network/api"]);
	});
});
