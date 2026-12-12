/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/dryrun.test.vitest.mjs
 *	@Date: 2026-11-28T04:53:10-08:00 (1795870390)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T09:02:01-08:00 (1796835721)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { createOfficialTransport } from "../src/lib/auth-client.mjs";
import {
	OFFICIAL_ROOT,
	officialRoutes,
	legacyRoutes,
	mockFetch,
	CONTROLLER,
	DEVICE_ID,
	WLAN_ID,
	POLICY_ID,
	ZONE_ID,
	ACL_ID,
	MATCHING_ID,
	VOUCHER_ID,
	SITE_ID
} from "./helpers/routes.mjs";

/**
 * @fileoverview The dry-run sweep (plan §6.2: EVERY write takes `{ dryRun: true }`
 * and sends nothing). One case per write leaf, on the path the leaf writes on —
 * official, legacy, or the official path of a dual-path write. Each case:
 * compose a fresh instance, call the write with `{ dryRun: true }`, then assert
 * that every request the library sent was a GET or a login POST, that the
 * answer is the documented dry-run envelope, and that it carries no credential
 * value and no session header.
 */

const SITE = `sites/${SITE_ID}`;

/** [leaf, call, writePathShape] — call is () => unifi.<leaf>(...args, { dryRun: true }). */
const OFFICIAL_WRITES = [
	["networks.create", (u, o) => u.networks.create({ name: "New net", management: "GATEWAY", vlanId: 30 }, o)],
	["networks.delete", (u, o) => u.networks.delete("66666666-7777-4888-8999-000000000000", o)],
	["networks.update", (u, o) => u.networks.update("11111111-2222-4333-8444-555555555555", { dns: ["192.0.2.53"] }, o)],
	["wlans.create", (u, o) => u.wlans.create({ name: "Guest", type: "STANDARD" }, o)],
	["wlans.update", (u, o) => u.wlans.update(WLAN_ID, { name: "Lan", type: "STANDARD" }, o)],
	["wlans.delete", (u, o) => u.wlans.delete(WLAN_ID, o)],
	["clients.guest.authorize", (u, o) => u.clients.guest.authorize("a1b2c3d4-1111-4222-8333-444455556666", { timeLimitMinutes: 60 }, o)],
	["clients.guest.unauthorize", (u, o) => u.clients.guest.unauthorize("a1b2c3d4-1111-4222-8333-444455556666", o)],
	["devices.adopt", (u, o) => u.devices.adopt({ macAddress: "00:00:5e:00:53:aa", ignoreDeviceLimit: false }, o)],
	["devices.forget", (u, o) => u.devices.forget(DEVICE_ID, o)],
	["devices.action", (u, o) => u.devices.action(DEVICE_ID, { action: "RESTART" }, o)],
	["devices.port.action", (u, o) => u.devices.port.action(DEVICE_ID, 1, { action: "POWER_CYCLE" }, o)],
	["firewall.policies.create", (u, o) => u.firewall.policies.create({ name: "New policy", action: { type: "ALLOW" } }, o)],
	["firewall.policies.update", (u, o) => u.firewall.policies.update(POLICY_ID, { name: "Allow IoT to NTP", action: { type: "ALLOW" } }, o)],
	["firewall.policies.patch", (u, o) => u.firewall.policies.patch(POLICY_ID, { loggingEnabled: true }, o)],
	["firewall.policies.delete", (u, o) => u.firewall.policies.delete(POLICY_ID, o)],
	[
		"firewall.policies.ordering.set",
		(u, o) =>
			u.firewall.policies.ordering.set(
				{ orderedFirewallPolicyIds: { beforeSystemDefined: [], afterSystemDefined: [] } },
				{ sourceFirewallZoneId: ZONE_ID, destinationFirewallZoneId: ZONE_ID, ...o }
			)
	],
	["firewall.zones.create", (u, o) => u.firewall.zones.create({ name: "Lab zone", networkIds: [] }, o)],
	["firewall.zones.update", (u, o) => u.firewall.zones.update(ZONE_ID, { name: "Internal", networkIds: [] }, o)],
	["firewall.zones.delete", (u, o) => u.firewall.zones.delete(ZONE_ID, o)],
	["firewall.acl.create", (u, o) => u.firewall.acl.create({ name: "New rule", type: "IP", action: "ALLOW" }, o)],
	["firewall.acl.update", (u, o) => u.firewall.acl.update(ACL_ID, { name: "Block printer internet", type: "IP", action: "BLOCK" }, o)],
	["firewall.acl.delete", (u, o) => u.firewall.acl.delete(ACL_ID, o)],
	["firewall.acl.ordering.set", (u, o) => u.firewall.acl.ordering.set({ orderedAclRuleIds: [] }, o)],
	["firewall.matching.create", (u, o) => u.firewall.matching.create({ name: "New list", type: "IPV4" }, o)],
	["firewall.matching.update", (u, o) => u.firewall.matching.update(MATCHING_ID, { name: "NTP servers", type: "IPV4" }, o)],
	["firewall.matching.delete", (u, o) => u.firewall.matching.delete(MATCHING_ID, o)],
	[
		"dns.records.create",
		(u, o) => u.dns.records.create({ type: "A_RECORD", enabled: true, domain: "printer.example.com", ipv4Address: "192.0.2.50" }, o)
	],
	[
		"dns.records.update",
		(u, o) =>
			u.dns.records.update(
				"a1b2c3d4-0000-4000-8000-0000000000aa",
				{ type: "A_RECORD", enabled: true, domain: "printer.example.com", ipv4Address: "192.0.2.50" },
				o
			)
	],
	["dns.records.delete", (u, o) => u.dns.records.delete("a1b2c3d4-0000-4000-8000-0000000000aa", o)],
	["dns.forward.set", (u, o) => u.dns.forward.set({ domain: "printer.example.com", target: "192.0.2.53" }, o)],
	["dns.forward.set (PUT branch)", (u, o) => u.dns.forward.set({ domain: "lan.example.com", target: "192.0.2.54" }, o)],
	["hotspot.vouchers.create", (u, o) => u.hotspot.vouchers.create({ name: "guest", count: 1 }, o)],
	["hotspot.vouchers.delete (one)", (u, o) => u.hotspot.vouchers.delete(VOUCHER_ID, o)],
	["hotspot.vouchers.purge", (u, o) => u.hotspot.vouchers.purge(o)]
];

