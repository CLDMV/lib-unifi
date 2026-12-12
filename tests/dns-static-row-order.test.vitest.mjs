/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/dns-static-row-order.test.vitest.mjs
 *	@Date: 2026-12-11T00:00:00-08:00 (1796976000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T00:00:00-08:00 (1796976000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The static-DNS row order, pinned for a controller whose Network version is unknown and for known ones (lib-unifi#48, #33 Q11).
 * The order changes only with a documented source or a recording, so these are pins, not a change. The `rest` row has an unbounded Network
 * range and the v2 row starts at 8.2, so a controller whose version is unknown is covered by `rest` only and the walk asks `rest/static-dns`
 * first; v2 comes second, and only when `rest` refuses. A known 8.2+ version covers both rows and v2 (the narrower range) goes first; a known
 * older one covers `rest` only. The forward-domain leaves need a known Network 9 or later on the legacy lane, so they are pinned on the 10.x
 * controllers and shown to send nothing on the others. `dns.records.get/create/update/delete` are official-only and never reach a static-DNS row.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { legacyRoutes, mockFetch, CONTROLLER, LEGACY_ROOT } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const V2 = "/proxy/network/v2/api/site/default/static-dns";
const REST = `${LEGACY_ROOT}/s/default/rest/static-dns`;
const GONE = { statusCode: 404, statusName: "NOT_FOUND", code: "api.not-found", message: "gone" };
const FORWARD_ID = "s1a2b3c4d5e64f7a8b9c0d1e2f3a4b5c";

/** A console whose sysinfo and sites both fail: no Network version is read, so the controller block carries none. */
const NO_VERSION = { sysinfo: null, sites: false, staticDns: false, staticDnsWrite: false };

/** The static-DNS collection `path` answering every verb the leaves use. */
const collection = (path) => [
	{ method: "GET", path, body: fixture("legacy/static-dns") },
	{ method: "POST", path, body: fixture("legacy/static-dns-created") },
	{ method: "PUT", path: new RegExp(`${path}/[^/]+$`), body: fixture("legacy/static-dns-updated") }
];
/** The static-DNS collection `path` refusing every verb with `status`. */
const refused = (path, status) => [
	{ method: "GET", path, status, body: GONE },
	{ method: "POST", path, status, body: GONE },
	{ method: "PUT", path: new RegExp(`${path}/[^/]+$`), status, body: GONE }
];

/** The controllers: what the probe can read of the version, and which collection answers. */
const CONTROLLERS = {
	unknown: { legacy: NO_VERSION, routes: () => [...refused(V2, 404), ...collection(REST)] },
	"unknown, rest refuses": { legacy: NO_VERSION, routes: () => [...refused(REST, 404), ...collection(V2)] },
	"7.3": { legacy: { sysinfo: "sysinfo-7.3" }, routes: () => [] },
	"10.x": { legacy: { sysinfo: "sysinfo-10" }, routes: () => [] },
	"10.x, v2 refuses 404": { legacy: { sysinfo: "sysinfo-10" }, routes: () => [...refused(V2, 404), ...collection(REST)] },
	"10.x, v2 refuses 405": { legacy: { sysinfo: "sysinfo-10" }, routes: () => [...refused(V2, 405), ...collection(REST)] }
};

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

/**
 * Opens an instance, lets the probe finish, then forgets what the probe cached so the leaf's own walk starts from the controller block alone.
 * `calls()` lists the static-DNS requests sent after that point as `METHOD pathname`; `probeCalls` lists the ones the probe sent.
 */
async function open(kind) {
	const { legacy, routes } = CONTROLLERS[kind];
	const fetch = mockFetch([...routes(), ...legacyRoutes(legacy)]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	const caps = await unifi.capabilities();
	const staticCalls = (from) =>
		fetch.calls
			.slice(from)
			.filter((c) => c.pathname.includes("static-dns"))
			.map((c) => `${c.method} ${c.pathname}`);
	const probeCalls = staticCalls(0);
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
	const mark = fetch.calls.length;
	return { unifi, caps, probeCalls, calls: () => staticCalls(mark) };
}

const GET_V2 = `GET ${V2}`;
const GET_REST = `GET ${REST}`;
const NEW_FORWARD = { domain: "host.example.net", target: "198.51.100.53" };
const OLD_FORWARD = { domain: "lan.example.com", target: "192.0.2.53" };

describe("an unknown Network version: rest/static-dns first, v2 only when rest refuses", () => {
	test("the probe read no version", async () => {
		const { unifi, caps } = await open("unknown");
		expect(caps.controller?.network?.version ?? null).toBeNull();
		await unifi.slothlet.shutdown();
	});

	test("dns.records.list asks rest, which answers; v2 is never sent", async () => {
		const { unifi, calls } = await open("unknown");
		expect(await unifi.dns.records.list()).toHaveLength(3);
		expect(calls()).toEqual([GET_REST]);
		expect((await unifi.capabilities()).operations["dns.records.list"]).toMatchObject({
			status: "answered",
			row: "dns.records.list@legacy:rest-static-dns",
			after: []
		});
		await unifi.slothlet.shutdown();
	});

	test("a refusal from rest falls through to v2, which answers", async () => {
		const { unifi, calls } = await open("unknown, rest refuses");
		expect(await unifi.dns.records.list()).toHaveLength(3);
		expect(calls()).toEqual([GET_REST, GET_V2]);
		expect((await unifi.capabilities()).operations["dns.records.list"]).toMatchObject({
			status: "answered",
			row: "dns.records.list@legacy:v2-static-dns",
			reason: "fallback",
			after: ["dns.records.list@legacy:rest-static-dns"]
		});
		await unifi.slothlet.shutdown();
	});

	test("the probe's static-DNS check asks rest first and names the rest family", async () => {
		const { caps, probeCalls } = await open("unknown");
		expect(caps.dns).toMatchObject({ records: "legacy", family: "static-dns:rest" });
		expect(probeCalls).toEqual([GET_REST]);
	});

	test("the forward-domain leaves need a known Network 9 or later: forward.list and forward.set refuse, sending nothing", async () => {
		const { unifi, calls } = await open("unknown");
		await expect(unifi.dns.forward.list()).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "dns.forward" });
		await expect(unifi.dns.forward.set(NEW_FORWARD)).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "dns.forward" });
		await expect(unifi.dns.forward.set(NEW_FORWARD, { dryRun: true })).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		expect(calls()).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});

describe("a known old Network version (7.3): rest/static-dns first, and no v2 request is sent", () => {
	test("the probe read 7.3 and asked rest only", async () => {
		const { unifi, caps, probeCalls } = await open("7.3");
		expect(caps.controller.network.version).toMatch(/^7\.3/);
		expect(caps.dns).toMatchObject({ records: "legacy", family: "static-dns:rest" });
		expect(probeCalls).toEqual([GET_REST]);
		await unifi.slothlet.shutdown();
	});

	test("dns.records.list goes straight to rest", async () => {
		const { unifi, calls } = await open("7.3");
		expect(await unifi.dns.records.list()).toHaveLength(3);
		expect(calls()).toEqual([GET_REST]);
		expect((await unifi.capabilities()).operations["dns.records.list"]).toMatchObject({
			row: "dns.records.list@legacy:rest-static-dns",
			after: []
		});
		await unifi.slothlet.shutdown();
	});

	test("the records match the unknown-version answer from rest", async () => {
		const known = await open("7.3");
		const unknown = await open("unknown");
		expect(await known.unifi.dns.records.list()).toEqual(await unknown.unifi.dns.records.list());
		await known.unifi.slothlet.shutdown();
		await unknown.unifi.slothlet.shutdown();
	});

	test("the forward-domain leaves refuse below Network 9, sending nothing", async () => {
		const { unifi, calls } = await open("7.3");
		await expect(unifi.dns.forward.list()).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "dns.forward" });
		await expect(unifi.dns.forward.set(NEW_FORWARD)).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "dns.forward" });
		expect(calls()).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});

