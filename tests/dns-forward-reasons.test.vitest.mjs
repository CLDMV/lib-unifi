/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/dns-forward-reasons.test.vitest.mjs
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
 * @fileoverview The Forward Domain reasons say the version first (lib-unifi#66): a Network version that was read and is below 9 is
 * `version-too-old` whatever the store did, the official half sets `forwardReason` too (a 404/405 on dns/policies is `version-too-old`
 * when a version below 9 was read, `dns-unread` otherwise; anything else, a failed `/info` included, is `dns-unread`), `dns.forward.set`
 * refuses the same way `dns.forward.list` does, and after the one retry the reason is recomputed from the merged report. Hand-written
 * fixtures and documentation addresses only.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { officialRoutes, legacyRoutes, mockFetch, CONTROLLER, OFFICIAL_ROOT, LEGACY_ROOT, SITE_ID } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const OFFICIAL_CREDS = { apiKey: "doc-api-key" };
const V2 = "/proxy/network/v2/api/site/default/static-dns";
const REST = `${LEGACY_ROOT}/s/default/rest/static-dns`;
const POLICIES = `${OFFICIAL_ROOT}/sites/${SITE_ID}/dns/policies`;
const GONE = { statusCode: 404, statusName: "NOT_FOUND", code: "api.not-found", message: "gone" };
const BAD_REQUEST = { meta: { rc: "error", msg: "api.err.Invalid" } };

/** The static-DNS collection `path` refusing every verb with `status`. */
const refused = (path, status = 404, body = GONE) => [
	{ method: "GET", path, status, body },
	{ method: "POST", path, status, body },
	{ method: "PUT", path: new RegExp(`${path}/[^/]+$`), status, body }
];

const SYSINFO_PATHS = [`${LEGACY_ROOT}/s/default/stat/sysinfo`, "/api/s/default/stat/sysinfo"];
const down = (...paths) => paths.map((path) => ({ path, status: 503, body: "" }));
/** The console sysinfo fixture with `patch` applied, on both paths. */
function consoleSysinfo(patch = {}) {
	const body = fixture("legacy/sysinfo-console");
	body.data = [{ ...body.data[0], ...patch }];
	return SYSINFO_PATHS.map((path) => ({ path, body }));
}

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

describe("the Forward Domain reason says the version first (lib-unifi#66)", () => {
	test("a 7.3 controller whose static-DNS read is refused is version-too-old, not dns-unread", async () => {
		const fetch = mockFetch([
			...refused(V2),
			...refused(REST, 400, BAD_REQUEST),
			...legacyRoutes({ sysinfo: "sysinfo-7.3", staticDns: false, staticDnsWrite: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const caps = await unifi.capabilities();
		expect(caps.version).toBe("7.3.0");
		expect(caps.dns.forward).toBe("none");
		expect(caps.dns.forwardReason).toBe("version-too-old");
		await expect(unifi.dns.forward.list()).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE",
			capability: "dns.forward",
			reason: "version-too-old"
		});
		await unifi.slothlet.shutdown();
	});

	test("an official console whose dns/policies answers 404 says the store could not be read", async () => {
		const fetch = mockFetch(officialRoutes({ policies: false }));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: OFFICIAL_CREDS });
		const caps = await unifi.capabilities();
		expect(caps.official).toBe(true);
		expect(caps.dns.forward).toBe("none");
		expect(caps.dns.forwardReason).toBe("dns-unread");
		await expect(unifi.dns.forward.list()).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE",
			capability: "dns.forward",
			reason: "dns-unread"
		});
		await unifi.slothlet.shutdown();
	});

	test("an official console below 9 whose dns/policies answers 404 says the version is too old", async () => {
		const info = { ...fixture("official/info"), applicationVersion: "8.0.1" };
		const fetch = mockFetch([
			{ method: "GET", path: `${OFFICIAL_ROOT}/info`, body: info },
			...officialRoutes({ policies: false, info: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: OFFICIAL_CREDS });
		const caps = await unifi.capabilities();
		expect(caps.version).toBe("8.0.1");
		expect(caps.dns.forwardReason).toBe("version-too-old");
		await unifi.slothlet.shutdown();
	});

	test("an official console whose dns/policies answers 403 says the store could not be read", async () => {
		const fetch = mockFetch([{ method: "GET", path: POLICIES, status: 403, body: GONE }, ...officialRoutes({ policies: false })]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: OFFICIAL_CREDS });
		const caps = await unifi.capabilities();
		expect(caps.dns.forwardReason).toBe("dns-unread");
		await unifi.slothlet.shutdown();
	});

	test("an official console whose /info fails says the store could not be read", async () => {
		const fetch = mockFetch(officialRoutes({ info: false, policies: false }));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: OFFICIAL_CREDS });
		const caps = await unifi.capabilities();
		expect(caps.official).toBe(false);
		expect(caps.dns.forward).toBe("none");
		expect(caps.dns.forwardReason).toBe("dns-unread");
		await unifi.slothlet.shutdown();
	});
});

