/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/canonical-ip.test.vitest.mjs
 *	@Date: 2026-12-10T03:15:55-08:00 (1796901355)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-10T03:17:43-08:00 (1796901463)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview An IPv4 address a leaf validates is sent in canonical form (trimmed, no leading zeros): the controller never sees
 * `" 198.51.100.045 "`. Covers the three leaves that send an address on from the caller. Hand-written rows and documentation
 * addresses only.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const MAC = "00:00:5e:00:53:41";
const RECORD_ID = "u9a2b3c4d5e64f7a8b9c0d41";
const RECORD = { path: /\/rest\/user$/, body: { meta: { rc: "ok" }, data: [{ _id: RECORD_ID, mac: MAC, name: "doc-client" }] } };
const OK_PUT = { method: "PUT", path: /\/rest\/user\/[^/]+$/, body: { meta: { rc: "ok" }, data: [] } };
const NETWORK_ID = "11111111-2222-4333-8444-555555555555";

describe("canonical IPv4 on the wire", () => {
	test("clients.fixed.ip.set sends and reports the canonical address", async () => {
		const fetch = mockFetch([RECORD, OK_PUT, ...legacyRoutes({ userRecords: false })]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const result = await unifi.clients.fixed.ip.set(MAC, " 198.51.100.045 ");
		expect(result).toMatchObject({ ok: true, ip: "198.51.100.45" });
		const put = fetch.calls.find((call) => call.method === "PUT" && /\/rest\/user\//.test(call.pathname));
		expect(JSON.parse(put.body)).toMatchObject({ fixed_ip: "198.51.100.45", use_fixedip: true });
		expect(put.body).not.toMatch(/045|\s\d|\d\s/);
		const dry = await unifi.clients.fixed.ip.set(MAC, "198.51.100.007", { dryRun: true });
		expect(dry).toMatchObject({ dryRun: true, ip: "198.51.100.7" });
		await unifi.slothlet.shutdown();
	});

	test("networks.update sends and reports canonical DNS servers", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
		const plan = await unifi.networks.update(NETWORK_ID, { dns: [" 192.0.2.066 ", "192.0.2.5"] }, { dryRun: true });
		expect(plan.request.body.ipv4Configuration.dhcpConfiguration.dnsServerIpAddressesOverride).toEqual(["192.0.2.66", "192.0.2.5"]);
		const result = await unifi.networks.update(NETWORK_ID, { dns: ["192.0.2.066"] });
		expect(result.changed.dns).toEqual(["192.0.2.66"]);
		const put = fetch.calls.find((call) => call.method === "PUT");
		expect(JSON.parse(put.body).ipv4Configuration.dhcpConfiguration.dnsServerIpAddressesOverride).toEqual(["192.0.2.66"]);
		await unifi.slothlet.shutdown();
	});

	test("dns.forward.set sends and reports the canonical target", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
		const plan = await unifi.dns.forward.set({ domain: "host.example.net", target: " 198.51.100.053 " }, { dryRun: true });
		expect(plan.request.body.ipAddress).toBe("198.51.100.53");
		const result = await unifi.dns.forward.set({ domain: "host.example.net", target: "198.51.100.053" });
		expect(result.target).toBe("198.51.100.53");
		const post = fetch.calls.find((call) => call.method === "POST" || call.method === "PUT");
		expect(JSON.parse(post.body).ipAddress).toBe("198.51.100.53");
		await unifi.slothlet.shutdown();
	});

	test("dns.forward.set sends an IPv6 target as given", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
		const plan = await unifi.dns.forward.set({ domain: "host.example.net", target: " 2001:db8::53 " }, { dryRun: true });
		expect(plan.request.body.ipAddress).toBe("2001:db8::53");
		await unifi.slothlet.shutdown();
	});

	test("networks.update on the legacy lane sends canonical DNS servers", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const plan = await unifi.networks.update(
			"11111111222243338444555555555555",
			{ dns: [" 192.0.2.066 ", "192.0.2.007"] },
			{ dryRun: true }
		);
		expect(plan.capability).toBe("legacy");
		expect(plan.request.body).toMatchObject({ dhcpd_dns_1: "192.0.2.66", dhcpd_dns_2: "192.0.2.7" });
		await unifi.slothlet.shutdown();
	});

	test("dns.forward.set on the legacy lane sends the canonical target", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const plan = await unifi.dns.forward.set({ domain: "host.example.net", target: " 198.51.100.053 " }, { dryRun: true });
		expect(plan.capability).toBe("legacy");
		expect(plan.request.body.value).toBe("198.51.100.53");
		await unifi.slothlet.shutdown();
	});
});
