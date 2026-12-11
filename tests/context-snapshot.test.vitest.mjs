/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/context-snapshot.test.vitest.mjs
 *	@Date: 2026-12-10T03:19:13-08:00 (1796901553)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T19:58:33-08:00 (1796961513)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
/**
 * @fileoverview One instance serves one site: every leaf and transport reads the site and the other settings from the snapshot taken when
 * the instance was composed, never from the mutable call context. Mutating `context.unifi` after compose, or running inside a
 * `context.run` override, moves no request and changes no capability report. A normal caller who never touches the context sees the same
 * wire as before. Hand-written routes and documentation values only.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { officialUrl } from "../src/lib/transport/official.mjs";
import { officialRoutes, legacyRoutes, mockFetch, CONTROLLER, OFFICIAL_ROOT } from "./helpers/routes.mjs";
import { WIRE } from "./helpers/context-snapshot-wire.mjs";

const LEGACY = { legacy: { username: "digby", password: "doc-password" } };
const OFFICIAL = { apiKey: "doc-api-key" };
const BOTH = { ...OFFICIAL, ...LEGACY };
const LEGACY_NETWORK = "11111111222243338444555555555555";
const OFFICIAL_NETWORK = "11111111-2222-4333-8444-555555555555";

/** Every request one test's fetch saw, as `METHOD path?query` with its count, sorted. */
function wire(fetch) {
	const counts = {};
	for (const call of fetch.calls) {
		const url = new URL(call.url);
		const key = `${call.method} ${url.pathname}${url.search}`;
		counts[key] = (counts[key] ?? 0) + 1;
	}
	return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)));
}

const urlsOf = (fetch) => fetch.calls.map((call) => call.url);
const mentioning = (fetch, text) => urlsOf(fetch).filter((url) => url.includes(text));

/** The leaves the wire characterization drives, in order. */
const steps = (unifi, networkId) => ({
	"networks.list": () => unifi.networks.list(),
	"networks.update": () => unifi.networks.update(networkId, { dns: ["192.0.2.166"] }),
	"clients.list": () => unifi.clients.list(),
	"devices.list": () => unifi.devices.list(),
	"dns.records.list": () => unifi.dns.records.list(),
	"radius.users.list": () => unifi.radius.users.list(),
	"topology.build": () => unifi.topology.build()
});

/** Assigns onto the live `context.unifi` object the leaves used to read. */
async function mutate(unifi, patch) {
	const ctx = await unifi.slothlet.context.get();
	Object.assign(ctx.unifi, patch);
}

/** Runs `fn` inside a `context.run` that overrides some `unifi` settings. */
async function within(unifi, patch, fn) {
	const ctx = await unifi.slothlet.context.get();
	return unifi.slothlet.context.run({ unifi: { ...ctx.unifi, ...patch } }, fn);
}

const OTHER = { site: "other-site" };

describe("a normal caller sees the same wire", () => {
	for (const [lane, routes, credentials, networkId] of [
		["legacy", legacyRoutes(), LEGACY, LEGACY_NETWORK],
		["official", officialRoutes(), OFFICIAL, OFFICIAL_NETWORK],
		["both", [...officialRoutes(), ...legacyRoutes()], BOTH, OFFICIAL_NETWORK]
	]) {
		test(`${lane}: networks.list/update, clients, devices, dns, radius and topology send what they always sent`, async () => {
			const fetch = mockFetch(routes);
			const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials });
			for (const [name, run] of Object.entries(steps(unifi, networkId))) {
				fetch.calls.length = 0;
				const expected = WIRE[lane][name];
				if (expected.ok) await run();
				else await expect(run()).rejects.toMatchObject({ code: expected.code });
				expect(wire(fetch), `${lane} ${name}`).toEqual(expected.wire);
			}
			await unifi.slothlet.shutdown();
		});
	}
});

/** The report parts that say what the instance does, without the timings the walk records. */
const describing = (report) => ({
	site: report.site,
	networks: report.networks,
	operations: Object.fromEntries(
		Object.entries(report.operations).map(([name, op]) => [name, { status: op.status, row: op.row, planned: op.planned }])
	)
});

