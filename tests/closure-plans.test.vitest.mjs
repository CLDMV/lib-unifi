/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/closure-plans.test.vitest.mjs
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
 * @fileoverview Every route the closures can reach resolves to the method and path the frozen plans (`tests/helpers/frozen-plans.mjs`, a
 * copy of the hand-written plans from before they were generated from the row table) name (lib-unifi#33 stage 11). The official closure is
 * driven through a dry run, with and without a row id, and the legacy closure the same; a row dispatch and the leaf-name dispatch must
 * reach the same request, and both must match the frozen copy. A dry run sends nothing, so no controller answers anything but the
 * official site lookup.
 */

import { describe, expect, test } from "vitest";
import { createLegacyAuth, createOfficialTransport } from "../src/lib/auth-client.mjs";
import { ROWS } from "../src/lib/rows/table.mjs";
import { endpoints } from "../src/lib/endpoints.mjs";
import { FROZEN_LEGACY_PLANS, FROZEN_OFFICIAL_PLANS } from "./helpers/frozen-plans.mjs";
import { officialRoutes, mockFetch, CONTROLLER, OFFICIAL_ROOT, SITE_ID } from "./helpers/routes.mjs";

const SLOTS = { id: "slot-id-1", portIdx: "7", sourceFirewallZoneId: "slot-zone-1", destinationFirewallZoneId: "slot-zone-2" };

function officialClosure() {
	const fetch = mockFetch(officialRoutes());
	const transport = createOfficialTransport({
		fetch,
		apiKey: "doc-api-key",
		baseUrl: CONTROLLER,
		officialBase: OFFICIAL_ROOT,
		site: "default",
		timeoutMs: 5000,
		userAgent: "@cldmv/lib-unifi"
	});
	return { transport, fetch };
}

function legacyClosure() {
	const fetch = mockFetch([]);
	const auth = createLegacyAuth({
		fetch,
		credentials: { username: "op", password: "doc-password" },
		baseUrl: CONTROLLER,
		site: "default",
		timeoutMs: 5000,
		loginTimeoutMs: 5000,
		userAgent: "@cldmv/lib-unifi"
	});
	return { auth, fetch };
}

/** What the frozen official plan says the request is. */
function expectedOfficial(plan) {
	const relative = plan.relative.replace("{id}", SLOTS.id).replace("{portIdx}", SLOTS.portIdx);
	// The policy ordering is the one route that requires query parameters: the zone pair.
	const query =
		plan.relative === "firewall/policies/ordering"
			? `?sourceFirewallZoneId=${SLOTS.sourceFirewallZoneId}&destinationFirewallZoneId=${SLOTS.destinationFirewallZoneId}`
			: "";
	return { method: plan.method, url: `${CONTROLLER}${OFFICIAL_ROOT}${plan.topLevel ? "/" : `/sites/${SITE_ID}/`}${relative}${query}` };
}

describe("the official closure reaches the frozen route of every operation", () => {
	const officialRows = (op) => ROWS.filter((row) => row.op === op && row.lane === "official");

	test("the frozen plans and the table's official rows name the same operations", () => {
		const fromRows = [...new Set(ROWS.filter((row) => row.lane === "official").map((row) => row.op))].sort();
		expect(Object.keys(FROZEN_OFFICIAL_PLANS).sort()).toEqual(fromRows);
		for (const op of fromRows) expect(officialRows(op), op).toHaveLength(1);
	});

	test.each(Object.entries(FROZEN_OFFICIAL_PLANS))(
		"%s: the leaf-name dispatch and its row dispatch send the frozen request",
		async (op, plan) => {
			const { transport, fetch } = officialClosure();
			const [row] = officialRows(op);
			const expected = expectedOfficial(plan);
			const byName = await transport.call(op, { ...SLOTS, dryRun: true });
			const byRow = await transport.call(op, { ...SLOTS, row: row.id, dryRun: true });
			expect(byName.request).toMatchObject(expected);
			expect(byRow.request).toMatchObject(expected);
			// A dry run sends nothing but the site lookup.
			expect(fetch.calls.filter((call) => call.method !== "GET")).toEqual([]);
		}
	);
});

describe("the legacy closure reaches the frozen route of every operation", () => {
	/** Every path the compat view holds for an endpoint key, under any version, with the site and id filled in. */
	const pathsOf = (endpoint) =>
		Object.values(endpoints.network)
			.map((bucket) => bucket[endpoint])
			.filter(Boolean)
			.map((template) => template.replace("{site}", "default").replace("{id}", SLOTS.id));

	test.each(Object.entries(FROZEN_LEGACY_PLANS))(
		"%s: the leaf-name dispatch sends the frozen method to a path of its endpoint",
		async (op, plan) => {
			const { auth } = legacyClosure();
			const planned = await auth.call(op, { id: SLOTS.id, dryRun: true });
			const url = new URL(planned.request.url);
			expect(planned.request.method).toBe(plan.method);
			expect(pathsOf(plan.endpoint).some((path) => url.pathname.endsWith(`/${path}`))).toBe(true);
		}
	);

	test.each(
		ROWS.filter(
			(row) =>
				row.lane === "legacy" &&
				row.prefix === "session" &&
				row.ready &&
				!row.derived &&
				row.kind !== "read-command" &&
				!/^(session|detect|protect)\./.test(row.op)
		).map((row) => [row.id, row])
	)("%s: the row dispatch sends the row's own method and path", async (_id, row) => {
		const { auth } = legacyClosure();
		const planned = await auth.call(row.op, { row: row.id, id: SLOTS.id, dryRun: true });
		expect(planned.request.method).toBe(row.method);
		expect(new URL(planned.request.url).pathname.endsWith(`/${row.path.replace("{site}", "default").replace("{id}", SLOTS.id)}`)).toBe(
			true
		);
	});
});
