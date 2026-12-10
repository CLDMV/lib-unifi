/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/probe-snapshot.test.vitest.mjs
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
 * @fileoverview The capability probe builds its report from the settings captured when the instance was composed (site, which
 * credentials exist, the TLS summary), not from the call context: a `context.run` override cannot change what is probed, what the cached
 * report says, or which site the logged-in reads go to. Hand-written routes and documentation values only.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { transportsFor } from "../src/lib/registry.mjs";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { username: "digby", password: "doc-password" };

/** Runs `capabilities({ refresh: true })` inside a call context that overrides some `unifi` settings. */
async function refreshWithOverride(unifi, override) {
	const ctx = await unifi.slothlet.context.get();
	return unifi.slothlet.context.run({ unifi: { ...ctx.unifi, ...override } }, () => unifi.capabilities({ refresh: true }));
}

const urlsOf = (fetch) => fetch.calls.map((call) => call.url);

describe("the probe takes its inputs from a snapshot captured at compose time", () => {
	test("an override of site, hasApiKey, hasLegacy and tls neither changes the cached report nor redirects the reads", async () => {
		const fetch = mockFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key", legacy: LEGACY_CREDS } });
		const before = await unifi.capabilities();
		expect(before.official).toBe(true);
		fetch.calls.length = 0;

		await refreshWithOverride(unifi, { site: "other-site", hasApiKey: false, hasLegacy: false, tls: { spkiPins: 3, pinned: true } });
		const after = await unifi.capabilities();

		expect(after.official).toBe(true);
		expect(after.networks).toBe(before.networks);
		expect(after.clients).toBe(before.clients);
		expect(after.tls).toEqual(before.tls);
		expect(after.authError).toBe(null);
		// The refresh still probed both halves, on the configured site.
		expect(fetch.calls.length).toBeGreaterThan(0);
		expect(urlsOf(fetch).filter((url) => url.includes("other-site"))).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("an override that claims an API key does not make the probe use one it was not composed with", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { legacy: LEGACY_CREDS } });
		fetch.calls.length = 0;
		const report = await refreshWithOverride(unifi, { hasApiKey: true });
		expect(report.official).toBe(false);
		expect(report.officialError).toBe(null);
		expect(urlsOf(fetch).filter((url) => url.includes("/integration/"))).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});

describe("the probe.inputs answer", () => {
	test("holds the non-secret snapshot only, and is refused after shutdown", async () => {
		const fetch = mockFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key", legacy: LEGACY_CREDS } });
		const ctx = await unifi.slothlet.context.get();
		const entry = transportsFor(ctx.unifi.handle);
		const inputs = await entry.call("probe.inputs");
		expect(Object.keys(inputs).sort()).toEqual(["hasApiKey", "hasLegacy", "officialBase", "site", "tls"]);
		expect(inputs).toMatchObject({ site: "default", hasApiKey: true, hasLegacy: true, tls: { spkiPins: null, pinned: false } });
		const text = JSON.stringify(inputs);
		for (const secret of ["doc-api-key", "doc-password", "digby", "Cookie", "password", "apiKey"]) expect(text).not.toContain(secret);
		await unifi.slothlet.shutdown();
		await expect(entry.call("probe.inputs")).rejects.toMatchObject({ code: "TRANSPORT_NOT_REGISTERED" });
	});
});
