/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/firewall-ordering-zones.test.vitest.mjs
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
 * @fileoverview The firewall policy ordering takes a zone pair (lib-unifi#56). The Integration API's `GET` and `PUT
 * .../firewall/policies/ordering` both REQUIRE the query parameters `sourceFirewallZoneId` and `destinationFirewallZoneId`; the ACL
 * ordering takes none. Driven through the composed instance with a mock fetch. Every id is a patterned documentation UUID.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { officialRoutes, mockFetch, CONTROLLER, SITE_ID } from "./helpers/routes.mjs";

const API_KEY = { apiKey: "doc-api-key" };
const SOURCE = "a1b2c3d4-0000-4000-8000-000000000001";
const DESTINATION = "a1b2c3d4-0000-4000-8000-000000000002";
const ZONES = { sourceFirewallZoneId: SOURCE, destinationFirewallZoneId: DESTINATION };
const ORDERING = { orderedFirewallPolicyIds: { beforeSystemDefined: [], afterSystemDefined: [] } };

async function official() {
	const fetch = mockFetch(officialRoutes());
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
	return { unifi, fetch };
}

/** The calls that went to the policy ordering route. */
const orderingCalls = (fetch) => fetch.calls.filter((call) => new URL(call.url).pathname.endsWith("/firewall/policies/ordering"));

/** The query of a call as [name, value] pairs, in wire order. */
const queryOf = (call) => [...new URL(call.url).searchParams.entries()];

const BAD = [
	["a missing value", undefined],
	["null", null],
	["an empty string", ""],
	["a blank string", "   "],
	["a dot", "."],
	["two dots", ".."],
	["a lone surrogate", "zone-\uD800-id"],
	["a trailing lone surrogate", "zone-id-\uDFFF"],
	["a number", 12345],
	["an object", { id: SOURCE }],
	["an array", [SOURCE]]
];

describe("firewall.policies.ordering.get(zones)", () => {
	test("sends both zone ids as query parameters on the one GET", async () => {
		const { unifi, fetch } = await official();
		const answer = await unifi.firewall.policies.ordering.get(ZONES);
		expect(answer).toHaveProperty("orderedFirewallPolicyIds");
		const calls = orderingCalls(fetch);
		expect(calls).toHaveLength(1);
		expect(calls[0].method).toBe("GET");
		expect(new URL(calls[0].url).pathname).toBe(`/proxy/network/integration/v1/sites/${SITE_ID}/firewall/policies/ordering`);
		expect(queryOf(calls[0])).toEqual([
			["sourceFirewallZoneId", SOURCE],
			["destinationFirewallZoneId", DESTINATION]
		]);
		await unifi.slothlet.shutdown();
	});

	test("encodes the ids and takes no other key from the argument", async () => {
		const { unifi, fetch } = await official();
		const odd = "zone a&b=c#d/é";
		await unifi.firewall.policies.ordering.get({
			sourceFirewallZoneId: odd,
			destinationFirewallZoneId: DESTINATION,
			offset: 5,
			limit: 1,
			query: { evil: "1" }
		});
		const [call] = orderingCalls(fetch);
		expect(call.url).toContain("sourceFirewallZoneId=zone%20a%26b%3Dc%23d%2F%C3%A9");
		expect(queryOf(call)).toEqual([
			["sourceFirewallZoneId", odd],
			["destinationFirewallZoneId", DESTINATION]
		]);
		await unifi.slothlet.shutdown();
	});

	test("the same zone twice is a valid pair", async () => {
		const { unifi, fetch } = await official();
		await unifi.firewall.policies.ordering.get({ sourceFirewallZoneId: SOURCE, destinationFirewallZoneId: SOURCE });
		expect(queryOf(orderingCalls(fetch)[0])).toEqual([
			["sourceFirewallZoneId", SOURCE],
			["destinationFirewallZoneId", SOURCE]
		]);
		await unifi.slothlet.shutdown();
	});

	test.each([
		["no argument", undefined],
		["null", null],
		["an empty object", {}]
	])("%s is refused before anything is sent", async (_label, zones) => {
		const { unifi, fetch } = await official();
		const before = fetch.calls.length;
		await expect(unifi.firewall.policies.ordering.get(zones)).rejects.toMatchObject({ name: "ValidationError" });
		expect(fetch.calls).toHaveLength(before);
		await unifi.slothlet.shutdown();
	});

	describe.each(["sourceFirewallZoneId", "destinationFirewallZoneId"])("a bad %s", (slot) => {
		test.each(BAD)("%s is refused before anything is sent, the probe included", async (_label, value) => {
			const { unifi, fetch } = await official();
			const before = fetch.calls.length;
			const zones = { ...ZONES, [slot]: value };
			await expect(unifi.firewall.policies.ordering.get(zones)).rejects.toMatchObject({
				name: "ValidationError",
				code: "VALIDATION_ID_REQUIRED"
			});
			expect(fetch.calls).toHaveLength(before);
			await unifi.slothlet.shutdown();
		});
	});

	test("a value whose toString changes between reads is refused and never reaches the wire", async () => {
		const { unifi, fetch } = await official();
		const before = fetch.calls.length;
		let reads = 0;
		const shifty = {
			toString() {
				reads += 1;
				return reads === 1 ? SOURCE : "second-read-value";
			}
		};
		await expect(
			unifi.firewall.policies.ordering.get({ sourceFirewallZoneId: shifty, destinationFirewallZoneId: DESTINATION })
		).rejects.toMatchObject({ name: "ValidationError" });
		expect(fetch.calls).toHaveLength(before);
		expect(fetch.calls.some((call) => call.url.includes("second-read-value"))).toBe(false);
		await unifi.slothlet.shutdown();
	});

	test("a refusal names the slot and never echoes the value", async () => {
		const { unifi } = await official();
		const error = await unifi.firewall.policies.ordering
			.get({ sourceFirewallZoneId: SOURCE, destinationFirewallZoneId: 987654321 })
			.catch((e) => e);
		expect(error.message).toContain("destinationFirewallZoneId");
		expect(error.message).not.toContain("987654321");
		await unifi.slothlet.shutdown();
	});

	test("the capabilities report carries no zone id after a call that sent them", async () => {
		const { unifi, fetch } = await official();
		await unifi.firewall.policies.ordering.get(ZONES);
		expect(queryOf(orderingCalls(fetch)[0])).toEqual([
			["sourceFirewallZoneId", SOURCE],
			["destinationFirewallZoneId", DESTINATION]
		]);
		const report = JSON.stringify(await unifi.capabilities());
		expect(report).not.toContain(SOURCE);
		expect(report).not.toContain(DESTINATION);
		await unifi.slothlet.shutdown();
	});
});

describe("firewall.policies.ordering.set(ordering, zones)", () => {
	test("sends both zone ids as query parameters on the one PUT, with the body unchanged", async () => {
		const { unifi, fetch } = await official();
		await unifi.firewall.policies.ordering.set(ORDERING, ZONES);
		const calls = orderingCalls(fetch).filter((call) => call.method === "PUT");
		expect(calls).toHaveLength(1);
		expect(queryOf(calls[0])).toEqual([
			["sourceFirewallZoneId", SOURCE],
			["destinationFirewallZoneId", DESTINATION]
		]);
		expect(JSON.parse(calls[0].body)).toEqual(ORDERING);
		await unifi.slothlet.shutdown();
	});

	test("encodes the ids", async () => {
		const { unifi, fetch } = await official();
		await unifi.firewall.policies.ordering.set(ORDERING, { sourceFirewallZoneId: "a b&c", destinationFirewallZoneId: DESTINATION });
		const call = orderingCalls(fetch).find((c) => c.method === "PUT");
		expect(call.url).toContain("sourceFirewallZoneId=a%20b%26c");
		await unifi.slothlet.shutdown();
	});

	test("no options is refused before anything is sent", async () => {
		const { unifi, fetch } = await official();
		const before = fetch.calls.length;
		await expect(unifi.firewall.policies.ordering.set(ORDERING)).rejects.toMatchObject({ name: "ValidationError" });
		await expect(unifi.firewall.policies.ordering.set(ORDERING, { dryRun: true })).rejects.toMatchObject({ name: "ValidationError" });
		expect(fetch.calls).toHaveLength(before);
		await unifi.slothlet.shutdown();
	});

	describe.each(["sourceFirewallZoneId", "destinationFirewallZoneId"])("a bad %s", (slot) => {
		test.each(BAD)("%s is refused before anything is sent, the probe included", async (_label, value) => {
			const { unifi, fetch } = await official();
			const before = fetch.calls.length;
			await expect(unifi.firewall.policies.ordering.set(ORDERING, { ...ZONES, [slot]: value })).rejects.toMatchObject({
				name: "ValidationError",
				code: "VALIDATION_ID_REQUIRED"
			});
			expect(fetch.calls).toHaveLength(before);
			await unifi.slothlet.shutdown();
		});
	});

	test("a value whose toString changes between reads never reaches the wire", async () => {
		const { unifi, fetch } = await official();
		const before = fetch.calls.length;
		let reads = 0;
		const shifty = {
			toString() {
				reads += 1;
				return reads === 1 ? SOURCE : "second-read-value";
			}
		};
		await expect(
			unifi.firewall.policies.ordering.set(ORDERING, { sourceFirewallZoneId: shifty, destinationFirewallZoneId: DESTINATION })
		).rejects.toMatchObject({ name: "ValidationError" });
		expect(fetch.calls).toHaveLength(before);
		await unifi.slothlet.shutdown();
	});

	test("a bad body is still refused first, with its own code", async () => {
		const { unifi, fetch } = await official();
		const before = fetch.calls.length;
		await expect(unifi.firewall.policies.ordering.set("nope", ZONES)).rejects.toMatchObject({ code: "VALIDATION_BODY" });
		expect(fetch.calls).toHaveLength(before);
		await unifi.slothlet.shutdown();
	});

	test("a dry run shows the query in request.url and sends nothing", async () => {
		const { unifi, fetch } = await official();
		await unifi.capabilities();
		const before = fetch.calls.length;
		const plan = await unifi.firewall.policies.ordering.set(ORDERING, { ...ZONES, dryRun: true });
		expect(plan).toMatchObject({ dryRun: true, capability: "official", request: { method: "PUT", body: ORDERING } });
		const url = new URL(plan.request.url);
		expect(url.pathname).toBe(`/proxy/network/integration/v1/sites/${SITE_ID}/firewall/policies/ordering`);
		expect([...url.searchParams.entries()]).toEqual([
			["sourceFirewallZoneId", SOURCE],
			["destinationFirewallZoneId", DESTINATION]
		]);
		expect(fetch.calls.slice(before).filter((call) => call.method !== "GET")).toEqual([]);
		expect(orderingCalls(fetch)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a dry run with a bad id is refused", async () => {
		const { unifi } = await official();
		await expect(
			unifi.firewall.policies.ordering.set(ORDERING, { sourceFirewallZoneId: "", destinationFirewallZoneId: DESTINATION, dryRun: true })
		).rejects.toMatchObject({ code: "VALIDATION_ID_REQUIRED" });
		await unifi.slothlet.shutdown();
	});
});

describe("the dry-run url is the sent url", () => {
	test("for an id that needs encoding, on set", async () => {
		const { unifi, fetch } = await official();
		const zones = { sourceFirewallZoneId: "zone a&b=c#d/é+%", destinationFirewallZoneId: DESTINATION };
		const plan = await unifi.firewall.policies.ordering.set(ORDERING, { ...zones, dryRun: true });
		await unifi.firewall.policies.ordering.set(ORDERING, zones);
		const sent = orderingCalls(fetch).find((call) => call.method === "PUT");
		expect(plan.request.url).toBe(sent.url);
		expect(plan.request.url).toContain("sourceFirewallZoneId=zone%20a%26b%3Dc%23d%2F%C3%A9%2B%25");
		await unifi.slothlet.shutdown();
	});
});

describe("the ACL ordering is unchanged", () => {
	test("get sends no query, even when the caller offers one", async () => {
		const { unifi, fetch } = await official();
		await unifi.firewall.acl.ordering.get(ZONES);
		const call = fetch.calls.find((c) => new URL(c.url).pathname.endsWith("/acl-rules/ordering"));
		expect(call).toBeTruthy();
		expect(new URL(call.url).search).toBe("");
		await unifi.slothlet.shutdown();
	});

	test("set sends no query, and a dry run's url has none", async () => {
		const { unifi, fetch } = await official();
		await unifi.firewall.acl.ordering.set({ orderedAclRuleIds: [] }, ZONES);
		const call = fetch.calls.find((c) => c.method === "PUT" && new URL(c.url).pathname.endsWith("/acl-rules/ordering"));
		expect(new URL(call.url).search).toBe("");
		const plan = await unifi.firewall.acl.ordering.set({ orderedAclRuleIds: [] }, { ...ZONES, dryRun: true });
		expect(new URL(plan.request.url).search).toBe("");
		await unifi.slothlet.shutdown();
	});
});
