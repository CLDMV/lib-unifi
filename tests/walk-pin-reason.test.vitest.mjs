/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/walk-pin-reason.test.vitest.mjs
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
 * @fileoverview A pinned write keeps the reason `pinned` when the reads before it left sibling entries in the row cache (lib-unifi#33
 * stage 13). Hand-written rows, documentation MACs (RFC 7042) and documentation addresses (RFC 5737) only.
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

describe("a pinned write keeps its reason", () => {
	test("devices.ip.apply reports the fixed-IP row as pinned after reads that left sibling cache entries", async () => {
		const fetch = mockFetch([
			{ path: /\/stat\/device$/, body: envelope([device(21, "R06 switch")]) },
			{ path: /\/rest\/user$/, body: envelope([record(21)]) },
			{ path: /\/stat\/sta$/, body: envelope([]) },
			{ method: "PUT", path: /\/rest\/user\/[^/]+$/, body: ok },
			...legacyRoutes({ devices: false, userRecords: false, sta: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES));
		expect(result).toMatchObject({ ok: true, applied: 1 });
		const operation = (await unifi.capabilities()).operations["clients.fixed.ip.set"];
		expect(operation).toMatchObject({ status: "answered", row: "clients.fixed.ip.set@legacy:rest-user-id", reason: "pinned" });
		await unifi.slothlet.shutdown();
	});
});
