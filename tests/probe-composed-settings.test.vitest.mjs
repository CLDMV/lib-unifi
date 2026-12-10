/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/probe-composed-settings.test.vitest.mjs
 *	@Date: 2026-12-09T20:03:20-08:00 (1796875400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T20:03:55-08:00 (1796875435)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { transportsFor } from "../src/lib/registry.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };

/** The detected device type, read from the instance's session metadata through its registry entry. */
async function detectedType(unifi) {
	const ctx = await unifi.slothlet.context.get();
	const entry = transportsFor(ctx.unifi.handle);
	return (await entry.call("session.meta", { table: "legacy" })).deviceType;
}

/** Runs `capabilities({ refresh: true })` inside a call context that overrides some `unifi` settings. */
async function probeWithOverride(unifi, override) {
	const ctx = await unifi.slothlet.context.get();
	return unifi.slothlet.context.run({ unifi: { ...ctx.unifi, ...override } }, () => unifi.capabilities({ refresh: true }));
}

/** Paths a mock fetch was asked for. */
const pathsOf = (fetch) => fetch.calls.map((call) => new URL(call.url).pathname);

describe("the capability probe takes timeoutMs and fetch from the composed settings", () => {
	test("a context timeoutMs the platform would reject does not stop the UDM detection", async () => {
		const fetch = mockFetch(legacyRoutes({ udmProbe: true }));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await probeWithOverride(unifi, { timeoutMs: 2 ** 32 });
		expect(pathsOf(fetch)).toContain("/proxy/network/api");
		expect(await detectedType(unifi)).toBe("udm");
		await unifi.slothlet.shutdown();
	});

	test("a context fetch is not used by the probe's detection requests", async () => {
		const fetch = mockFetch(legacyRoutes({ udmProbe: true }));
		const other = mockFetch([]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await probeWithOverride(unifi, { fetch: other });
		expect(other.calls).toHaveLength(0);
		expect(pathsOf(fetch)).toContain("/proxy/network/api");
		expect(await detectedType(unifi)).toBe("udm");
		await unifi.slothlet.shutdown();
	});

	test("the composed timeoutMs bounds the detection requests, not a longer context timeoutMs", async () => {
		const base = mockFetch(legacyRoutes({ udmProbe: true }));
		// The two detection routes hang until the signal fires; everything else answers.
		const hangOnDetection = (url, init = {}) => {
			const pathname = new URL(String(url)).pathname;
			if (pathname !== "/proxy/network/api" && pathname !== "/proxy/protect/api") return base(url, init);
			return new Promise((_, reject) => {
				init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "TimeoutError")), { once: true });
			});
		};
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: hangOnDetection, credentials: LEGACY_CREDS, timeoutMs: 50 });
		const startedAt = Date.now();
		await probeWithOverride(unifi, { timeoutMs: 600000 });
		expect(Date.now() - startedAt).toBeLessThan(3000);
		// Neither detection answered in time, so the sysinfo value stands.
		expect(await detectedType(unifi)).toBe("UDMPRO");
		await unifi.slothlet.shutdown();
	}, 8000);

	test("the composed settings still drive detection when nothing is overridden", async () => {
		const fetch = mockFetch(legacyRoutes({ udmProbe: false, nvrProbe: true }));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		expect(pathsOf(fetch)).toEqual(expect.arrayContaining(["/proxy/network/api", "/proxy/protect/api"]));
		expect(await detectedType(unifi)).toBe("nvr");
		await unifi.slothlet.shutdown();
	});
});
