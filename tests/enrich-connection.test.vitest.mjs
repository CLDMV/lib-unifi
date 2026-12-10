/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/enrich-connection.test.vitest.mjs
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
 * @fileoverview The enrichment caches follow the connection (CLDMV/lib-unifi#31, #33): the client MACs, what is known to have none, and the
 * placement networks are kept across a 401 re-login and a refresh against the same controller, and dropped when a probe reads a different
 * controller.
 */

import { afterEach, describe, expect, test } from "vitest";
import { legacyRoutes, mockFetch, officialRoutes } from "./helpers/routes.mjs";
import {
	BOTH,
	PRINTER_ID,
	SITE_PATH,
	THERMOSTAT_ID,
	clientDetailReads,
	detailRoutes,
	networkDetailReads,
	open,
	since
} from "./helpers/enrich.mjs";

const opened = [];
const start = async (...args) => {
	const result = await open(...args);
	opened.push(result.unifi);
	return result;
};
afterEach(async () => {
	for (const unifi of opened.splice(0)) await unifi.slothlet.shutdown();
});

const loginsOf = (fetch) => fetch.calls.filter((call) => call.method === "POST" && call.pathname === "/api/auth/login").length;

/** A route that answers 401 once, after `arm.on` is set: the session expired, and the closure logs in again and replays. */
function expiresOnce(path) {
	const arm = { on: false, used: false };
	const route = {
		path,
		status: 401,
		body: { meta: { rc: "error", msg: "api.err.LoginRequired" } },
		match: () => arm.on && !arm.used && (arm.used = true)
	};
	return { arm, route };
}

/** A fetch that answers from the route set picked last: the same origin, a different controller after `switchController()`. */
function twoControllers(first, second) {
	const mocks = [mockFetch(first), mockFetch(second)];
	let index = 0;
	const fetch = (url, init) => mocks[index](url, init);
	Object.defineProperty(fetch, "calls", { get: () => mocks.flatMap((mock) => mock.calls) });
	return { fetch, switchController: () => (index = 1) };
}

const bothLanes = (sysinfo) => [...detailRoutes(), ...officialRoutes(), ...legacyRoutes(sysinfo ? { sysinfo } : {})];

describe("a 401 re-login", () => {
	test("keeps the client MACs and the placement networks: the next list sends no detail and no network read", async () => {
		const { arm, route } = expiresOnce("/proxy/network/api/s/default/rest/user");
		const { unifi, fetch } = await start([route, ...bothLanes()], BOTH);
		const first = await unifi.clients.list();
		expect(first[0].mac).toBe("00:00:5e:00:53:01");
		const loginsBefore = loginsOf(fetch);
		const mark = fetch.calls.length;
		arm.on = true;
		const second = await unifi.clients.list();
		expect(loginsOf(fetch)).toBe(loginsBefore + 1);
		expect(second.map((client) => client.mac)).toEqual(first.map((client) => client.mac));
		const calls = since(fetch, mark);
		expect(clientDetailReads(calls)).toHaveLength(0);
		expect(networkDetailReads(calls)).toHaveLength(0);
	});

	test("keeps what is known to have no MAC", async () => {
		const bare = [
			{ method: "GET", path: `${SITE_PATH}/clients/${PRINTER_ID}`, body: { id: PRINTER_ID } },
			{ method: "GET", path: `${SITE_PATH}/clients/${THERMOSTAT_ID}`, body: { id: THERMOSTAT_ID } }
		];
		const { arm, route } = expiresOnce("/proxy/network/api/s/default/rest/user");
		const { unifi, fetch } = await start([route, ...bare, ...officialRoutes(), ...legacyRoutes()], BOTH);
		await unifi.clients.list();
		const mark = fetch.calls.length;
		arm.on = true;
		await unifi.clients.list();
		expect(clientDetailReads(since(fetch, mark))).toHaveLength(0);
	});
});

describe("a refresh", () => {
	test("against the same controller keeps the MACs", async () => {
		const { unifi, fetch } = await start(bothLanes(), BOTH);
		await unifi.clients.list();
		await unifi.capabilities({ refresh: true });
		const mark = fetch.calls.length;
		await unifi.clients.list();
		expect(clientDetailReads(since(fetch, mark))).toHaveLength(0);
	});

	test("that reads a different controller drops the MACs, what is known to have none, and the networks", async () => {
		const { fetch, switchController } = twoControllers(bothLanes(), bothLanes("sysinfo-7.4"));
		const { unifi } = await start(null, BOTH, { fetch });
		await unifi.clients.list();
		const reads = () => clientDetailReads(fetch.calls).length;
		const networkReads = () => networkDetailReads(fetch.calls).length;
		const before = { details: reads(), networks: networkReads() };
		await unifi.clients.list();
		expect(reads()).toBe(before.details);
		switchController();
		await unifi.capabilities({ refresh: true });
		await unifi.clients.list();
		expect(reads()).toBe(before.details + 2);
		expect(networkReads()).toBe(before.networks + 2);
	});
});
