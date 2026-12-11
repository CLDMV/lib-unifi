/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/instance-binding.test.vitest.mjs
 *	@Date: 2026-12-10T03:19:13-08:00 (1796901553)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-10T03:19:17-08:00 (1796901557)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
/**
 * @fileoverview The registry entry answers only the slothlet instance it was bound under. The handle the leaves look it up with comes from
 * the context, which a caller can change (`context.run` with another handle, or an assignment on `context.unifi`); a handle taken from
 * another instance must not reach that instance's controller, credentials, site, probe or caches. The call is refused and nothing is sent
 * on either instance's fetch. Also: the snapshot is read once at the top of `capabilities()`, so an instance that shuts down while the
 * report is being built still answers it. Hand-written routes and documentation values only.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const BOTH = { apiKey: "doc-api-key", legacy: { username: "digby", password: "doc-password" } };
const routes = () => [...officialRoutes(), ...legacyRoutes()];

/** Two composed, warmed instances with a fetch each; the call logs are cleared. */
async function pair() {
	const fetchA = mockFetch(routes());
	const fetchB = mockFetch(routes());
	const a = await createUnifi({ baseUrl: CONTROLLER, fetch: fetchA, credentials: BOTH });
	const b = await createUnifi({ baseUrl: "https://198.51.100.7", fetch: fetchB, credentials: BOTH, site: "example-site" });
	await a.capabilities();
	await b.capabilities().catch(() => {});
	fetchA.calls.length = 0;
	fetchB.calls.length = 0;
	return { a, b, fetchA, fetchB };
}

const handleOf = async (unifi) => (await unifi.slothlet.context.get()).unifi.handle;
const REFUSED = { code: "TRANSPORT_NOT_REGISTERED" };

describe("a handle from another instance is refused", () => {
	test("a context.run that swaps in B's handle: A's leaves refuse and neither fetch is touched", async () => {
		const { a, b, fetchA, fetchB } = await pair();
		const ctxA = await a.slothlet.context.get();
		const handleB = await handleOf(b);
		const swapped = (fn) => a.slothlet.context.run({ unifi: { ...ctxA.unifi, handle: handleB } }, fn);
		await expect(swapped(() => a.networks.list())).rejects.toMatchObject(REFUSED);
		await expect(swapped(() => a.capabilities())).rejects.toMatchObject(REFUSED);
		await expect(swapped(() => a.clients.list())).rejects.toMatchObject(REFUSED);
		expect(fetchA.calls).toEqual([]);
		expect(fetchB.calls).toEqual([]);
		await a.slothlet.shutdown();
		await b.slothlet.shutdown();
	});

	test("assigning B's handle onto A's context: A's leaves refuse, and A works again once it is put back", async () => {
		const { a, b, fetchA, fetchB } = await pair();
		const ctxA = await a.slothlet.context.get();
		const handleA = ctxA.unifi.handle;
		ctxA.unifi.handle = await handleOf(b);
		await expect(a.networks.list()).rejects.toMatchObject(REFUSED);
		await expect(a.capabilities({ refresh: true })).rejects.toMatchObject(REFUSED);
		expect(fetchA.calls).toEqual([]);
		expect(fetchB.calls).toEqual([]);
		ctxA.unifi.handle = handleA;
		expect((await a.networks.list()).length).toBeGreaterThan(0);
		await a.slothlet.shutdown();
		await b.slothlet.shutdown();
	});
});

describe("a normal call still finds its own entry", () => {
	test("a plain call, a context.run that keeps the handle, and two instances side by side", async () => {
		const { a, b, fetchA, fetchB } = await pair();
		expect((await a.networks.list()).length).toBeGreaterThan(0);
		const ctxA = await a.slothlet.context.get();
		const inRun = await a.slothlet.context.run({ unifi: { ...ctxA.unifi } }, () => a.networks.list());
		expect(inRun.length).toBeGreaterThan(0);
		expect(fetchA.calls.length).toBeGreaterThan(0);
		expect(fetchB.calls).toEqual([]);
		fetchA.calls.length = 0;
		await b.capabilities({ refresh: true }).catch(() => {});
		expect(fetchB.calls.length).toBeGreaterThan(0);
		expect(fetchA.calls).toEqual([]);
		await a.slothlet.shutdown();
		await b.slothlet.shutdown();
	});

	test("after reload (plain, twice, and keeping the id) and after restart, the instance answers and still refuses a foreign handle", async () => {
		const { a, b, fetchA, fetchB } = await pair();
		const steps = [
			() => a.slothlet.reload(),
			() => a.slothlet.reload(),
			() => a.slothlet.reload({ keepInstanceID: true }),
			() => a.slothlet.restart(),
			() => a.slothlet.reload()
		];
		for (const [index, step] of steps.entries()) {
			await step();
			expect((await a.networks.list()).length, `step ${index}`).toBeGreaterThan(0);
			const ctxA = await a.slothlet.context.get();
			const handleB = await handleOf(b);
			fetchA.calls.length = 0;
			fetchB.calls.length = 0;
			await expect(
				a.slothlet.context.run({ unifi: { ...ctxA.unifi, handle: handleB } }, () => a.networks.list()),
				`step ${index}`
			).rejects.toMatchObject(REFUSED);
			expect(fetchA.calls, `step ${index}`).toEqual([]);
			expect(fetchB.calls, `step ${index}`).toEqual([]);
		}
		await a.slothlet.shutdown();
		await b.slothlet.shutdown();
	});
});

describe("capabilities() reads the snapshot once, up front", () => {
	test("an instance that shuts down while the report is built still answers it", async () => {
		const fetch = mockFetch(routes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH });
		await unifi.capabilities();
		const pending = unifi.capabilities();
		const down = unifi.slothlet.shutdown();
		const report = await pending;
		await down;
		expect(report.official).toBe(true);
		expect(report.enrich.enabled).toBe(true);
	});
});
