/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/helpers/enrich.mjs
 *	@Date: 2026-12-10T06:27:35-08:00 (1796912855)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T06:27:35-08:00 (1796912855)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Shared pieces of the enrichment tests (CLDMV/lib-unifi#31): the per-client detail routes the official clients overview needs,
 * a way to open an instance, and filters over the mock's recorded calls.
 */

import { createUnifi } from "@cldmv/lib-unifi";
import { fixture } from "./mock-fetch.mjs";
import { CONTROLLER, LEGACY_ROOT, OFFICIAL_ROOT, SITE_ID, mockFetch, officialRoutes } from "./routes.mjs";

export const PRINTER_ID = "c1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c";
export const THERMOSTAT_ID = "c2b3c4d5-e6f7-4a8b-9c0d-1e2f3a4b5c6d";
export const DEFAULT_NET_ID = "11111111-2222-4333-8444-555555555555";
export const IOT_NET_ID = "66666666-7777-4888-8999-000000000000";

export const SITE_PATH = `${OFFICIAL_ROOT}/sites/${SITE_ID}`;
export const OFFICIAL = { apiKey: "doc-api-key" };
export const LEGACY = { legacy: { username: "digby", password: "doc-password" } };
export const BOTH = { ...OFFICIAL, ...LEGACY };

const UUID_TAIL = /\/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** The two clients' detail routes: the overview rows carry no MAC, the detail does. */
export function detailRoutes() {
	return [
		{ method: "GET", path: `${SITE_PATH}/clients/${PRINTER_ID}`, body: fixture("official/clients-detail-printer") },
		{ method: "GET", path: `${SITE_PATH}/clients/${THERMOSTAT_ID}`, body: fixture("official/clients-detail-thermostat") }
	];
}

/** The official routes with the two client detail routes in front of them. */
export const officialWithDetails = (enabled) => [...detailRoutes(), ...officialRoutes(enabled)];

/** A `stat/sta` answer, on both legacy path prefixes. */
export function staRoutes(rows) {
	const body = { meta: { rc: "ok" }, data: rows };
	return [
		{ path: `${LEGACY_ROOT}/s/default/stat/sta`, body },
		{ path: "/api/s/default/stat/sta", body }
	];
}

/** A `rest/networkconf` answer, on both legacy path prefixes. */
export function networkconfRoutes(rows) {
	const body = { meta: { rc: "ok" }, data: rows };
	return [
		{ path: `${LEGACY_ROOT}/s/default/rest/networkconf`, body },
		{ path: "/api/s/default/rest/networkconf", body }
	];
}

/** Opens an instance over a mock controller. */
export async function open(routes, credentials, config = {}) {
	const { fetch = mockFetch(routes), ...rest } = config;
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials, ...rest });
	return { unifi, fetch };
}

/** The calls made since `mark` (a count taken earlier). */
export const since = (fetch, mark) => fetch.calls.slice(mark);

/** The official client detail reads among some calls. */
export const clientDetailReads = (calls) =>
	calls.filter((call) => call.method === "GET" && call.pathname.startsWith(`${SITE_PATH}/clients/`) && UUID_TAIL.test(call.pathname));

/** The official network detail reads among some calls. */
export const networkDetailReads = (calls) =>
	calls.filter((call) => call.method === "GET" && call.pathname.startsWith(`${SITE_PATH}/networks/`) && UUID_TAIL.test(call.pathname));

/** The legacy `rest/networkconf` reads among some calls. */
export const legacyNetworkReads = (calls) => calls.filter((call) => call.method === "GET" && call.pathname.endsWith("/rest/networkconf"));

/** Every request that is neither a stat/sta read nor a login: what a legacy `clients.list` must not send. */
export const sentAnythingBut = (calls, suffix) => calls.filter((call) => !call.pathname.endsWith(suffix));

export { CONTROLLER, fixture, mockFetch };
