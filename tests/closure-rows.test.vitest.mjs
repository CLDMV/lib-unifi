/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/closure-rows.test.vitest.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:00:00-08:00 (1796889600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The closure side of the row walk (lib-unifi#33 stage 6): `call(leaf, { row })` and `page(leaf, { row })` build the request
 * from the row's own method, path and prefix, validate and encode the id slot as before, and tag an error with `route = row.id` only when
 * it comes from that row's own request. The official site-id lookup and the login are never tagged, and a later page of a paged read
 * carries its 1-based `page` and no `route`. A call without `row` behaves as it always did and tags nothing.
 */

import { describe, expect, test } from "vitest";
import { createLegacyAuth, createOfficialTransport } from "../src/lib/auth-client.mjs";
import {
	legacyRoutes,
	officialRoutes,
	mockFetch,
	uniFiOsLoginResponse,
	CONTROLLER,
	OFFICIAL_ROOT,
	LEGACY_ROOT,
	SITE_ID
} from "./helpers/routes.mjs";

const PASSWORD = "doc-password";
const API_KEY = "doc-api-key";
const PROBLEM = { statusCode: 404, statusName: "NOT_FOUND", code: "api.not-found", message: "gone" };

function legacyClosure(routes) {
	const fetch = mockFetch(routes);
	const auth = createLegacyAuth({
		fetch,
		credentials: { username: "op", password: PASSWORD },
		baseUrl: CONTROLLER,
		site: "default",
		timeoutMs: 5000,
		loginTimeoutMs: 5000,
		userAgent: "@cldmv/lib-unifi"
	});
	return { auth, fetch };
}

function officialClosure(routes) {
	const fetch = mockFetch(routes);
	const transport = createOfficialTransport({
		fetch,
		apiKey: API_KEY,
		baseUrl: CONTROLLER,
		officialBase: OFFICIAL_ROOT,
		site: "default",
		timeoutMs: 5000,
		userAgent: "@cldmv/lib-unifi"
	});
	return { transport, fetch };
}

/** The wire calls that are not the login. */
const requests = (fetch) => fetch.calls.filter((c) => !c.pathname.startsWith("/api/auth/") && !c.pathname.startsWith("/api/login"));

describe("the legacy closure answers a row id", () => {
	test("a plain read is sent on the row's own path under the session prefix", async () => {
		const { auth, fetch } = legacyClosure(legacyRoutes());
		const body = await auth.call("sites.list", { row: "sites.list@legacy:stat-sites" });
		expect(body.data[0].name).toBe("default");
		expect(requests(fetch).map((c) => `${c.method} ${c.pathname}`)).toEqual([`GET ${LEGACY_ROOT}/stat/sites`]);
	});

	test("the site and the id fill the row's template, and the id is encoded as always (a colon stays)", async () => {
		const { auth, fetch } = legacyClosure(legacyRoutes());
		await auth.call("clients.get", { row: "clients.get@legacy:stat-user-mac", id: "00:00:5e:00:53:01" });
		expect(requests(fetch)[0].pathname).toBe(`${LEGACY_ROOT}/s/default/stat/user/00:00:5e:00:53:01`);
		await auth.call("clients.get", { row: "clients.get@legacy:stat-user-mac", id: "a/b?c" });
		expect(requests(fetch)[1].pathname).toBe(`${LEGACY_ROOT}/s/default/stat/user/a%2Fb%3Fc`);
	});

	test("an empty, dot or missing id is refused before anything is sent", async () => {
		const { auth, fetch } = legacyClosure(legacyRoutes());
		for (const id of ["", ".", "..", undefined]) {
			await expect(auth.call("clients.get", { row: "clients.get@legacy:stat-user-mac", id })).rejects.toMatchObject({
				code: "VALIDATION_ID_REQUIRED"
			});
		}
		expect(fetch.calls).toHaveLength(0);
	});

	test("a dry run on a row builds the plan from the row and sends nothing", async () => {
		const { auth, fetch } = legacyClosure(legacyRoutes());
		const plan = await auth.call("networks.update", {
			row: "networks.update@legacy:rest-networkconf-id",
			id: "abc",
			data: { x: 1 },
			dryRun: true
		});
		expect(plan).toEqual({
			dryRun: true,
			capability: "legacy",
			request: { method: "PUT", url: `${CONTROLLER}${LEGACY_ROOT}/s/default/rest/networkconf/abc`, body: { x: 1 } }
		});
		expect(fetch.calls).toHaveLength(0);
	});

	test("a row dispatch and the old bucket dispatch reach the same URL", async () => {
		const { auth, fetch } = legacyClosure(legacyRoutes());
		await auth.call("clients.list", {});
		await auth.call("clients.list", { row: "clients.list@legacy:stat-sta" });
		const [a, b] = requests(fetch);
		expect(a.url).toBe(b.url);
	});
});

describe("route tagging, legacy", () => {
	test("a refusal of the row's own request carries route = the row id", async () => {
		const { auth } = legacyClosure([{ method: "POST", path: "/api/auth/login", ...uniFiOsLoginResponse() }]);
		const error = await auth.call("sites.list", { row: "sites.list@legacy:stat-sites" }).catch((e) => e);
		expect(error).toMatchObject({ name: "ApiError", status: 404, route: "sites.list@legacy:stat-sites" });
	});

	test("a 2xx error envelope and a v2 errorCode body from the row's request carry the route too", async () => {
		const envelope = legacyClosure([
			{ method: "POST", path: "/api/auth/login", ...uniFiOsLoginResponse() },
			{ path: `${LEGACY_ROOT}/stat/sites`, body: { meta: { rc: "error", msg: "api.err.Invalid" }, data: [] } }
		]);
		await expect(envelope.auth.call("sites.list", { row: "sites.list@legacy:stat-sites" })).rejects.toMatchObject({
			status: 200,
			controllerCode: "api.err.Invalid",
			route: "sites.list@legacy:stat-sites"
		});
		const v2 = legacyClosure([
			{ method: "POST", path: "/api/auth/login", ...uniFiOsLoginResponse() },
			{ path: "/proxy/network/v2/api/site/default/radius/users", body: { errorCode: "NOT_FOUND", message: "no" } }
		]);
		await expect(v2.auth.call("radius.users.list", { row: "radius.users.list@legacy:v2-radius-users" })).rejects.toMatchObject({
			controllerCode: "NOT_FOUND",
			route: "radius.users.list@legacy:v2-radius-users"
		});
	});

	test("the login is never tagged: a refused login is an AuthError with no route", async () => {
		const { auth } = legacyClosure([{ method: "POST", path: "/api/auth/login", status: 401, body: "" }]);
		const error = await auth.call("sites.list", { row: "sites.list@legacy:stat-sites" }).catch((e) => e);
		expect(error.name).toBe("AuthError");
		expect(error.route).toBeUndefined();
	});

	test("a call with no row tags nothing, as before", async () => {
		const { auth } = legacyClosure([{ method: "POST", path: "/api/auth/login", ...uniFiOsLoginResponse() }]);
		const error = await auth.call("sites.list", {}).catch((e) => e);
		expect(error).toMatchObject({ name: "ApiError", status: 404 });
		expect(error.route).toBeUndefined();
	});
});

describe("the official closure answers a row id", () => {
	test("a site-scoped read and an id read are sent on the row's own path", async () => {
		const { transport, fetch } = officialClosure(officialRoutes());
		await transport.call("networks.get", { row: "networks.get@official:networks-id", id: "11111111-2222-4333-8444-555555555555" });
		expect(requests(fetch).map((c) => c.pathname)).toEqual([
			`${OFFICIAL_ROOT}/sites`,
			`${OFFICIAL_ROOT}/sites/${SITE_ID}/networks/11111111-2222-4333-8444-555555555555`
		]);
	});

	test("an official-root row (sites) is not site-scoped", async () => {
		const { transport, fetch } = officialClosure(officialRoutes());
		await transport.page("sites.list", { row: "sites.list@official:sites", offset: 0, limit: 1 });
		expect(requests(fetch).map((c) => c.pathname)).toEqual([`${OFFICIAL_ROOT}/sites`]);
	});

	test("the id slot is validated as before and a dry run sends nothing", async () => {
		const { transport, fetch } = officialClosure(officialRoutes());
		await expect(transport.call("networks.get", { row: "networks.get@official:networks-id", id: ".." })).rejects.toMatchObject({
			code: "VALIDATION_ID_REQUIRED"
		});
		const plan = await transport.call("networks.update", {
			row: "networks.update@official:networks-id",
			id: "abc",
			body: { a: 1 },
			dryRun: true
		});
		expect(plan.request).toEqual({ method: "PUT", url: `${CONTROLLER}${OFFICIAL_ROOT}/sites/${SITE_ID}/networks/abc`, body: { a: 1 } });
		expect(requests(fetch).every((c) => c.method === "GET")).toBe(true);
	});
});

describe("route tagging, official", () => {
	test("a refusal of the row's own request carries route = the row id", async () => {
		const { transport } = officialClosure([
			...officialRoutes({ networks: false }),
			{ path: `${OFFICIAL_ROOT}/sites/${SITE_ID}/networks/abc`, status: 404, body: PROBLEM }
		]);
		const error = await transport.call("networks.get", { row: "networks.get@official:networks-id", id: "abc" }).catch((e) => e);
		expect(error).toMatchObject({ name: "ApiError", status: 404, route: "networks.get@official:networks-id" });
	});

	test("the site-id lookup is never tagged: a failing site list, and a site that matches nothing, carry no route", async () => {
		const failing = officialClosure([{ path: `${OFFICIAL_ROOT}/sites`, status: 404, body: PROBLEM }]);
		const lookup = await failing.transport.call("networks.get", { row: "networks.get@official:networks-id", id: "abc" }).catch((e) => e);
		expect(lookup).toMatchObject({ name: "ApiError", status: 404 });
		expect(lookup.route).toBeUndefined();

		const other = officialClosure([
			{
				path: `${OFFICIAL_ROOT}/sites`,
				body: { offset: 0, limit: 200, count: 1, totalCount: 1, data: [{ id: SITE_ID, internalReference: "elsewhere" }] }
			}
		]);
		const nomatch = await other.transport.call("networks.get", { row: "networks.get@official:networks-id", id: "abc" }).catch((e) => e);
		expect(nomatch).toMatchObject({ name: "ApiError", status: 404 });
		expect(nomatch.route).toBeUndefined();
	});

	test("page 1 of a paged read is tagged; a later page carries its 1-based number and no route", async () => {
		const page = (offset) => ({ offset, limit: 1, count: 1, totalCount: 2, data: [{ id: `id-${offset}` }] });
		const { transport } = officialClosure([
			{
				path: `${OFFICIAL_ROOT}/sites`,
				body: { offset: 0, limit: 200, count: 1, totalCount: 1, data: [{ id: SITE_ID, internalReference: "default" }] }
			},
			{ path: `${OFFICIAL_ROOT}/sites/${SITE_ID}/networks`, match: ({ url }) => url.searchParams.get("offset") === "0", body: page(0) },
			{
				path: `${OFFICIAL_ROOT}/sites/${SITE_ID}/networks`,
				match: ({ url }) => url.searchParams.get("offset") === "1",
				status: 404,
				body: PROBLEM
			}
		]);
		const args = { row: "networks.list@official:networks", limit: 1 };
		await expect(transport.page("networks.list", { ...args, offset: 0, pageNumber: 1 })).resolves.toMatchObject({ count: 1 });
		const later = await transport.page("networks.list", { ...args, offset: 1, pageNumber: 2 }).catch((e) => e);
		expect(later).toMatchObject({ name: "ApiError", status: 404, page: 2 });
		expect(later.route).toBeUndefined();

		const first = officialClosure([
			{
				path: `${OFFICIAL_ROOT}/sites`,
				body: { offset: 0, limit: 200, count: 1, totalCount: 1, data: [{ id: SITE_ID, internalReference: "default" }] }
			}
		]);
		const refused = await first.transport.page("networks.list", { ...args, offset: 0, pageNumber: 1 }).catch((e) => e);
		expect(refused).toMatchObject({ status: 404, route: "networks.list@official:networks" });
		expect(refused.page).toBeUndefined();
	});

	test("a call with no row tags nothing, as before", async () => {
		const { transport } = officialClosure([
			...officialRoutes({ networks: false }),
			{ path: `${OFFICIAL_ROOT}/sites/${SITE_ID}/networks/abc`, status: 404, body: PROBLEM }
		]);
		const error = await transport.call("networks.get", { id: "abc" }).catch((e) => e);
		expect(error).toMatchObject({ name: "ApiError", status: 404 });
		expect(error.route).toBeUndefined();
	});
});