describe("a known 10.x Network version: v2 first, rest never asked while v2 answers", () => {
	test("the probe asked v2 only and named the v2 family", async () => {
		const { unifi, caps, probeCalls } = await open("10.x");
		expect(caps.dns).toMatchObject({ records: "legacy", forward: "legacy", family: "static-dns:v2" });
		expect(probeCalls).toEqual([GET_V2]);
		await unifi.slothlet.shutdown();
	});

	test("dns.records.list reads v2 only", async () => {
		const { unifi, calls } = await open("10.x");
		expect(await unifi.dns.records.list()).toHaveLength(3);
		expect(calls()).toEqual([GET_V2]);
		await unifi.slothlet.shutdown();
	});

	test("dns.forward.list reads v2 only", async () => {
		const { unifi, calls } = await open("10.x");
		expect(await unifi.dns.forward.list()).toEqual([{ domain: "lan.example.com", target: "192.0.2.166", id: FORWARD_ID, enabled: true }]);
		expect(calls()).toEqual([GET_V2]);
		await unifi.slothlet.shutdown();
	});

	test("dns.forward.set create reads v2 and writes v2", async () => {
		const { unifi, calls } = await open("10.x");
		expect(await unifi.dns.forward.set(NEW_FORWARD)).toMatchObject({ ok: true, created: true, capability: "legacy" });
		expect(calls()).toEqual([GET_V2, `POST ${V2}`]);
		await unifi.slothlet.shutdown();
	});

	test("dns.forward.set update reads v2 and writes v2", async () => {
		const { unifi, calls } = await open("10.x");
		expect(await unifi.dns.forward.set(OLD_FORWARD)).toMatchObject({ ok: true, capability: "legacy" });
		expect(calls()).toEqual([GET_V2, `PUT ${V2}/${FORWARD_ID}`]);
		await unifi.slothlet.shutdown();
	});

	test("a dry run lists the create rows v2 first and sends no write", async () => {
		const { unifi, calls } = await open("10.x");
		const plan = await unifi.dns.forward.set(NEW_FORWARD, { dryRun: true });
		expect(plan.candidates).toEqual(["dns.forward.create@legacy:v2-static-dns", "dns.forward.create@legacy:rest-static-dns"]);
		expect(calls().filter((c) => !c.startsWith("GET "))).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});

describe.each(["10.x, v2 refuses 404", "10.x, v2 refuses 405"])("%s: the refused v2 request falls through to rest/static-dns", (kind) => {
	test("the probe asked v2, then rest, and named the rest family", async () => {
		const { unifi, caps, probeCalls } = await open(kind);
		expect(caps.dns).toMatchObject({ records: "legacy", family: "static-dns:rest" });
		expect(probeCalls).toEqual([GET_V2, GET_REST]);
		await unifi.slothlet.shutdown();
	});

	test("dns.records.list sends v2, then rest, and the records match a direct rest answer", async () => {
		const { unifi, calls } = await open(kind);
		const records = await unifi.dns.records.list();
		expect(calls()).toEqual([GET_V2, GET_REST]);
		expect((await unifi.capabilities()).operations["dns.records.list"]).toMatchObject({
			row: "dns.records.list@legacy:rest-static-dns",
			reason: "fallback",
			after: ["dns.records.list@legacy:v2-static-dns"]
		});
		const direct = await open("7.3");
		expect(records).toEqual(await direct.unifi.dns.records.list());
		await unifi.slothlet.shutdown();
		await direct.unifi.slothlet.shutdown();
	});

	test("dns.forward.list sends v2, then rest", async () => {
		const { unifi, calls } = await open(kind);
		expect(await unifi.dns.forward.list()).toHaveLength(1);
		expect(calls()).toEqual([GET_V2, GET_REST]);
		await unifi.slothlet.shutdown();
	});

	test("dns.forward.set create reads v2, then rest, and its own write walks v2 again before rest answers", async () => {
		const { unifi, calls } = await open(kind);
		expect(await unifi.dns.forward.set(NEW_FORWARD)).toMatchObject({ ok: true, created: true });
		expect(calls()).toEqual([GET_V2, GET_REST, `POST ${V2}`, `POST ${REST}`]);
		await unifi.slothlet.shutdown();
	});

	test("dns.forward.set update reads v2, then rest, and writes to rest", async () => {
		const { unifi, calls } = await open(kind);
		expect(await unifi.dns.forward.set(OLD_FORWARD)).toMatchObject({ ok: true });
		expect(calls()).toEqual([GET_V2, GET_REST, `PUT ${REST}/${FORWARD_ID}`]);
		await unifi.slothlet.shutdown();
	});
});

describe("dns.records.get/create/update/delete are official-only: a legacy-only instance never reaches a static-DNS row", () => {
	test.each(["unknown", "7.3", "10.x"])("%s: each refuses and sends no static-DNS request", async (kind) => {
		const { unifi, calls } = await open(kind);
		const body = { type: "A_RECORD", enabled: true, domain: "nas.example.com", ipv4Address: "192.0.2.60" };
		const id = "p2b3c4d5-e6f7-4a8b-9c0d-1e2f3a4b5c6d";
		await expect(unifi.dns.records.get(id)).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		await expect(unifi.dns.records.create(body)).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		await expect(unifi.dns.records.update(id, body)).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		await expect(unifi.dns.records.delete(id)).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		expect(calls()).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});
