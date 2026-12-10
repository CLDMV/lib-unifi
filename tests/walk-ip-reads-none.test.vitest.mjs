/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/walk-ip-reads-none.test.vitest.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-10T00:00:00-08:00 (1796889600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview With a `"none"` clients verdict, `devices.ip.plan` plans from the devices alone (the refusal is treated like the 404 it already
 * tolerates) while `clients.fixed.ip.set` still refuses (lib-unifi#33 stage 13). Hand-written rows, documentation MACs
 * (RFC 7042) and documentation addresses (RFC 5737) only.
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
const ok = envelope([]);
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
const gets = (fetch, mark) => fetch.calls.slice(mark).filter((call) => call.method === "GET");
const staGets = (fetch, mark) => gets(fetch, mark).filter((call) => /\/stat\/sta$/.test(call.pathname));

/** A controller whose probe found the clients collection unusable (`stat/sta` refused), and which serves it afterwards. */
async function openNone(parts = {}) {
	const staOn = { value: false };
	const fetch = mockFetch([
		{ path: /\/stat\/device$/, body: envelope(parts.devices ?? []) },
		{ path: /\/rest\/user$/, body: envelope(parts.records ?? []) },
		{ path: /\/stat\/sta$/, body: envelope([]), match: () => staOn.value },
		{ method: "PUT", path: /\/rest\/(user|device)\/[^/]+$/, body: ok },
		...legacyRoutes({ devices: false, userRecords: false, sta: false })
	]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	const report = await unifi.capabilities();
	expect([report.clients, report.fixedIp]).toEqual(["none", "legacy"]);
	staOn.value = true;
	return { unifi, fetch, mark: fetch.calls.length };
}

describe('a "none" clients verdict', () => {
	test("devices.ip.plan plans from the devices alone, and sends no stat/sta request", async () => {
		const { unifi, fetch, mark } = await openNone({ devices: [device(11, "R05 switch")], records: [record(11)] });
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan.entries.find((entry) => entry.mac === mac(11))).toMatchObject({ action: "set", target: T(45) });
		expect(plan.fixedKnown).toBe(true);
		expect(staGets(fetch, mark)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("clients.fixed.ip.set still refuses on the same controller, and writes nothing", async () => {
		const { unifi, fetch, mark } = await openNone({ devices: [device(11, "R05 switch")], records: [record(11)] });
		await expect(unifi.clients.fixed.ip.set(mac(11), "192.0.2.71")).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		expect(fetch.calls.slice(mark).some((call) => call.method === "PUT")).toBe(false);
		await unifi.slothlet.shutdown();
	});
});
