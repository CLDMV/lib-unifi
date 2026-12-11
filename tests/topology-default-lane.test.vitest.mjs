/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/topology-default-lane.test.vitest.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-10T00:00:00-08:00 (1796889600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The lane `topology.build` reads when it is not given one (lib-unifi#33). It follows the probe's legacy login
 * (`capabilities().legacyLogin`), not the deprecated `endpointVersion`, and picks the same lane the library always picked in every case
 * below: this file passes unchanged on the commit before the change (the characterization rows) except for the `legacyLogin` report field.
 * Hand-written routes from the shared fixtures; documentation values only.
 */

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY = { legacy: { username: "digby", password: "doc-password" } };
const OFFICIAL = { apiKey: "doc-api-key" };
const BOTH = { ...OFFICIAL, ...LEGACY };
const refuse = (status) => ({ status, body: { meta: { rc: "error", msg: "api.err.Doc" }, data: [] } });
const loginRefused = [
	{ method: "POST", path: "/api/auth/login", ...refuse(401) },
	{ method: "POST", path: "/api/login", ...refuse(401) }
];

/** What the default build did: the lane its devices came from, or "rejected". */
async function outcome({ routes, credentials }) {
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(routes), credentials });
	try {
		const report = await unifi.capabilities();
		const tree = await unifi.topology.build({ enrich: false });
		return { lane: tree.sources.devices, sources: tree.sources, legacyLogin: report.legacyLogin };
	} catch (err) {
		return { lane: "rejected", code: err?.code, legacyLogin: (await unifi.capabilities()).legacyLogin };
	} finally {
		await unifi.slothlet.shutdown();
	}
}

const refusedLegacy = (name, status = 404) => [{ path: new RegExp(`/(${name})$`), ...refuse(status) }];

const CASES = [
	{ name: "legacy only, every read ok", credentials: LEGACY, routes: legacyRoutes(), lane: "legacy", legacyLogin: true },
	{ name: "official only", credentials: OFFICIAL, routes: officialRoutes(), lane: "official", legacyLogin: false },
	{
		name: "both lanes, every read ok",
		credentials: BOTH,
		routes: [...legacyRoutes(), ...officialRoutes()],
		lane: "legacy",
		legacyLogin: true
	},
	{
		name: "login refused, official ok",
		credentials: BOTH,
		routes: [...loginRefused, ...legacyRoutes({ login: "none" }), ...officialRoutes()],
		lane: "official",
		legacyLogin: false
	},
	{
		name: "login refused, no official surface",
		credentials: LEGACY,
		routes: [...loginRefused, ...legacyRoutes({ login: "none" })],
		lane: "rejected",
		code: "CAPABILITY_UNAVAILABLE",
		legacyLogin: false
	},
	{
		name: "login ok, networks read 404, official ok",
		credentials: BOTH,
		routes: [...refusedLegacy("rest/networkconf"), ...legacyRoutes(), ...officialRoutes()],
		lane: "legacy",
		sources: { devices: "legacy", clients: "legacy", networks: "unavailable" },
		legacyLogin: true
	},
	{
		name: "login ok, clients read 404, official ok",
		credentials: BOTH,
		routes: [...refusedLegacy("stat/sta"), ...legacyRoutes(), ...officialRoutes()],
		lane: "legacy",
		sources: { devices: "legacy", clients: "unavailable", networks: "legacy" },
		legacyLogin: true
	},
	{
		name: "login ok, clients read 404, legacy only",
		credentials: LEGACY,
		routes: [...refusedLegacy("stat/sta"), ...legacyRoutes()],
		lane: "legacy",
		sources: { devices: "legacy", clients: "unavailable", networks: "legacy" },
		legacyLogin: true
	},
	{
		name: "login ok, devices read 404, official ok",
		credentials: BOTH,
		routes: [...refusedLegacy("stat/device"), ...legacyRoutes(), ...officialRoutes()],
		lane: "rejected",
		code: "API_ERROR",
		legacyLogin: true
	},
	{
		name: "official partly down, legacy ok",
		credentials: BOTH,
		routes: [...legacyRoutes(), ...officialRoutes({ clients: false, networks: false })],
		lane: "legacy",
		legacyLogin: true
	},
	{
		name: "unknown version (no sysinfo, sites or bootstrap)",
		credentials: LEGACY,
		routes: legacyRoutes({ sysinfo: null, sites: false }),
		lane: "legacy",
		legacyLogin: true
	}
];

describe("topology.build default lane", () => {
	for (const { name, credentials, routes, lane, sources, code, legacyLogin } of CASES) {
		test(`${name}: ${lane}`, async () => {
			const result = await outcome({ routes, credentials });
			expect(result.lane).toBe(lane);
			if (sources) expect(result.sources).toEqual(sources);
			if (lane === "rejected") expect(result.code).toBe(code);
			expect(result.legacyLogin).toBe(legacyLogin);
		});
	}

	test("{ lane } still overrides the default", async () => {
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch([...legacyRoutes(), ...officialRoutes()]), credentials: BOTH });
		const tree = await unifi.topology.build({ lane: "official", enrich: false });
		expect(tree.sources.devices).toBe("official");
		await unifi.slothlet.shutdown();
	});

	test("lane: legacy reads the legacy rows on a both-lanes instance", async () => {
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch([...officialRoutes(), ...legacyRoutes()]), credentials: BOTH });
		const tree = await unifi.topology.build({ lane: "legacy", enrich: false });
		expect(tree.sources.devices).toBe("legacy");
		await unifi.slothlet.shutdown();
	});

	test("a forced legacy lane the credentials cannot serve is CAPABILITY_UNAVAILABLE", async () => {
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(officialRoutes()), credentials: OFFICIAL });
		await expect(unifi.topology.build({ lane: "legacy", enrich: false })).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		await unifi.slothlet.shutdown();
	});

	test("a forced official lane the credentials cannot serve is CAPABILITY_UNAVAILABLE", async () => {
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(legacyRoutes()), credentials: LEGACY });
		await expect(unifi.topology.build({ lane: "official", enrich: false })).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		await unifi.slothlet.shutdown();
	});
});

describe("the lane decisions read legacyLogin, never the deprecated endpointVersion", () => {
	const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
	const codeOnly = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

	test("topology/build.mjs", () => {
		expect(codeOnly(read("src/api/topology/build.mjs"))).not.toContain("endpointVersion");
		expect(codeOnly(read("src/api/topology/build.mjs"))).toContain("legacyLogin");
	});

	test.each([
		["requireLegacy", /export async function requireLegacy[\s\S]*?\n}\n/],
		["the ignoreVerdict walk context", /const lanes = ignoreVerdict[\s\S]*?: lanesForOp\(report, op\);/],
		["legacyUnavailable", /function legacyUnavailable[\s\S]*?\n}\n/]
	])("crud.mjs %s", (_name, pattern) => {
		const body = codeOnly(read("src/lib/crud.mjs")).match(pattern)?.[0];
		expect(body).toBeTruthy();
		expect(body).not.toContain("endpointVersion");
		expect(body).toContain("legacyLogin");
	});
});