/** The legacy writes (each dual-path write also has an official dry-run case above). */
const LEGACY_WRITES = [
	["clients.fixed.ip.set", (u, o) => u.clients.fixed.ip.set("00:00:5e:00:53:01", "192.0.2.10", o)],
	["radius.users.create", (u, o) => u.radius.users.create([{ name: "device-auth-2", x_password: "doc-radius-pass-2" }], o)],
	[
		"radius.users.update",
		(u, o) => u.radius.users.update("r1a2b3c4d5e6f7a8b9c0d1e2", [{ _id: "r1a2b3c4d5e6f7a8b9c0d1e2", name: "device-auth-1" }], o)
	],
	["radius.users.delete", (u, o) => u.radius.users.delete("r1a2b3c4d5e6f7a8b9c0d1e2", o)],
	["dns.forward.set (legacy)", (u, o) => u.dns.forward.set({ domain: "printer.example.com", target: "192.0.2.53" }, o)]
];

describe("every write leaf: dryRun sends nothing", () => {
	test.each(OFFICIAL_WRITES.map(([name, call]) => [name, call]))(
		"official %s: the answer is the dry-run envelope and only GETs were sent",
		async (_name, call) => {
			const fetch = mockFetch(officialRoutes());
			const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
			const plan = await call(unifi, { dryRun: true });
			expect(plan.dryRun).toBe(true);
			expect(plan.capability).toBe("official");
			expect(plan.request).toMatchObject({ method: expect.any(String), url: expect.stringContaining(SITE) });
			// Every request was a read (or the login a legacy probe needs — none
			// here): no POST/PUT/PATCH/DELETE at all.
			for (const sent of fetch.calls) {
				expect(sent.method, sent.url).toBe("GET");
			}
			// No credential value and no session header in the answer.
			const rendered = JSON.stringify(plan);
			expect(rendered).not.toContain("doc-api-key");
			expect(rendered).not.toContain("Cookie");
			expect(rendered).not.toContain("X-API-KEY");
			await unifi.slothlet.shutdown();
		}
	);

	test.each(LEGACY_WRITES.map(([name, call]) => [name, call]))(
		"legacy %s: the answer is the dry-run envelope and only GETs plus the login were sent",
		async (_name, call) => {
			const fetch = mockFetch(legacyRoutes());
			const unifi = await createUnifi({
				baseUrl: CONTROLLER,
				fetch,
				credentials: { legacy: { username: "digby", password: "doc-password" } }
			});
			const plan = await call(unifi, { dryRun: true });
			expect(plan.dryRun).toBe(true);
			expect(plan.capability).toBe("legacy");
			expect(plan.request).toMatchObject({ method: expect.any(String), url: expect.stringContaining("/proxy/network/") });
			for (const sent of fetch.calls) {
				const isLogin = sent.method === "POST" && (sent.pathname === "/api/auth/login" || sent.pathname === "/api/login");
				expect(sent.method === "GET" || isLogin, sent.url).toBe(true);
			}
			const rendered = JSON.stringify(plan);
			expect(rendered).not.toContain("doc-password");
			expect(rendered).not.toContain("Cookie");
			await unifi.slothlet.shutdown();
		}
	);
});

