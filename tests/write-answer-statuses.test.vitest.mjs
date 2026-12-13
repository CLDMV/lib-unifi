/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/write-answer-statuses.test.vitest.mjs
 *	@Date: 2026-12-13T00:00:00-08:00 (1797139200)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-13T00:00:00-08:00 (1797139200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The answer statuses the review's round-2 mutants needed pinned (lib-unifi#68 r2 E, F, F2, O): a standalone batch's
 * per-row statuses are each row's own (201 then 200), an applied update's and delete's `answer.status` is the console's own (201), and
 * an official write's top-level status is the console's own (201). Hand-written rows, documentation addresses, obviously fake
 * passwords only.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { officialRoutes, legacyRoutes, mockFetch, CONTROLLER, SITE_ID } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const OFFICIAL_CREDS = { apiKey: "doc-api-key" };
const id = (n) => `r1a2b3c4d5e6f7a8b9c0d1${String(n).padStart(2, "0")}`;
const listRoute = (rows) => ({
	method: "GET",
	path: /\/(radius\/users|rest\/(radiususer|account))$/,
	body: { meta: { rc: "ok" }, data: rows }
});
const existing = (n, name) => ({
	_id: id(n),
	name,
	x_password: `example-pass-${name.split("-")[1]}`,
	tunnel_type: 13,
	tunnel_medium_type: 6,
	vlan: 20
});
const wanted = (name, extra = {}) => ({
	name,
	password: `example-pass-${name.split("-")[1]}`,
	vlan: 20,
	tunnelType: 13,
	tunnelMediumType: 6,
	...extra
});

/** The standalone lane's one-POST-per-row create, each row with its own status. */
const rowRoute = (name, status) => ({
	method: "POST",
	path: /\/rest\/account$/,
	match: ({ init }) => JSON.parse(init.body).name === name,
	status,
	body: { meta: { rc: "ok" }, data: [{ _id: `a1a2b3c4d5e6f7a8b9c0d1${name.slice(-1).padStart(2, "0")}`, name }] }
});

async function open({ rows = [existing(1, "user-a"), existing(3, "user-old")], extraRoutes = [], fetch = null } = {}) {
	fetch ??= mockFetch([...extraRoutes, listRoute(rows), ...legacyRoutes({ login: "legacy", sysinfo: null, sites: false })]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	return { unifi, fetch };
}

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

describe("the answer statuses the console sent (lib-unifi#68 r2)", () => {
	test("a standalone batch's results carry each row's own status, 201 then 200", async () => {
		const { unifi } = await open({
			extraRoutes: [rowRoute("row-1", 201), rowRoute("row-2", 200)],
			rows: []
		});
		const result = await unifi.radius.users.create([
			{ name: "row-1", x_password: "example-pass-a" },
			{ name: "row-2", x_password: "example-pass-b" }
		]);
		expect(result.results.map((entry) => entry.status)).toEqual([201, 200]);
		await unifi.slothlet.shutdown();
	});

	test("an applied update answers its own status, 201 included", async () => {
		const { unifi } = await open({
			extraRoutes: [{ method: "PUT", path: new RegExp(`/rest/account/${id(1)}$`), status: 201, body: { meta: { rc: "ok" }, data: [] } }]
		});
		const list = [wanted("user-a", { vlan: 40 })];
		const plan = await unifi.radius.users.sync.plan(list, { prune: true });
		const result = await unifi.radius.users.sync.apply(plan, list);
		const update = result.results.find((entry) => entry.action === "update");
		expect(update).toMatchObject({ status: "applied", answer: { status: 201, body: { meta: { rc: "ok" } } } });
		await unifi.slothlet.shutdown();
	});

	test("an applied delete answers its own status, 201 included", async () => {
		const { unifi } = await open({
			extraRoutes: [{ method: "DELETE", path: new RegExp(`/rest/account/${id(3)}$`), status: 201, body: { meta: { rc: "ok" }, data: [] } }]
		});
		const keep = [wanted("user-a")];
		const plan = await unifi.radius.users.sync.plan(keep, { prune: true });
		const result = await unifi.radius.users.sync.apply(plan, keep);
		const del = result.results.find((entry) => entry.action === "delete");
		expect(del).toMatchObject({ status: "applied", answer: { status: 201, body: { meta: { rc: "ok" } } } });
		await unifi.slothlet.shutdown();
	});

	test("a 204 with no body on an applied update answers { status: 204, body: null } (lib-unifi#68 r2)", async () => {
		// The shared mock cannot answer 204 — undici refuses a body on a null-body status — so a small wrapper answers the applied
		// update itself, with an empty body, the way a console's 204 looks.
		const base = mockFetch([
			listRoute([existing(1, "user-a"), existing(3, "user-old")]),
			...legacyRoutes({ login: "legacy", sysinfo: null, sites: false })
		]);
		const fetch = (url, init) =>
			init?.method === "PUT" && new URL(String(url)).pathname.endsWith(id(1)) ? new Response(null, { status: 204 }) : base(url, init);
		const { unifi } = await open({ fetch });
		const list = [wanted("user-a", { vlan: 40 })];
		const plan = await unifi.radius.users.sync.plan(list, { prune: true });
		const result = await unifi.radius.users.sync.apply(plan, list);
		const update = result.results.find((entry) => entry.action === "update");
		expect(update).toMatchObject({ status: "applied", answer: { status: 204, body: null } });
		await unifi.slothlet.shutdown();
	});

	test("an official write's top-level status is the console's own, 201 included", async () => {
		const post = {
			method: "POST",
			path: new RegExp(`/sites/${SITE_ID}/dns/policies$`),
			status: 201,
			body: fixture("official/dns-policies-page").data[0]
		};
		const fetch = mockFetch([post, ...officialRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: OFFICIAL_CREDS });
		const result = await unifi.dns.records.create({
			type: "A_RECORD",
			enabled: true,
			domain: "nas.example.com",
			ipv4Address: "192.0.2.60",
			ttlSeconds: 300
		});
		expect(result.ok).toBe(true);
		expect(result.status).toBe(201);
		await unifi.slothlet.shutdown();
	});
});
