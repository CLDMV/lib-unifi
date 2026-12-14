/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/probe-family-close.test.vitest.mjs
 *	@Date: 2026-12-13T00:00:00-08:00 (1765622400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-13T00:00:00-08:00 (1765622400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A 401 or 403 is a certain close, with no exception (lib-unifi#63 step 7a, the parked question settled r2 M7): in the
 * family check, a refusal that names the session or the permission closes the verdict even when an earlier row answered wrong data.
 * Wrong data proves nothing either way, and the design's close rule lists 401/403 without an exception — nothing lets an uncertain
 * signal override a certain one. Hand-written fixtures and documentation values only.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { rowCache, walkLog, idLanes } from "../src/lib/session.mjs";
import { legacyRoutes, mockFetch, CONTROLLER, LEGACY_ROOT } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const OS_V2 = "/proxy/network/v2/api/site/default/static-dns";
const OS_REST = `${LEGACY_ROOT}/s/default/rest/static-dns`;
const HTML = "<html><body>oops CTRLTEXT example-pass-a</body></html>";
const GONE = { statusCode: 404, statusName: "NOT_FOUND", code: "api.not-found", message: "gone" };

/** A console whose sysinfo and sites both fail: the probe's endpointVersion is "legacy" and no Network version is read. */
const UNREADABLE = { sysinfo: null, sites: false, staticDns: false, staticDnsWrite: false };

const dnsGets = (fetch) => fetch.calls.filter((c) => c.method === "GET" && c.pathname.includes("static-dns")).map((c) => c.pathname);

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

async function open(routes) {
	const fetch = mockFetch([...routes, ...legacyRoutes(UNREADABLE)]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	return { fetch, unifi };
}

describe("a 401 or 403 closes the family verdict whatever came before (r2 M7)", () => {
	test("wrong data on the first row, then a 403 on the next: the verdict is none, not a named store", async () => {
		// The family check asks the rest collection first; a start page there is wrong data, which alone leaves the API open. The 403
		// on the next row is certain, and it closes: a verdict that named the legacy family would claim a static-DNS store the console
		// refused us.
		const { fetch, unifi } = await open([
			{ method: "GET", path: OS_REST, status: 200, body: HTML },
			{ method: "GET", path: OS_V2, status: 403, body: GONE }
		]);
		const caps = await unifi.capabilities();
		expect(caps.dns).toMatchObject({ records: "none", forward: "none", family: null });
		expect(dnsGets(fetch)).toEqual([OS_REST, OS_V2]);
		await unifi.slothlet.shutdown();
	});

	test("a 403 on the first row closes the same way", async () => {
		const { fetch, unifi } = await open([
			{ method: "GET", path: OS_REST, status: 403, body: GONE },
			{ method: "GET", path: OS_V2, status: 200, body: HTML }
		]);
		const caps = await unifi.capabilities();
		expect(caps.dns).toMatchObject({ records: "none", forward: "none", family: null });
		expect(dnsGets(fetch)).toEqual([OS_REST]);
		await unifi.slothlet.shutdown();
	});

	test("a v2 permission code closes the same way (the numeric errorCode in a 200 body, not the HTTP status)", async () => {
		// The v2 rows answer 200 with an error body: the numeric errorCode is the refusal, and the classifier reads it exactly like an
		// HTTP 403 (a session or permission refusal, whatever the status). The close must read the same signal the classifier reads,
		// so a wrong-data row on the rest collection cannot keep the verdict open past it.
		const { fetch, unifi } = await open([
			{ method: "GET", path: OS_REST, status: 200, body: HTML },
			{ method: "GET", path: OS_V2, status: 200, body: { errorCode: 403, message: "permission denied" } }
		]);
		const caps = await unifi.capabilities();
		expect(caps.dns).toMatchObject({ records: "none", forward: "none", family: null });
		expect(dnsGets(fetch)).toEqual([OS_REST, OS_V2]);
		await unifi.slothlet.shutdown();
	});
});

describe("a rate limit, a redirect or a request timeout is not a certain absence (lib-unifi#63 step 7a r2 L2, r3 L6)", () => {
	test("a 429 on the first row is not a certain absence: the check stops with the API open", async () => {
		const { fetch, unifi } = await open([
			{ method: "GET", path: OS_REST, status: 429, body: GONE },
			{ method: "GET", path: OS_V2, body: fixture("legacy/static-dns") }
		]);
		const caps = await unifi.capabilities();
		// A 429 is terminal (the check stops, as it does on a 500) but not a certain absence: the verdict names the legacy lane instead
		// of `none`, so the call can still find its way. The version was unreadable on this console, so the Forward Domain reason is
		// `version-unread`.
		expect(caps.dns).toMatchObject({ records: "legacy", forward: "none", family: null, forwardReason: "version-unread" });
		expect(dnsGets(fetch)).toEqual([OS_REST]);
		await unifi.slothlet.shutdown();
	});

	test("a 302 on the first row is not a certain absence either (r2 L2's redirect half)", async () => {
		const { fetch, unifi } = await open([
			{ method: "GET", path: OS_REST, status: 302, body: GONE },
			{ method: "GET", path: OS_V2, body: fixture("legacy/static-dns") }
		]);
		const caps = await unifi.capabilities();
		expect(caps.dns).toMatchObject({ records: "legacy", forward: "none", family: null, forwardReason: "version-unread" });
		expect(dnsGets(fetch)).toEqual([OS_REST]);
		await unifi.slothlet.shutdown();
	});

	test("a 408 on the first row is not a certain absence: a request timeout is the design's timeout (r3 L6)", async () => {
		const { fetch, unifi } = await open([
			{ method: "GET", path: OS_REST, status: 408, body: GONE },
			{ method: "GET", path: OS_V2, body: fixture("legacy/static-dns") }
		]);
		const caps = await unifi.capabilities();
		expect(caps.dns).toMatchObject({ records: "legacy", forward: "none", family: null, forwardReason: "version-unread" });
		expect(dnsGets(fetch)).toEqual([OS_REST]);
		await unifi.slothlet.shutdown();
	});
});
