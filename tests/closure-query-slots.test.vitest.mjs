/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/closure-query-slots.test.vitest.mjs
 *	@Date: 2026-12-12T06:14:23-08:00 (1797084863)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T06:14:23-08:00 (1797084863)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The official closure's required query slots (lib-unifi#56). A route that requires query parameters names them in the
 * table (`OFFICIAL_QUERY_SLOTS`); the closure fills each from the dispatch's argument of the same name, coerces it to a string once,
 * validates it like an id slot and encodes it. No dispatch gains an open `query` argument, and no other route takes one.
 */

import { describe, expect, test } from "vitest";
import { createOfficialTransport } from "../src/lib/auth-client.mjs";
import { ROWS } from "../src/lib/rows/table.mjs";
import * as plans from "../src/lib/rows/plans.mjs";
import { officialRoutes, mockFetch, CONTROLLER, OFFICIAL_ROOT, SITE_ID } from "./helpers/routes.mjs";

const SOURCE = "a1b2c3d4-0000-4000-8000-000000000001";
const DESTINATION = "a1b2c3d4-0000-4000-8000-000000000002";
const OPS = ["firewall.policies.ordering.get", "firewall.policies.ordering.set"];

function closure() {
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

/** An id that reads as `first` once and `later` on every read after. */
function shifty(first, later) {
	let reads = 0;
	return {
		get reads() {
			return reads;
		},
		toString() {
			reads += 1;
			return reads === 1 ? first : later;
		}
	};
}

describe("the required query slots", () => {
	test("only the two ordering routes name any", () => {
		const slots = plans.OFFICIAL_QUERY_SLOTS;
		expect(Object.keys(slots ?? {}).sort()).toEqual(OPS);
		for (const op of OPS) expect(slots[op]).toEqual(["sourceFirewallZoneId", "destinationFirewallZoneId"]);
		expect(slots.constructor).toBeUndefined();
	});

	test.each(OPS)("%s: the dry run carries the pair, by name and by row", async (op) => {
		const { transport } = closure();
		const [row] = ROWS.filter((r) => r.op === op && r.lane === "official");
		const args = { sourceFirewallZoneId: SOURCE, destinationFirewallZoneId: DESTINATION, dryRun: true };
		for (const extra of [{}, { row: row.id }]) {
			const plan = await transport.call(op, { ...args, ...extra });
			expect(plan.request.url).toBe(
				`${CONTROLLER}${OFFICIAL_ROOT}/sites/${SITE_ID}/firewall/policies/ordering?sourceFirewallZoneId=${SOURCE}&destinationFirewallZoneId=${DESTINATION}`
			);
		}
	});

	test.each(OPS)("%s: a missing slot refuses before the site lookup or any request", async (op) => {
		const { transport, fetch } = closure();
		const [row] = ROWS.filter((r) => r.op === op && r.lane === "official");
		for (const args of [
			{},
			{ sourceFirewallZoneId: SOURCE },
			{ destinationFirewallZoneId: DESTINATION },
			{ sourceFirewallZoneId: SOURCE, destinationFirewallZoneId: "  " },
			{ sourceFirewallZoneId: "..", destinationFirewallZoneId: DESTINATION }
		]) {
			for (const extra of [{}, { row: row.id }, { dryRun: true }]) {
				await expect(transport.call(op, { ...args, ...extra })).rejects.toMatchObject({ code: "VALIDATION_ID_REQUIRED" });
			}
		}
		expect(fetch.calls).toEqual([]);
	});

	test.each(OPS)("%s: each id is coerced to a string once", async (op) => {
		const { transport } = closure();
		const source = shifty(SOURCE, "second-read-source");
		const destination = shifty(DESTINATION, "second-read-destination");
		const plan = await transport.call(op, { sourceFirewallZoneId: source, destinationFirewallZoneId: destination, dryRun: true });
		expect(plan.request.url).toContain(`sourceFirewallZoneId=${SOURCE}&destinationFirewallZoneId=${DESTINATION}`);
		expect(plan.request.url).not.toContain("second-read");
		expect(source.reads).toBe(1);
		expect(destination.reads).toBe(1);
	});

	test("a real send carries the once-coerced values", async () => {
		const { transport, fetch } = closure();
		const source = shifty(SOURCE, "second-read-source");
		await transport.call("firewall.policies.ordering.get", { sourceFirewallZoneId: source, destinationFirewallZoneId: DESTINATION });
		const call = fetch.calls.find((c) => new URL(c.url).pathname.endsWith("/firewall/policies/ordering"));
		expect(new URL(call.url).searchParams.get("sourceFirewallZoneId")).toBe(SOURCE);
		expect(call.url).not.toContain("second-read");
		expect(source.reads).toBe(1);
	});

	test("the closure takes no open query: a caller's query and stray keys never reach the url", async () => {
		const { transport } = closure();
		const plan = await transport.call("firewall.policies.ordering.get", {
			sourceFirewallZoneId: SOURCE,
			destinationFirewallZoneId: DESTINATION,
			query: { evil: "1" },
			evil: "2",
			offset: 7,
			dryRun: true
		});
		expect([...new URL(plan.request.url).searchParams.keys()]).toEqual(["sourceFirewallZoneId", "destinationFirewallZoneId"]);
	});

	test("no other route gains a query, whatever slot names the caller passes", async () => {
		const { transport } = closure();
		const official = [...new Set(ROWS.filter((r) => r.lane === "official" && !OPS.includes(r.op)).map((r) => r.op))];
		for (const op of official) {
			const plan = await transport.call(op, {
				id: "slot-id-1",
				portIdx: "7",
				sourceFirewallZoneId: SOURCE,
				destinationFirewallZoneId: DESTINATION,
				query: { evil: "1" },
				dryRun: true
			});
			expect(new URL(plan.request.url).search, op).toBe("");
		}
	});
});
