/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/forward-reason-pins.test.vitest.mjs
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
 * @fileoverview The Forward Domain reason pins the review's round-2 mutants needed (lib-unifi#68 r2 S1, P, S, V): a refused legacy
 * login still says `dns-unread` (matching what `dns.forward.list` refuses with), the official 405 is `version-too-old` below 9, a
 * legacy store found after an official 403 clears the reason, and a retry that reads a below-9 version after a refresh that lost it
 * says `version-too-old`. Hand-written fixtures and documentation addresses only.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { officialRoutes, legacyRoutes, mockFetch, CONTROLLER, OFFICIAL_ROOT, LEGACY_ROOT, SITE_ID } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const OFFICIAL_CREDS = { apiKey: "doc-api-key" };
const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const BOTH_CREDS = { apiKey: "doc-api-key", legacy: { username: "digby", password: "doc-password" } };
const V2 = "/proxy/network/v2/api/site/default/static-dns";
const REST = `${LEGACY_ROOT}/s/default/rest/static-dns`;
const POLICIES = `${OFFICIAL_ROOT}/sites/${SITE_ID}/dns/policies`;
const GONE = { statusCode: 404, statusName: "NOT_FOUND", code: "api.not-found", message: "gone" };
const BAD_REQUEST = { meta: { rc: "error", msg: "api.err.Invalid" } };

const refused = (path, status = 404, body = GONE) => [
	{ method: "GET", path, status, body },
	{ method: "POST", path, status, body },
	{ method: "PUT", path: new RegExp(`${path}/[^/]+$`), status, body }
];

const SYSINFO_PATHS = [`${LEGACY_ROOT}/s/default/stat/sysinfo`, "/api/s/default/stat/sysinfo"];
const down = (...paths) => paths.map((path) => ({ path, status: 503, body: "" }));
function consoleSysinfo(patch = {}) {
	const body = fixture("legacy/sysinfo-console");
	body.data = [{ ...body.data[0], ...patch }];
	return SYSINFO_PATHS.map((path) => ({ path, body }));
}
/** The legacy routes with the sysinfo paths answered by `consoleSysinfo` and everything else down. */
const legacyBare = () => legacyRoutes({ sysinfo: null, sites: false, staticDns: false, staticDnsWrite: false });

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

describe("the Forward Domain reason when nothing could be probed (lib-unifi#68 r2 S1)", () => {
	test("a legacy console whose both logins are refused says dns-unread, matching the refusal", async () => {
		const fetch = mockFetch([
			{ method: "POST", path: /\/api\/auth\/login$/, status: 503, body: "" },
			{ method: "POST", path: /\/api\/login$/, status: 503, body: "" },
			...legacyBare()
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const caps = await unifi.capabilities();
		expect(caps.authError).toMatchObject({ code: "AUTH_LOGIN_FAILED" });
		expect(caps.dns.forward).toBe("none");
		expect(caps.dns.forwardReason).toBe("dns-unread");
		await expect(unifi.dns.forward.list()).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE",
			capability: "dns.forward",
			reason: "dns-unread"
		});
		await unifi.slothlet.shutdown();
	});
});

describe("the official half's reason details (lib-unifi#68 r2 P, S)", () => {
	test("an official console below 9 whose dns/policies answers 405 says the version is too old", async () => {
		const info = { ...fixture("official/info"), applicationVersion: "8.0.1" };
		const fetch = mockFetch([
			{ method: "GET", path: `${OFFICIAL_ROOT}/info`, body: info },
			{ method: "GET", path: POLICIES, status: 405, body: GONE },
			...officialRoutes({ policies: false, info: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: OFFICIAL_CREDS });
		const caps = await unifi.capabilities();
		expect(caps.version).toBe("8.0.1");
		expect(caps.dns.forwardReason).toBe("version-too-old");
		await unifi.slothlet.shutdown();
	});

	test("a legacy store found after an official 403 clears the reason", async () => {
		const fetch = mockFetch([
			{ method: "GET", path: POLICIES, status: 403, body: GONE },
			...officialRoutes({ policies: false }),
			{ method: "GET", path: REST, body: fixture("legacy/static-dns") },
			...consoleSysinfo({ version: "10.5.67" }),
			...legacyBare()
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		const caps = await unifi.capabilities();
		expect(caps.dns.forward).toBe("legacy");
		expect(caps.dns.forwardReason).toBeNull();
		await unifi.slothlet.shutdown();
	});
});

describe("the retry's recomputed reason (lib-unifi#68 r2 V)", () => {
	test("a retry that reads a below-9 version after a refresh that lost it says version-too-old", async () => {
		// 1st probe: version 9.3.43, the store answers — forward "legacy". The refresh: the version is lost, the store still answers —
		// "none" with "version-unread". The retry: the version is read as 8.0.1 (below the 9 Forward Domain needs) and the store is
		// refused — the merged report recomputes the reason, and the version wins: "version-too-old".
		const store = { method: "GET", path: REST, body: fixture("legacy/static-dns") };
		const first = [...consoleSysinfo({ version: "9.3.43" }), store, ...legacyBare()];
		const refresh = [...down(...SYSINFO_PATHS), store, ...legacyBare()];
		const retry = [...consoleSysinfo({ version: "8.0.1" }), ...refused(V2), ...refused(REST, 400, BAD_REQUEST), ...legacyBare()];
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
		expect(after.version).toBe("8.0.1");
		expect(after.dns.forward).toBe("none");
		expect(after.dns.forwardReason).toBe("version-too-old");
		await unifi.slothlet.shutdown();
	});
});
