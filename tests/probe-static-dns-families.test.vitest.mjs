/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/probe-static-dns-families.test.vitest.mjs
 *	@Date: 2026-12-10T10:54:00-08:00 (1796928840)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T11:00:05-08:00 (1796929205)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The probe's legacy static-DNS check tries every ready static-DNS row in walk order (lib-unifi#33 stage 12, lib-unifi#10).
 * It stops at the first row that answers and the report names that row's family in `dns.family`; every row refusing is `none`; a terminal
 * error stops the check with the same verdict as before. `dns.records.list` and `dns.forward.set` then work through the family that answered.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { legacyRoutes, mockFetch, CONTROLLER, LEGACY_ROOT } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const GONE = { statusCode: 404, statusName: "NOT_FOUND", code: "api.not-found", message: "gone" };
const BAD_REQUEST = { meta: { rc: "error", msg: "api.err.Invalid" } };

/** The two static-DNS collections on a UniFi OS console (login on /api/auth/login, requests on /proxy/network). */
const OS_V2 = "/proxy/network/v2/api/site/default/static-dns";
const OS_REST = `${LEGACY_ROOT}/s/default/rest/static-dns`;
/** The rest collection on a standalone controller (login on /api/login, requests on /); its v2 route is never served in these tests. */
const SA_REST = "/api/s/default/rest/static-dns";

/** A UniFi OS console whose sysinfo and sites both fail: the probe's endpointVersion is "legacy" and no Network version is read. */
const UNREADABLE = { sysinfo: null, sites: false, staticDns: false, staticDnsWrite: false };
/** A standalone controller reporting 8.0.28 (an endpointVersion of unifi_os_v2 by unifi-cli's version rule). */
const STANDALONE = { login: "legacy", sysinfo: "sysinfo-standalone", sites: false, staticDns: false, staticDnsWrite: false };
/** A 9.x console (the default sysinfo), with no static-DNS routes of its own. */
const NINE = { staticDns: false, staticDnsWrite: false };

const answer = (path) => ({ method: "GET", path, body: fixture("legacy/static-dns") });
const refuse = (path, status = 404, body = GONE) => ({ method: "GET", path, status, body });
const writes = (path) => [
	{ method: "POST", path, body: fixture("legacy/static-dns-created") },
	{ method: "PUT", path: new RegExp(`${path}/[^/]+$`), body: fixture("legacy/static-dns-updated") }
];

const dnsGets = (fetch) => fetch.calls.filter((c) => c.method === "GET" && c.pathname.includes("static-dns")).map((c) => c.pathname);

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