/**
 * One instance: probe, list the networks, then (optionally under a context change) list again, update a network for real and read the
 * report. Everything it saw on the wire after the change comes back with the answers, so a changed run can be compared with a control.
 */
async function scenario(routes, credentials, networkId, change) {
	const fetch = mockFetch(routes);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials });
	await unifi.capabilities();
	await unifi.networks.list();
	fetch.calls.length = 0;
	const body = async () => ({
		listed: await unifi.networks.list(),
		updated: await unifi.networks.update(networkId, { dns: ["192.0.2.166"] }),
		report: describing(await unifi.capabilities())
	});
	// The answers carry the walk's attempt timings (`ms`), which differ by a millisecond between two runs.
	const answers = JSON.parse(JSON.stringify(await change(unifi, body), (key, value) => (key === "ms" ? undefined : value)));
	const seen = { answers, wire: wire(fetch), other: mentioning(fetch, "other-site") };
	await unifi.slothlet.shutdown();
	return seen;
}

const control = (unifi, body) => body();
const mutated = async (unifi, body) => {
	await mutate(unifi, OTHER);
	return body();
};
const overridden = (unifi, body) => within(unifi, OTHER, body);

describe("mutating context.unifi after compose moves nothing", () => {
	for (const [lane, routes, credentials, networkId] of [
		["legacy", legacyRoutes(), LEGACY, LEGACY_NETWORK],
		["official", officialRoutes(), OFFICIAL, OFFICIAL_NETWORK]
	]) {
		test(`${lane}: networks.list, networks.update and capabilities match a control that was never touched`, async () => {
			const base = await scenario(routes, credentials, networkId, control);
			const changed = await scenario(routes, credentials, networkId, mutated);
			expect(changed.other).toEqual([]);
			expect(changed.wire).toEqual(base.wire);
			expect(changed.answers).toEqual(base.answers);
		});
	}

	test("the enrich setting and the base URL are composed too", async () => {
		const fetch = mockFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH });
		expect((await unifi.capabilities()).enrich.enabled).toBe(true);
		const listed = await unifi.networks.list();
		await mutate(unifi, { enrich: false, baseUrl: "https://198.51.100.9" });
		expect((await unifi.capabilities()).enrich.enabled).toBe(true);
		expect(await unifi.networks.list()).toEqual(listed);
		expect(mentioning(fetch, "198.51.100.9")).toEqual([]);
		await unifi.slothlet.shutdown();

		const off = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(officialRoutes()), credentials: OFFICIAL, enrich: false });
		await mutate(off, { enrich: true });
		expect((await off.capabilities()).enrich.enabled).toBe(false);
		await off.slothlet.shutdown();
	});
});

describe("a context.run override moves nothing", () => {
	for (const [lane, routes, credentials, networkId] of [
		["legacy", legacyRoutes(), LEGACY, LEGACY_NETWORK],
		["official", officialRoutes(), OFFICIAL, OFFICIAL_NETWORK]
	]) {
		test(`${lane}: networks.list, networks.update and capabilities inside the run match a control without one`, async () => {
			const base = await scenario(routes, credentials, networkId, control);
			const changed = await scenario(routes, credentials, networkId, overridden);
			expect(changed.other).toEqual([]);
			expect(changed.wire).toEqual(base.wire);
			expect(changed.answers).toEqual(base.answers);
		});
	}

	test("the enrich setting and the base URL inside the run are the composed ones", async () => {
		const fetch = mockFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH });
		const listed = await unifi.networks.list();
		await within(unifi, { enrich: false, baseUrl: "https://198.51.100.9" }, async () => {
			expect((await unifi.capabilities()).enrich.enabled).toBe(true);
			expect(await unifi.networks.list()).toEqual(listed);
		});
		expect(mentioning(fetch, "198.51.100.9")).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("officialUrl joins the composed base, not the overridden one", async () => {
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch([]), credentials: OFFICIAL });
		await within(unifi, { baseUrl: "https://198.51.100.9", officialBase: "/elsewhere" }, async () => {
			expect(officialUrl("/info")).toBe(`${CONTROLLER}${OFFICIAL_ROOT}/info`);
		});
		await unifi.slothlet.shutdown();
	});
});
