/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/plan-start-page.test.vitest.mjs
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
 * @fileoverview The design's named test for `devices.ip.plan` (lib-unifi#63 step 7a S7-4): a start page — a 200 whose text is not
 * JSON — on the clients list is wrong data, and the plan stops instead of running on a page. A plan that kept going would hand out
 * addresses that are in use. Hand-written rows, documentation MACs (RFC 7042) and documentation addresses (RFC 5737) only.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const T = (n) => `198.51.100.${n}`;
const RULES = {
	sections: [
		{ id: "room", pattern: "\\bR(?<n>\\d{2})\\b", flags: "i", second: "n", ip: { third: 100, fourth: "second", fourthOffset: 40 } }
	],
	ip: { prefix: "198.51" }
};
const NETWORK = { type: "static", netmask: "255.255.255.0", gateway: T(1), dns1: T(2), dnssuffix: "example.test", bonding_enabled: false };
const envelope = (data) => ({ meta: { rc: "ok" }, data });
const device = (n, name) => ({
	_id: `b1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	mac: mac(n),
	ip: `192.0.2.${n}`,
	name,
	type: "usw",
	model: "US8",
	adopted: true,
	config_network: { ...NETWORK, ip: `192.0.2.${n}` }
});
const record = (n) => ({ _id: `u1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`, mac: mac(n), name: `doc-client-${n}` });

/**
 * A legacy controller with one device and its record. After the probe, `mode.value` changes how `stat/sta` and `rest/user` answer:
 * a status code, "hang" (until the request's own timeout), "empty" (a 200 with a body that is not a list), or "html" (a start page).
 */
async function open() {
	const mode = { value: null, only: null };
	const base = mockFetch([
		{ path: /\/stat\/device$/, body: envelope([device(11, "R05 switch")]) },
		{ path: /\/rest\/user$/, body: envelope([record(11)]) },
		{ path: /\/stat\/sta$/, body: envelope([]) },
		...legacyRoutes({ devices: false, userRecords: false, sta: false })
	]);
	const fetch = async (url, init = {}) => {
		const path = new URL(String(url)).pathname;
		const hit = /\/(stat\/sta|rest\/user)$/.test(path) && (mode.only === null || path.endsWith(mode.only));
		if (mode.value === null || !hit) return base(url, init);
		if (mode.value === "hang") {
			return new Promise((_, reject) => {
				init.signal?.addEventListener("abort", () => reject(new DOMException("This operation was aborted", "TimeoutError")), {
					once: true
				});
			});
		}
		if (mode.value === "empty") return new Response("{}", { status: 200 });
		if (mode.value === "html") return new Response("<!DOCTYPE html><title>UniFi</title>", { status: 200 });
		return new Response(JSON.stringify({ meta: { rc: "error", msg: "api.err.Doc" }, data: [] }), { status: mode.value });
	};
	fetch.calls = base.calls;
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS, timeoutMs: 400 });
	expect((await unifi.capabilities()).clients).toBe("legacy");
	return { unifi, mode };
}

describe("a start page on the clients read stops the plan (lib-unifi#63 step 7a S7-4)", () => {
	test("a start page — a 200 whose text is not JSON — stops the plan", async () => {
		const { unifi, mode } = await open();
		mode.value = "html";
		mode.only = "stat/sta";
		const error = await unifi.devices.ip.plan(RULES).catch((caught) => caught);
		// The lone ready stat/sta row rethrows its own not-JSON answer, so the plan never runs on a page. A plan that kept going
		// would hand out addresses that are in use.
		expect(error).toMatchObject({ name: "TransportError", code: "TRANSPORT_BODY_NOT_JSON" });
		expect(error.attempts.map((attempt) => attempt.outcome)).toEqual(["wrong-data"]);
		await unifi.slothlet.shutdown();
	});
});