async function open(options, routes) {
	const fetch = mockFetch([...routes, ...legacyRoutes(options)]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	return { fetch, unifi };
}

describe("G1 case (a): a console whose sysinfo and sites both failed", () => {
	test("rest/static-dns refused with 400 hands the check to v2, and the verdict names v2", async () => {
		const { fetch, unifi } = await open(UNREADABLE, [refuse(OS_REST, 400, BAD_REQUEST), answer(OS_V2)]);
		const caps = await unifi.capabilities();
		expect(caps.endpointVersion).toBe("legacy");
		expect(caps.dns).toMatchObject({ records: "legacy", family: "static-dns:v2" });
		expect(dnsGets(fetch)).toEqual([OS_REST, OS_V2]);
		await unifi.slothlet.shutdown();
	});

	test("dns.records.list then reads the collection that answered", async () => {
		const { unifi } = await open(UNREADABLE, [refuse(OS_REST, 400, BAD_REQUEST), answer(OS_V2)]);
		await unifi.capabilities();
		const records = await unifi.dns.records.list();
		expect(records).toHaveLength(3);
		expect((await unifi.capabilities()).operations["dns.records.list"]).toMatchObject({
			status: "answered",
			row: "dns.records.list@legacy:v2-static-dns"
		});
		await unifi.slothlet.shutdown();
	});
});

describe("G1 case (b): a standalone controller reporting 7.4 or later", () => {
	test("v2 on the / prefix unknown there: the rest collection answers and the verdict names rest", async () => {
		const { fetch, unifi } = await open(STANDALONE, [answer(SA_REST)]);
		const caps = await unifi.capabilities();
		expect(caps.endpointVersion).toBe("unifi_os_v2");
		expect(caps.dns).toMatchObject({ records: "legacy", family: "static-dns:rest" });
		expect(dnsGets(fetch)).toEqual([SA_REST]);
		await unifi.slothlet.shutdown();
	});

	test("dns.records.list reads the rest collection, which is the one that answered", async () => {
		const { fetch, unifi } = await open(STANDALONE, [answer(SA_REST)]);
		await unifi.capabilities();
		expect(await unifi.dns.records.list()).toHaveLength(3);
		expect(dnsGets(fetch)).toEqual([SA_REST, SA_REST]);
		await unifi.slothlet.shutdown();
	});
});

describe("the console where the first family answers sends what it always did", () => {
	test("a 9.x console: one GET to v2 static-dns, none to rest, and the verdict names v2", async () => {
		const { fetch, unifi } = await open({}, []);
		const caps = await unifi.capabilities();
		expect(caps.dns).toMatchObject({ records: "legacy", forward: "legacy", family: "static-dns:v2" });
		expect(dnsGets(fetch)).toEqual([OS_V2]);
		await unifi.slothlet.shutdown();
	});

	test("the whole probe request list, in order, is the one the probe sent before the families were tried", async () => {
		const { fetch, unifi } = await open({}, []);
		await unifi.capabilities();
		expect(fetch.calls.map((c) => `${c.method} ${c.pathname}`)).toEqual([
			"POST /api/auth/login",
			"GET /proxy/network/api/s/default/stat/sysinfo",
			"GET /proxy/network/api",
			"GET /proxy/network/v2/api/site/default/static-dns",
			"GET /proxy/network/api/s/default/rest/networkconf",
			"GET /proxy/network/api/s/default/stat/sta"
		]);
		await unifi.slothlet.shutdown();
	});
});

describe("every row refusing is none", () => {
	test("both collections refuse: records and forward are none, family is null, one extra GET", async () => {
		const { fetch, unifi } = await open(UNREADABLE, [refuse(OS_REST, 400, BAD_REQUEST), refuse(OS_V2)]);
		const caps = await unifi.capabilities();
		expect(caps.dns).toMatchObject({ records: "none", forward: "none", family: null });
		expect(dnsGets(fetch)).toEqual([OS_REST, OS_V2]);
		await unifi.slothlet.shutdown();
	});
});

describe("a terminal error stops the check", () => {
	test.each([500, 403])("a %i on the first row: no further row is tried, and the verdict is none", async (status) => {
		const { fetch, unifi } = await open(UNREADABLE, [refuse(OS_REST, status, {}), answer(OS_V2)]);
		const caps = await unifi.capabilities();
		expect(caps.dns).toMatchObject({ records: "none", forward: "none", family: null });
		expect(dnsGets(fetch)).toEqual([OS_REST]);
		await unifi.slothlet.shutdown();
	});
});

describe("a 2xx with an empty body stops the check at none", () => {
	test("v2 answers with no body and rest would answer: verdict none, family null, only the one GET", async () => {
		const { fetch, unifi } = await open(NINE, [{ method: "GET", path: OS_V2, body: "" }, answer(OS_REST)]);
		const caps = await unifi.capabilities();
		expect(caps.dns).toMatchObject({ records: "none", forward: "none", family: null });
		expect(dnsGets(fetch)).toEqual([OS_V2]);
		await unifi.slothlet.shutdown();
	});
});

/** A fetch that fails the way a dead network, a timeout or a shutdown does on the first static-dns request. */
function failing(routes, fail) {
	const inner = mockFetch(routes);
	const wrapped = async (url, init) => {
		if (String(url).includes("static-dns")) {
			try {
				await fail();
			} catch (error) {
				inner.calls.push({ url: String(url), pathname: new URL(String(url)).pathname, method: (init?.method ?? "GET").toUpperCase() });
				throw error;
			}
		}
		return inner(url, init);
	};
	wrapped.calls = inner.calls;
	return wrapped;
}

describe("every kind of terminal error stops the check", () => {
	const routes = () => [answer(OS_V2), ...legacyRoutes(UNREADABLE)];
	const open401 = (extra) => open(UNREADABLE, [...extra, answer(OS_V2)]);

	test("a 401 on the first row", async () => {
		const { fetch, unifi } = await open401([refuse(OS_REST, 401, {})]);
		const caps = await unifi.capabilities();
		expect(caps.dns).toMatchObject({ records: "none", forward: "none", family: null });
		expect(dnsGets(fetch)).toEqual([OS_REST]);
		await unifi.slothlet.shutdown();
	});

	test("a 401 with the controller's LoginRequired envelope on the first row", async () => {
		const { fetch, unifi } = await open401([refuse(OS_REST, 401, { meta: { rc: "error", msg: "api.err.LoginRequired" } })]);
		const caps = await unifi.capabilities();
		expect(caps.dns).toMatchObject({ records: "none", forward: "none", family: null });
		expect(dnsGets(fetch)).toEqual([OS_REST]);
		await unifi.slothlet.shutdown();
	});

	test.each([
		["a network failure", () => Promise.reject(new TypeError("fetch failed"))],
		["a timeout", () => Promise.reject(new DOMException("The operation timed out", "TimeoutError"))]
	])("%s on the first row", async (_name, fail) => {
		const fetch = failing(routes(), fail);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const caps = await unifi.capabilities();
		expect(caps.dns).toMatchObject({ records: "none", forward: "none", family: null });
		expect(dnsGets(fetch)).toEqual([OS_REST]);
		await unifi.slothlet.shutdown();
	});

	test("a shutdown that lands during the first row", async () => {
		const holder = {};
		const fetch = failing(routes(), () => holder.unifi.slothlet.shutdown());
		holder.unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const settled = await holder.unifi.capabilities().then(
			(caps) => ({ caps }),
			(error) => ({ error })
		);
		expect(dnsGets(fetch)).toEqual([OS_REST]);
		// Whatever the probe reports once the instance is closed, it never reports a family.
		expect(settled.caps?.dns?.family ?? null).toBeNull();
	});
});

describe("dns.forward.set works through the family that answered", () => {
	test("v2 refuses on a 9.x console: the rest collection answers the probe, the list and the create", async () => {
		const { fetch, unifi } = await open(NINE, [refuse(OS_V2), answer(OS_REST), ...writes(OS_REST)]);
		const caps = await unifi.capabilities();
		expect(caps.dns).toMatchObject({ records: "legacy", forward: "legacy", family: "static-dns:rest" });
		const result = await unifi.dns.forward.set({ domain: "new.example.com", target: "192.0.2.53" });
		expect(result).toMatchObject({ ok: true, created: true, row: { id: "dns.forward.create@legacy:rest-static-dns" } });
		// v2 refuses the create with a 404 (not applied), and the rest collection takes it.
		const posts = fetch.calls.filter((c) => c.method === "POST" && c.pathname.includes("static-dns"));
		expect(posts.map((c) => c.pathname)).toEqual([OS_V2, OS_REST]);
		await unifi.slothlet.shutdown();
	});

	test("a dry run of the write sends nothing but reads", async () => {
		const { fetch, unifi } = await open(NINE, [refuse(OS_V2), answer(OS_REST), ...writes(OS_REST)]);
		await unifi.capabilities();
		const mark = fetch.calls.length;
		const plan = await unifi.dns.forward.set({ domain: "new.example.com", target: "192.0.2.53" }, { dryRun: true });
		expect(plan).toMatchObject({ dryRun: true });
		expect(fetch.calls.slice(mark).filter((c) => c.method !== "GET")).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});