describe("dns.forward.set refuses the same way dns.forward.list does (lib-unifi#66)", () => {
	/** Opens one controller and answers what list and set each refuse with. */
	async function refusals(routes, credentials = LEGACY_CREDS) {
		const fetch = mockFetch(routes);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials });
		const caps = await unifi.capabilities();
		const listError = await unifi.dns.forward.list().catch((caught) => caught);
		const setError = await unifi.dns.forward.set({ domain: "example.com", target: "192.0.2.53" }).catch((caught) => caught);
		return { caps, listError, setError, unifi };
	}

	test("on a 7.3 controller with an unreadable store, both say version-too-old with the same message", async () => {
		const { caps, listError, setError, unifi } = await refusals([
			...refused(V2),
			...refused(REST, 400, BAD_REQUEST),
			...legacyRoutes({ sysinfo: "sysinfo-7.3", staticDns: false, staticDnsWrite: false })
		]);
		expect(caps.dns.forwardReason).toBe("version-too-old");
		expect(setError).toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "dns.forward", reason: "version-too-old" });
		expect(setError.message).toBe(listError.message);
		await unifi.slothlet.shutdown();
	});

	test("on an unread version with a store that was read, both say version-unread with the same message", async () => {
		const { caps, listError, setError, unifi } = await refusals([
			...refused(V2),
			// The rest family answers, so the store was read and only the version is missing.
			{ method: "GET", path: REST, body: fixture("legacy/static-dns") },
			...legacyRoutes({ sysinfo: null, sites: false, staticDns: false, staticDnsWrite: false })
		]);
		expect(caps.dns.forwardReason).toBe("version-unread");
		expect(setError).toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "dns.forward", reason: "version-unread" });
		expect(setError.message).toBe(listError.message);
		await unifi.slothlet.shutdown();
	});

	test("on an official console with a missing policies endpoint, both say dns-unread with the same message", async () => {
		const { caps, listError, setError, unifi } = await refusals(officialRoutes({ policies: false }), OFFICIAL_CREDS);
		expect(caps.dns.forwardReason).toBe("dns-unread");
		expect(setError).toMatchObject({ code: "CAPABILITY_UNAVAILABLE", capability: "dns.forward", reason: "dns-unread" });
		expect(setError.message).toBe(listError.message);
		await unifi.slothlet.shutdown();
	});
});

describe("after the one retry the reason is recomputed (lib-unifi#66)", () => {
	test("a retry that reads the version but loses the store no longer says the version is unread", async () => {
		// 1st probe: version 9.3.43 read, the store answers — forward "legacy". The refresh: the version is lost, the store still
		// answers — forward "none", reason "version-unread" (the store was read, the version was not). The retry: the version is read
		// again, the store is refused — the merged report keeps the refresh's dns (the store got worse) and must not keep its
		// "version-unread" reason with the version back.
		const first = [...consoleSysinfo({ version: "9.3.43" }), ...legacyRoutes({ sysinfo: null })];
		const refresh = [...down(...SYSINFO_PATHS), ...legacyRoutes({ sysinfo: null })];
		const retry = [
			...consoleSysinfo({ version: "9.3.43" }),
			...refused(V2),
			...refused(REST, 400, BAD_REQUEST),
			...legacyRoutes({ sysinfo: null, staticDns: false, staticDnsWrite: false })
		];
		const mocks = [mockFetch(first), mockFetch(refresh), mockFetch(retry)];
		let index = 0;
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: (url, init) => mocks[index](url, init), credentials: LEGACY_CREDS });
		const start = await unifi.capabilities();
		expect(start.dns.forward).toBe("legacy");
		index = 1;
		const lost = await unifi.capabilities({ refresh: true });
		expect(lost.version).toBeNull();
		expect(lost.dns.forward).toBe("none");
		expect(lost.dns.forwardReason).toBe("version-unread");
		index = 2;
		const after = await unifi.capabilities();
		expect(after.version).toBe("9.3.43");
		expect(after.dns.forward).toBe("none");
		expect(after.dns.forwardReason).toBe("dns-unread");
		await expect(unifi.dns.forward.list()).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE",
			capability: "dns.forward",
			reason: "dns-unread"
		});
		await unifi.slothlet.shutdown();
	});
});
