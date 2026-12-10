/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/dns-walk.test.vitest.mjs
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
 * @fileoverview DNS on the shared walk (lib-unifi#33 stage 7, lib-unifi#10). `dns.records.list` tries the official row first and the
 * static-DNS rows after it, newest first by the controller's version; `dns.forward.set` reads the lane its ids come from and writes in
 * that lane only, walking the families of that lane and never the other lane; an official-only write never reaches a static-DNS row.
 * A write that refuses moves to the next family only on a clear refusal (404/405/400); a 5xx stops with `writeState: "unknown"`.
 *
 * The routes the tests flip after the probe answer from a switch, so the probe sees a working surface and the leaf's own request is the
 * one refused.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { officialRoutes, legacyRoutes, mockFetch, CONTROLLER, LEGACY_ROOT, OFFICIAL_ROOT, SITE_ID } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const BOTH_CREDS = { apiKey: "doc-api-key", legacy: { username: "digby", password: "doc-password" } };
const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const OFFICIAL_CREDS = { apiKey: "doc-api-key" };
const SITE = `${OFFICIAL_ROOT}/sites/${SITE_ID}`;
const POLICIES = `${SITE}/dns/policies`;
const V2 = "/proxy/network/v2/api/site/default/static-dns";
const REST = `${LEGACY_ROOT}/s/default/rest/static-dns`;
const PROBLEM = { statusCode: 404, statusName: "NOT_FOUND", code: "api.not-found", message: "gone" };
const BAD_REQUEST = { meta: { rc: "error", msg: "api.err.Invalid" } };
const FORWARD_ID = "s1a2b3c4d5e64f7a8b9c0d1e2f3a4b5c";
const FORWARD_POLICY_ID = "p2b3c4d5-e6f7-4a8b-9c0d-1e2f3a4b5c6d";

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

/** A switch the tests flip after the probe; a route that reads it answers its status only once it is on. */
function breaker() {
	const state = { on: false };
	const refuse = (path, method = "GET", status = 404, body = PROBLEM) => ({ method, path, status, body, match: () => state.on });
	return { state, refuse };
}

/** The rest/static-dns collection answering, for an instance whose v2 collection refuses. */
const restRoutes = () => [
	{ method: "GET", path: REST, body: fixture("legacy/static-dns") },
	{ method: "POST", path: REST, body: fixture("legacy/static-dns-created") },
	{ method: "PUT", path: new RegExp(`${REST}/[^/]+$`), body: fixture("legacy/static-dns-updated") }
];

/** One refusal of `path`: the first request after `arm()` answers 404, every later one is served normally. */
function once(path, method = "GET") {
	const state = { armed: false, used: false };
	return {
		arm: () => (state.armed = true),
		route: { method, path, status: 404, body: PROBLEM, match: () => state.armed && !state.used && (state.used = true) }
	};
}

const sent = (fetch, method, fragment) => fetch.calls.filter((c) => c.method === method && c.pathname.includes(fragment));
const operation = async (unifi, op) => (await unifi.capabilities()).operations[op];

describe("dns.records.list: official first, the static-DNS rows after it", () => {
	test("the official row answers while it can", async () => {
		const unifi = await createUnifi({
			baseUrl: CONTROLLER,
			fetch: mockFetch([...officialRoutes(), ...legacyRoutes()]),
			credentials: BOTH_CREDS
		});
		await unifi.capabilities();
		expect(await unifi.dns.records.list()).toHaveLength(4);
		expect(await operation(unifi, "dns.records.list")).toMatchObject({ status: "answered", row: "dns.records.list@official:dns-policies" });
		await unifi.slothlet.shutdown();
	});

	test("an official refusal hands the read to the v2 static-DNS row, reported as a fallback", async () => {
		const { state, refuse } = breaker();
		const fetch = mockFetch([refuse(POLICIES), ...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		state.on = true;
		const records = await unifi.dns.records.list();
		expect(records).toHaveLength(3);
		expect(records[0]).toMatchObject({ id: FORWARD_ID, type: "forward", domain: "lan.example.com" });
		expect(await operation(unifi, "dns.records.list")).toMatchObject({
			status: "answered",
			row: "dns.records.list@legacy:v2-static-dns",
			reason: "fallback",
			after: ["dns.records.list@official:dns-policies"]
		});
		expect(sent(fetch, "GET", "rest/static-dns")).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a real empty list from the row that answered after a refusal is the answer", async () => {
		const { state, refuse } = breaker();
		const emptyV2 = { path: V2, body: { meta: { rc: "ok" }, data: [] } };
		const fetch = mockFetch([refuse(POLICIES), emptyV2, ...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		state.on = true;
		expect(await unifi.dns.records.list()).toEqual([]);
		expect(await operation(unifi, "dns.records.list")).toMatchObject({
			status: "answered",
			row: "dns.records.list@legacy:v2-static-dns",
			reason: "fallback"
		});
		await unifi.slothlet.shutdown();
	});

	test("a legacy-only 9.x controller asks the v2 collection and never the rest one", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		await unifi.dns.records.list();
		expect(await operation(unifi, "dns.records.list")).toMatchObject({
			row: "dns.records.list@legacy:v2-static-dns",
			reason: "range-match"
		});
		expect(sent(fetch, "GET", "rest/static-dns")).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a legacy-only 7.3 controller asks the rest collection first; a 400 there hands the read to v2", async () => {
		const { state, refuse } = breaker();
		const v2 = { method: "GET", path: V2, body: fixture("legacy/static-dns") };
		const fetch = mockFetch([refuse(REST, "GET", 400, BAD_REQUEST), v2, ...legacyRoutes({ sysinfo: "sysinfo-7.3" })]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		state.on = true;
		expect(await unifi.dns.records.list()).toHaveLength(3);
		expect(await operation(unifi, "dns.records.list")).toMatchObject({
			row: "dns.records.list@legacy:v2-static-dns",
			reason: "fallback",
			after: ["dns.records.list@legacy:rest-static-dns"]
		});
		expect(sent(fetch, "GET", "rest/static-dns")[0].pathname).toBe(REST);
		await unifi.slothlet.shutdown();
	});

	test("every row refusing is CAPABILITY_UNAVAILABLE naming both, never an empty list", async () => {
		const { state, refuse } = breaker();
		const fetch = mockFetch([refuse(V2), refuse(REST, "GET", 400, BAD_REQUEST), ...restRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		state.on = true;
		const error = await unifi.dns.records.list().then(
			(value) => ({ value }),
			(thrown) => thrown
		);
		expect(error.value).toBeUndefined();
		expect(error).toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "dns.records", operation: "dns.records.list" });
		expect(error.message).toContain("v2-static-dns");
		expect(error.message).toContain("rest-static-dns");
		expect(error.attempts.map((a) => [a.row, a.outcome])).toEqual([
			["dns.records.list@legacy:v2-static-dns", "refused"],
			["dns.records.list@legacy:rest-static-dns", "refused"]
		]);
		await unifi.slothlet.shutdown();
	});

	test("a 5xx from the official row is terminal: no fallback", async () => {
		const { state, refuse } = breaker();
		const fetch = mockFetch([refuse(POLICIES, "GET", 500), ...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		state.on = true;
		const mark = fetch.calls.length;
		await expect(unifi.dns.records.list()).rejects.toMatchObject({ status: 500 });
		expect(fetch.calls.slice(mark).filter((c) => c.pathname.includes("static-dns"))).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("no DNS surface at all: refused before any request", async () => {
		const fetch = mockFetch([{ path: POLICIES, status: 404, body: PROBLEM }, ...officialRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: OFFICIAL_CREDS });
		expect((await unifi.capabilities()).dns.records).toBe("none");
		const mark = fetch.calls.length;
		await expect(unifi.dns.records.list()).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "dns.records" });
		expect(fetch.calls.slice(mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});

describe("dns.forward.list follows the lane that answered", () => {
	test("after an official refusal the legacy forward rows are listed, not the official filter's empty answer", async () => {
		const { state, refuse } = breaker();
		const fetch = mockFetch([refuse(POLICIES), ...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		state.on = true;
		expect(await unifi.dns.forward.list()).toEqual([{ domain: "lan.example.com", target: "192.0.2.166", id: FORWARD_ID, enabled: true }]);
		await unifi.slothlet.shutdown();
	});
});

describe("dns.forward.set stays in the lane of its read and walks that lane's families", () => {
	test("official lane: a refused policy read sends nothing to the legacy collection and nothing is written", async () => {
		const { state, refuse } = breaker();
		const fetch = mockFetch([refuse(POLICIES), ...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		state.on = true;
		const mark = fetch.calls.length;
		await expect(unifi.dns.forward.set({ domain: "lan.example.com", target: "192.0.2.53" })).rejects.toMatchObject({ status: 404 });
		const after = fetch.calls.slice(mark);
		expect(after.filter((c) => c.pathname.includes("static-dns"))).toEqual([]);
		expect(after.filter((c) => c.method !== "GET")).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("an earlier list read that fell back to legacy does not move the write: with the official read still refused it fails closed", async () => {
		const { state, refuse } = breaker();
		const fetch = mockFetch([refuse(POLICIES), ...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		state.on = true;
		await unifi.dns.records.list();
		const mark = fetch.calls.length;
		await expect(unifi.dns.forward.set({ domain: "LAN.example.com", target: "192.0.2.53" })).rejects.toMatchObject({ status: 404 });
		const after = fetch.calls.slice(mark);
		expect(after.filter((c) => c.method !== "GET" && !c.pathname.includes("login"))).toEqual([]);
		expect(after.filter((c) => c.pathname.includes("static-dns"))).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("forward.list before forward.set does not move the write either: no POST to the static-DNS collection", async () => {
		const { state, refuse } = breaker();
		const fetch = mockFetch([refuse(POLICIES), ...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		state.on = true;
		expect(await unifi.dns.forward.list()).toHaveLength(1);
		const mark = fetch.calls.length;
		await expect(unifi.dns.forward.set({ domain: "new.example.com", target: "192.0.2.53" })).rejects.toMatchObject({ status: 404 });
		expect(fetch.calls.slice(mark).filter((c) => c.method !== "GET" && !c.pathname.includes("login"))).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a transient official 404 on a list, then healthy again: forward.set goes to the official policies", async () => {
		const refusal = once(POLICIES);
		const fetch = mockFetch([refusal.route, ...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		refusal.arm();
		expect(await unifi.dns.records.list()).toHaveLength(3);
		const result = await unifi.dns.forward.set({ domain: "lan.example.com", target: "198.51.100.166" });
		expect(result).toMatchObject({ ok: true, capability: "official", id: FORWARD_POLICY_ID });
		expect(sent(fetch, "PUT", `${POLICIES}/${FORWARD_POLICY_ID}`)).toHaveLength(1);
		expect(sent(fetch, "PUT", "static-dns")).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("the same after a re-login", async () => {
		const refusal = once(POLICIES);
		const unauthorized = { armed: false, used: false };
		const fetch = mockFetch([
			refusal.route,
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
		await unifi.capabilities();
		refusal.arm();
		await unifi.dns.records.list();
		unauthorized.armed = true;
		await unifi.switching.ports.list();
		const result = await unifi.dns.forward.set({ domain: "lan.example.com", target: "198.51.100.166" });
		expect(result).toMatchObject({ ok: true, capability: "official" });
		expect(sent(fetch, "PUT", `${POLICIES}/${FORWARD_POLICY_ID}`)).toHaveLength(1);
		expect(sent(fetch, "PUT", "static-dns")).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("errors from forward.set name dns.forward and dns.forward.set", async () => {
		const { state, refuse } = breaker();
		const fetch = mockFetch([refuse(V2), refuse(REST, "GET", 400, BAD_REQUEST), ...restRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		state.on = true;
		await expect(unifi.dns.forward.set({ domain: "lan.example.com", target: "192.0.2.53" })).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE",
			capability: "dns.forward",
			operation: "dns.forward.set"
		});
		await unifi.slothlet.shutdown();
	});

	test("a v2 update that 404s walks to the rest family of the same lane", async () => {
		const { state, refuse } = breaker();
		const fetch = mockFetch([refuse(new RegExp(`${V2}/[^/]+$`), "PUT"), ...restRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		state.on = true;
		const result = await unifi.dns.forward.set({ domain: "lan.example.com", target: "192.0.2.53" });
		expect(result).toMatchObject({
			ok: true,
			capability: "legacy",
			row: { id: "dns.forward.update@legacy:rest-static-dns-id", reason: "fallback" }
		});
		expect(result.attempts.map((a) => [a.row, a.outcome])).toEqual([
			["dns.forward.update@legacy:v2-static-dns-id", "refused"],
			["dns.forward.update@legacy:rest-static-dns-id", "answered"]
		]);
		expect(sent(fetch, "PUT", `${REST}/${FORWARD_ID}`)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("a 5xx on the write stops with writeState unknown and is sent once", async () => {
		const { state, refuse } = breaker();
		const fetch = mockFetch([refuse(new RegExp(`${V2}/[^/]+$`), "PUT", 500), ...restRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		state.on = true;
		await expect(unifi.dns.forward.set({ domain: "lan.example.com", target: "192.0.2.53" })).rejects.toMatchObject({
			status: 500,
			writeState: "unknown"
		});
		expect(sent(fetch, "PUT", "static-dns")).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("a create on the legacy lane goes to v2, and a v2 404 hands it to the rest family", async () => {
		const { state, refuse } = breaker();
		const fetch = mockFetch([refuse(V2, "POST"), ...restRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		state.on = true;
		const result = await unifi.dns.forward.set({ domain: "2.0.192.in-addr.arpa", target: "192.0.2.166" });
		expect(result).toMatchObject({ ok: true, created: true, row: { id: "dns.forward.create@legacy:rest-static-dns" } });
		expect(JSON.parse(sent(fetch, "POST", "rest/static-dns")[0].body)).toEqual({
			enabled: true,
			key: "2.0.192.in-addr.arpa",
			record_type: "forward",
			value: "192.0.2.166"
		});
		await unifi.slothlet.shutdown();
	});

	test("a dry run names the row and the order, and sends no write", async () => {
		const fetch = mockFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		const plan = await unifi.dns.forward.set({ domain: "lan.example.com", target: "198.51.100.166" }, { dryRun: true });
		expect(plan).toMatchObject({
			dryRun: true,
			capability: "official",
			existing: FORWARD_POLICY_ID,
			row: { id: "dns.forward.update@official:dns-policies-id" },
			candidates: ["dns.forward.update@official:dns-policies-id"]
		});
		expect(plan.request.method).toBe("PUT");
		expect(fetch.calls.filter((c) => c.method !== "GET" && !c.pathname.includes("login"))).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a legacy dry run lists the families in walk order", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const plan = await unifi.dns.forward.set({ domain: "host.example.net", target: "198.51.100.53" }, { dryRun: true });
		expect(plan.candidates).toEqual(["dns.forward.create@legacy:v2-static-dns", "dns.forward.create@legacy:rest-static-dns"]);
		expect(plan.request.url).toContain(V2);
		await unifi.slothlet.shutdown();
	});
});

describe("the official-only DNS writes go through the walk and never reach a static-DNS row", () => {
	const POLICY = { type: "A_RECORD", enabled: true, domain: "nas.example.com", ipv4Address: "192.0.2.60" };

	test("create, update and delete report the row that answered", async () => {
		const unifi = await createUnifi({
			baseUrl: CONTROLLER,
			fetch: mockFetch([...officialRoutes(), ...legacyRoutes()]),
			credentials: BOTH_CREDS
		});
		expect(await unifi.dns.records.create(POLICY)).toMatchObject({
			ok: true,
			capability: "official",
			row: { id: "dns.records.create@official:dns-policies" }
		});
		expect(await unifi.dns.records.update(FORWARD_POLICY_ID, POLICY)).toMatchObject({
			row: { id: "dns.records.update@official:dns-policies-id" }
		});
		expect(await unifi.dns.records.delete(FORWARD_POLICY_ID)).toMatchObject({ row: { id: "dns.records.delete@official:dns-policies-id" } });
		await unifi.slothlet.shutdown();
	});

	test("a refused delete is not repeated on a static-DNS row", async () => {
		const { state, refuse } = breaker();
		const fetch = mockFetch([refuse(new RegExp(`${POLICIES}/[^/]+$`), "DELETE"), ...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		state.on = true;
		await expect(unifi.dns.records.delete(FORWARD_POLICY_ID)).rejects.toMatchObject({ status: 404, writeState: "not-applied" });
		expect(sent(fetch, "DELETE", "static-dns")).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a 5xx on a delete stops with writeState unknown", async () => {
		const { state, refuse } = breaker();
		const fetch = mockFetch([refuse(new RegExp(`${POLICIES}/[^/]+$`), "DELETE", 500), ...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		state.on = true;
		await expect(unifi.dns.records.delete(FORWARD_POLICY_ID)).rejects.toMatchObject({ status: 500, writeState: "unknown" });
		expect(sent(fetch, "DELETE", "")).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("dry runs name the row and send nothing", async () => {
		const fetch = mockFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		const mark = fetch.calls.length;
		const plan = await unifi.dns.records.delete(FORWARD_POLICY_ID, { dryRun: true });
		expect(plan).toMatchObject({ dryRun: true, capability: "official", row: { id: "dns.records.delete@official:dns-policies-id" } });
		expect(plan.candidates).toEqual(["dns.records.delete@official:dns-policies-id"]);
		const created = await unifi.dns.records.create(POLICY, { dryRun: true });
		expect(created).toMatchObject({ dryRun: true, row: { id: "dns.records.create@official:dns-policies" } });
		expect(created.request).toMatchObject({ method: "POST", body: POLICY });
		const updated = await unifi.dns.records.update(FORWARD_POLICY_ID, POLICY, { dryRun: true });
		expect(updated).toMatchObject({ dryRun: true, row: { id: "dns.records.update@official:dns-policies-id" } });
		expect(updated.request).toMatchObject({ method: "PUT", body: POLICY });
		expect(fetch.calls.slice(mark).filter((c) => c.method !== "GET" && !c.pathname.includes("login"))).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("an id in the legacy format is refused on the official update and delete routes before any request", async () => {
		const fetch = mockFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		const mark = fetch.calls.length;
		const objectId = "5e5e5e5e5e5e5e5e5e5e5e5e";
		const refused = { name: "ValidationError", code: "VALIDATION_ID_LANE", message: expect.stringContaining("legacy format") };
		await expect(unifi.dns.records.update(objectId, POLICY)).rejects.toMatchObject(refused);
		await expect(unifi.dns.records.update(objectId, POLICY, { dryRun: true })).rejects.toMatchObject(refused);
		await expect(unifi.dns.records.delete(objectId)).rejects.toMatchObject(refused);
		expect(fetch.calls.slice(mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a legacy-only instance refuses all three before any request", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		const mark = fetch.calls.length;
		await expect(unifi.dns.records.create(POLICY)).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		await expect(unifi.dns.records.update(FORWARD_POLICY_ID, POLICY)).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		await expect(unifi.dns.records.delete(FORWARD_POLICY_ID)).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		await expect(unifi.dns.records.delete(FORWARD_POLICY_ID, { dryRun: true })).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		expect(fetch.calls.slice(mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});

describe("the report carries the DNS operations as migrated", () => {
	test("an untried DNS operation is untried, not not-migrated", async () => {
		const unifi = await createUnifi({
			baseUrl: CONTROLLER,
			fetch: mockFetch([...officialRoutes(), ...legacyRoutes()]),
			credentials: BOTH_CREDS
		});
		const operations = (await unifi.capabilities()).operations;
		for (const op of [
			"dns.records.list",
			"dns.records.create",
			"dns.records.update",
			"dns.records.delete",
			"dns.forward.list",
			"dns.forward.create",
			"dns.forward.update"
		]) {
			expect(operations[op].status).toBe("untried");
		}
		await unifi.slothlet.shutdown();
	});
});