describe("path safety of the {id}/{site} substitutions (review S-B)", () => {
	test("a traversal or query-injection id stays inside its one path segment", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({
			baseUrl: CONTROLLER,
			fetch,
			credentials: { legacy: { username: "digby", password: "doc-password" } }
		});
		const traversal = await unifi.radius.users.delete("../../rest/networkconf/abc", { dryRun: true });
		expect(new URL(traversal.request.url).pathname).toBe(
			"/proxy/network/v2/api/site/default/radius/users/..%2F..%2Frest%2Fnetworkconf%2Fabc"
		);
		const injection = await unifi.radius.users.delete("abc?x=1#", { dryRun: true });
		const url = new URL(injection.request.url);
		expect(url.search).toBe("");
		expect(url.pathname).toBe("/proxy/network/v2/api/site/default/radius/users/abc%3Fx%3D1%23");
		await unifi.slothlet.shutdown();
	});

	test("an official id of . or .. is refused before anything is sent", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
		await unifi.capabilities();
		const before = fetch.calls.length;
		await expect(unifi.firewall.policies.delete("..", { dryRun: true })).rejects.toMatchObject({ code: "VALIDATION_ID_REQUIRED" });
		await expect(unifi.firewall.policies.delete(".", { dryRun: true })).rejects.toMatchObject({ code: "VALIDATION_ID_REQUIRED" });
		expect(fetch.calls.length).toBe(before);
		await unifi.slothlet.shutdown();
	});

	test("an id that changes between reads is coerced to a string exactly once (review M-4)", async () => {
		// The r4 review's TOCTOU: requireId read String(value) three times and
		// the substitution read it again — an id answering "abc" for the first
		// N reads and ".." afterwards put DELETE /radius/ on the wire at N=6.
		// The id is coerced once in call() (legacy) and once in resolvePath()
		// (official); every read after that sees the same string, so for no
		// threshold N in 0..8 does ".." or an empty id reach the wire.
		//
		// radius.users.delete is the leaf that passes its id through uncoerced
		// (the r4 review's cite); the official leaves pre-refuse non-string ids,
		// so the official coercion is exercised on the closure itself.
		const fetch = mockFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({
			baseUrl: CONTROLLER,
			fetch,
			credentials: { apiKey: "doc-api-key", legacy: { username: "op", password: "doc-password" } }
		});
		await unifi.capabilities();
		for (let n = 0; n <= 8; n++) {
			// ".." after N reads: refused at N=0, "abc" (the first answer) at N>=1.
			let k = 0;
			const dotDot = { toString: () => (k++ < n ? "abc" : "..") };
			if (n === 0) {
				await expect(unifi.radius.users.delete(dotDot, { dryRun: true }), `legacy n=${n}`).rejects.toMatchObject({
					code: "VALIDATION_ID_REQUIRED"
				});
			} else {
				const plan = await unifi.radius.users.delete(dotDot, { dryRun: true });
				const path = new URL(plan.request.url).pathname;
				expect(path, `legacy n=${n} -> ${path}`).not.toMatch(/\/\.\.(\/|$)/);
				expect(path.endsWith("/abc"), `legacy n=${n} -> ${path}`).toBe(true);
			}
			// The real send must stay inside its one segment too.
			let k2 = 0;
			const dotDotReal = { toString: () => (k2++ < n ? "abc" : "..") };
			await unifi.radius.users.delete(dotDotReal).catch(() => {});
			// An empty id after N reads is refused at every threshold.
			let k3 = 0;
			const empty = { toString: () => (k3++ < n ? "" : "..") };
			await expect(unifi.radius.users.delete(empty, { dryRun: true }), `legacy empty n=${n}`).rejects.toMatchObject({
				code: "VALIDATION_ID_REQUIRED"
			});
		}
		// The official closure coerces in resolvePath — same thresholds.
		const officialFetch = mockFetch(officialRoutes());
		const official = createOfficialTransport({
			fetch: officialFetch,
			apiKey: "doc-api-key",
			baseUrl: CONTROLLER,
			officialBase: OFFICIAL_ROOT,
			timeoutMs: 5000,
			userAgent: "@cldmv/lib-unifi"
		});
		for (let n = 0; n <= 8; n++) {
			let k = 0;
			const dotDot = { toString: () => (k++ < n ? "abc" : "..") };
			if (n === 0) {
				await expect(official.call("networks.delete", { id: dotDot, dryRun: true }), `official n=${n}`).rejects.toMatchObject({
					code: "VALIDATION_ID_REQUIRED"
				});
			} else {
				const plan = await official.call("networks.delete", { id: dotDot, dryRun: true });
				const path = new URL(plan.request.url).pathname;
				expect(path, `official n=${n} -> ${path}`).not.toMatch(/\/\.\.(\/|$)/);
				expect(path.endsWith("/abc"), `official n=${n} -> ${path}`).toBe(true);
			}
			let k3 = 0;
			const empty = { toString: () => (k3++ < n ? "" : "..") };
			await expect(official.call("networks.delete", { id: empty, dryRun: true }), `official empty n=${n}`).rejects.toMatchObject({
				code: "VALIDATION_ID_REQUIRED"
			});
		}
		// Nothing on the wire carries a dot segment or an empty (trailing-slash) id.
		const bad = [...fetch.calls, ...officialFetch.calls]
			.map((call) => `${call.method} ${new URL(call.url).pathname}`)
			.filter((path) => /\/\.\.(\/|$)/.test(path) || path.endsWith("/"));
		expect(bad).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});
