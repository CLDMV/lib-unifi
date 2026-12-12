/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/devices-ip-apply-configured-non-ipv4.test.vitest.mjs
 *	@Date: 2026-12-11T21:00:00-08:00 (1797051600)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-11T21:00:00-08:00 (1797051600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A #53 leftover (Refs #53): a device that is live on an IPv4 address whose static `config_network.ip` is not an IPv4
 * address (a hostname, say) is not stale for that reason in `devices.ip.apply`; the non-IPv4 configured value is ignored, as it was
 * before #53. Every other stale case stays stale. Hand-written rows and documentation addresses only (RFC 5737, RFC 7042).
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const ok = { meta: { rc: "ok" }, data: [] };
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const NET = { type: "static", netmask: "255.255.255.0", gateway: "198.51.100.1", dns1: "198.51.100.2" };
const RULES = {
	sections: [
		{ id: "room", pattern: "\\bR(?<n>\\d{2})\\b", flags: "i", second: "n", ip: { third: 100, fourth: "second", fourthOffset: 40 } }
	],
	ip: { prefix: "198.51" }
};
const device = (live, config) => ({
	_id: "b1a2b3c4d5e6f7a8b9c0d105",
	mac: mac(5),
	ip: live,
	name: "R05 lobby",
	type: "uap",
	model: "U7PG2",
	adopted: true,
	config_network: { ...NET, ip: config }
});
const open = async (dev) => {
	const fetch = mockFetch([
		{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: [dev] } },
		{
			path: /\/rest\/user$/,
			body: { meta: { rc: "ok" }, data: [{ _id: "u1a2b3c4d5e6f7a8b9c0d105", mac: mac(5), name: "doc-client-5" }] }
		},
		{ path: /\/stat\/sta$/, body: ok },
		{ method: "PUT", path: /\/rest\/(user|device)\/[^/]+$/, body: ok },
		...legacyRoutes({ devices: false, userRecords: false, sta: false })
	]);
	return { unifi: await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS }), fetch };
};
const puts = (fetch) => fetch.calls.filter((call) => call.method === "PUT");

/** Plans against a device as it is, then applies that plan against the device as it is later. */
async function planThenApply(before, after) {
	const first = await open(before);
	const plan = await first.unifi.devices.ip.plan(RULES);
	await first.unifi.slothlet.shutdown();
	const second = await open(after);
	const result = await second.unifi.devices.ip.apply(plan, { write: "device-config" });
	return { result, fetch: second.fetch, unifi: second.unifi };
}

describe("devices.ip.apply: a configured address that is not IPv4", () => {
	test.each([
		["a hostname", "doc-host"],
		["an IPv6 address", "2001:db8::5"]
	])("a device live on an IPv4 whose static config holds %s is applied, with one PUT", async (_label, configured) => {
		const { result, fetch, unifi } = await planThenApply(device("198.51.100.105", "198.51.100.105"), device("198.51.100.105", configured));
		expect(result).toMatchObject({ ok: true, applied: 1, stale: 0 });
		expect(puts(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("a static config holding another IPv4 address is still stale", async () => {
		const { result, fetch, unifi } = await planThenApply(
			device("198.51.100.105", "198.51.100.105"),
			device("198.51.100.105", "198.51.100.106")
		);
		expect(result).toMatchObject({ ok: false, applied: 0, stale: 1 });
		expect(result.results[0]).toMatchObject({ status: "stale", reason: "current-changed" });
		expect(puts(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a live address that moved to another IPv4 address is still stale, whatever the static config holds", async () => {
		const { result, fetch, unifi } = await planThenApply(device("198.51.100.105", "198.51.100.105"), device("198.51.100.106", "doc-host"));
		expect(result).toMatchObject({ ok: false, applied: 0, stale: 1 });
		expect(result.results[0]).toMatchObject({ status: "stale", reason: "current-changed" });
		expect(puts(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a live address that moved to an IPv6 address is still stale", async () => {
		const { result, fetch, unifi } = await planThenApply(device("198.51.100.105", "198.51.100.105"), device("2001:db8::5", "2001:db8::5"));
		expect(result).toMatchObject({ ok: false, applied: 0, stale: 1 });
		expect(result.results[0]).toMatchObject({ status: "stale", reason: "current-changed" });
		expect(puts(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});
