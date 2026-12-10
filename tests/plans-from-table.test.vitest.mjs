/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/plans-from-table.test.vitest.mjs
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
 * @fileoverview `LEGACY_PLANS` and `OFFICIAL_PLANS` are generated from the row table (lib-unifi#33 stage 11) and are deep-equal to the hand
 * written objects they replace (a frozen copy in `tests/helpers/frozen-plans.mjs`). Changing a row's method or path changes the plan the
 * closure answers; nothing in `auth-client.mjs` names a route of its own.
 */

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { ROWS } from "../src/lib/rows/table.mjs";
import { deriveLegacyPlans, deriveOfficialPlans, LEGACY_PLAN_OPS } from "../src/lib/rows/plans.mjs";
import { FROZEN_LEGACY_PLANS, FROZEN_OFFICIAL_PLANS } from "./helpers/frozen-plans.mjs";

const row = (id) => ROWS.find((r) => r.id === id);

describe("the official plans", () => {
	test("deep-equal the frozen plans", () => {
		expect(deriveOfficialPlans(ROWS)).toEqual(FROZEN_OFFICIAL_PLANS);
	});

	test("take their route from the row, so a changed row changes the plan", () => {
		const changed = ROWS.map((r) => (r.id === "wlans.list@official:wifi-broadcasts" ? { ...r, path: "wifi/other", method: "POST" } : r));
		expect(deriveOfficialPlans(changed)["wlans.list"]).toEqual({ relative: "wifi/other", method: "POST" });
	});

	test("an id or port slot in the path is a slot of the plan, and an official-root row is top level", () => {
		const plans = deriveOfficialPlans(ROWS);
		expect(plans["devices.port.action"]).toEqual({
			relative: "devices/{id}/interfaces/ports/{portIdx}/actions",
			method: "POST",
			needsId: true,
			needsPort: true
		});
		expect(plans["dpi.categories.list"]).toEqual({ relative: "dpi/categories", method: "GET", topLevel: true });
		expect(plans["wlans.list"]).toEqual({ relative: "wifi/broadcasts", method: "GET" });
	});
});

describe("the legacy plans", () => {
	test("deep-equal the frozen plans", () => {
		expect(deriveLegacyPlans(ROWS)).toEqual(FROZEN_LEGACY_PLANS);
	});

	test("the operations are the ones the leaf-name dispatch has always answered, each with a legacy row", () => {
		expect([...LEGACY_PLAN_OPS].sort()).toEqual(Object.keys(FROZEN_LEGACY_PLANS).sort());
		for (const op of LEGACY_PLAN_OPS) {
			expect(
				ROWS.some((r) => r.op === op && r.lane === "legacy"),
				op
			).toBe(true);
		}
	});

	test("the method and the id slot come from the row that carries the endpoint key", () => {
		const changed = ROWS.map((r) =>
			r.id === "clients.list@legacy:stat-sta" ? { ...r, method: "POST", path: "api/s/{site}/stat/sta/{id}" } : r
		);
		expect(deriveLegacyPlans(changed)["clients.list"]).toEqual({ endpoint: "client_list", method: "POST", needsId: "id" });
	});

	test("an operation with no compat entry takes the endpoint whose template is its own path (networks.get reads the update path)", () => {
		expect(row("networks.get@legacy:rest-networkconf-id").compat).toEqual([]);
		expect(deriveLegacyPlans(ROWS)["networks.get"]).toEqual({ endpoint: "network_config_update", method: "GET", needsId: "id" });
	});

	test("an operation whose rows carry no endpoint at all is refused, never given an invented one", () => {
		const bare = ROWS.filter((r) => r.op !== "sites.list");
		expect(() => deriveLegacyPlans(bare)).toThrow(/sites\.list/);
	});
});

describe("the closures name no route of their own", () => {
	const source = readFileSync(new URL("../src/lib/auth-client.mjs", import.meta.url), "utf8");

	test("auth-client.mjs holds no hand-written plan literal", () => {
		expect(source).not.toMatch(/relative:\s*"/);
		expect(source).not.toMatch(/endpoint:\s*"/);
		expect(source).toMatch(/deriveLegacyPlans\(ROWS\)/);
		expect(source).toMatch(/deriveOfficialPlans\(ROWS\)/);
	});
});
