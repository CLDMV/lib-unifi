/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/helpers/official-only-cases.mjs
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
 * @fileoverview The cases and the checks for the official-only operations on the shared walk (lib-unifi#33 stage 11): `official-only-walk` and
 * `official-only-walk-2` each run a half of `CASES` through `defineOfficialOnlyTests`.
 *
 * The routes the 404 case flips answer from a switch after the probe, so the probe sees a working surface and the leaf's own request is the
 * one refused.
 */

import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import {
	officialRoutes,
	legacyRoutes,
	mockFetch,
	CONTROLLER,
	OFFICIAL_ROOT,
	SITE_ID,
	DEVICE_ID,
	WLAN_ID,
	POLICY_ID,
	ZONE_ID,
	ACL_ID,
	MATCHING_ID,
	VOUCHER_ID,
	LAG_ID,
	STACK_ID,
	MCLAG_ID
} from "./routes.mjs";

const API_KEY = { apiKey: "doc-api-key" };
const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const SITE = `${OFFICIAL_ROOT}/sites/${SITE_ID}`;
const ID = "11111111-2222-4333-8444-555555555555";
const PROBLEM = { statusCode: 404, statusName: "NOT_FOUND", code: "api.not-found", message: "gone" };
const BODY = { name: "Example", enabled: true };
/** The policy ordering requires a zone pair as query parameters (lib-unifi#56). */
const ZONES = { sourceFirewallZoneId: ZONE_ID, destinationFirewallZoneId: ZONE_ID };
const ZONE_QUERY = `?sourceFirewallZoneId=${ZONE_ID}&destinationFirewallZoneId=${ZONE_ID}`;

/**
 * One row of the table: the operation, the request it sends (`path` is the pathname under the controller), the body a write carries and how
 * to call the leaf. `run(api, options)` takes the leaf's own options argument (`{ dryRun: true }`), which a read ignores. An optional sixth
 * member is the query string the request carries (`?name=value`), which a dry run's `request.url` shows.
 */
export const CASES = [
	["networks.create", "POST", `${SITE}/networks`, BODY, (a, o) => a.networks.create(BODY, o)],
	["networks.delete", "DELETE", `${SITE}/networks/${ID}`, null, (a, o) => a.networks.delete(ID, o)],
	[
		"clients.guest.authorize",
		"POST",
		`${SITE}/clients/${ID}/actions`,
		{ action: "AUTHORIZE_GUEST_ACCESS", timeLimitMinutes: 60 },
		(a, o) => a.clients.guest.authorize(ID, { timeLimitMinutes: 60 }, o)
	],
	[
		"clients.guest.unauthorize",
		"POST",
		`${SITE}/clients/${ID}/actions`,
		{ action: "UNAUTHORIZE_GUEST_ACCESS" },
		(a, o) => a.clients.guest.unauthorize(ID, o)
	],
	["devices.adopt", "POST", `${SITE}/devices`, BODY, (a, o) => a.devices.adopt(BODY, o)],
	["devices.forget", "DELETE", `${SITE}/devices/${ID}`, null, (a, o) => a.devices.forget(ID, o)],
	[
		"devices.action",
		"POST",
		`${SITE}/devices/${ID}/actions`,
		{ action: "RESTART" },
		(a, o) => a.devices.action(ID, { action: "RESTART" }, o)
	],
	[
		"devices.port.action",
		"POST",
		`${SITE}/devices/${ID}/interfaces/ports/3/actions`,
		{ action: "POWER_CYCLE" },
		(a, o) => a.devices.port.action(ID, 3, { action: "POWER_CYCLE" }, o)
	],
	["devices.tags.list", "GET", `${SITE}/device-tags`, null, (a) => a.devices.tags.list()],
	["devices.pending.list", "GET", `${OFFICIAL_ROOT}/pending-devices`, null, (a) => a.devices.pending.list()],
	[
		"devices.statistics.latest",
		"GET",
		`${SITE}/devices/${DEVICE_ID}/statistics/latest`,
		null,
		(a) => a.devices.statistics.latest(DEVICE_ID)
	],
	["dns.records.get", "GET", `${SITE}/dns/policies/${POLICY_ID}`, null, (a) => a.dns.records.get(POLICY_ID)],
	["firewall.policies.list", "GET", `${SITE}/firewall/policies`, null, (a) => a.firewall.policies.list()],
	["firewall.policies.create", "POST", `${SITE}/firewall/policies`, BODY, (a, o) => a.firewall.policies.create(BODY, o)],
	["firewall.policies.get", "GET", `${SITE}/firewall/policies/${POLICY_ID}`, null, (a) => a.firewall.policies.get(POLICY_ID)],
	[
		"firewall.policies.update",
		"PUT",
		`${SITE}/firewall/policies/${POLICY_ID}`,
		BODY,
		(a, o) => a.firewall.policies.update(POLICY_ID, BODY, o)
	],
	[
		"firewall.policies.patch",
		"PATCH",
		`${SITE}/firewall/policies/${POLICY_ID}`,
		BODY,
		(a, o) => a.firewall.policies.patch(POLICY_ID, BODY, o)
	],
	[
		"firewall.policies.delete",
		"DELETE",
		`${SITE}/firewall/policies/${POLICY_ID}`,
		null,
		(a, o) => a.firewall.policies.delete(POLICY_ID, o)
	],
	[
		"firewall.policies.ordering.get",
		"GET",
		`${SITE}/firewall/policies/ordering`,
		null,
		(a) => a.firewall.policies.ordering.get(ZONES),
		ZONE_QUERY
	],
	[
		"firewall.policies.ordering.set",
		"PUT",
		`${SITE}/firewall/policies/ordering`,
		BODY,
		(a, o) => a.firewall.policies.ordering.set(BODY, { ...ZONES, ...o }),
		ZONE_QUERY
	],
	["firewall.zones.list", "GET", `${SITE}/firewall/zones`, null, (a) => a.firewall.zones.list()],
	["firewall.zones.create", "POST", `${SITE}/firewall/zones`, BODY, (a, o) => a.firewall.zones.create(BODY, o)],
	["firewall.zones.get", "GET", `${SITE}/firewall/zones/${ZONE_ID}`, null, (a) => a.firewall.zones.get(ZONE_ID)],
	["firewall.zones.update", "PUT", `${SITE}/firewall/zones/${ZONE_ID}`, BODY, (a, o) => a.firewall.zones.update(ZONE_ID, BODY, o)],
	["firewall.zones.delete", "DELETE", `${SITE}/firewall/zones/${ZONE_ID}`, null, (a, o) => a.firewall.zones.delete(ZONE_ID, o)],
	["firewall.acl.list", "GET", `${SITE}/acl-rules`, null, (a) => a.firewall.acl.list()],
	["firewall.acl.create", "POST", `${SITE}/acl-rules`, BODY, (a, o) => a.firewall.acl.create(BODY, o)],
	["firewall.acl.get", "GET", `${SITE}/acl-rules/${ACL_ID}`, null, (a) => a.firewall.acl.get(ACL_ID)],
	["firewall.acl.update", "PUT", `${SITE}/acl-rules/${ACL_ID}`, BODY, (a, o) => a.firewall.acl.update(ACL_ID, BODY, o)],
	["firewall.acl.delete", "DELETE", `${SITE}/acl-rules/${ACL_ID}`, null, (a, o) => a.firewall.acl.delete(ACL_ID, o)],
	["firewall.acl.ordering.get", "GET", `${SITE}/acl-rules/ordering`, null, (a) => a.firewall.acl.ordering.get()],
	["firewall.acl.ordering.set", "PUT", `${SITE}/acl-rules/ordering`, BODY, (a, o) => a.firewall.acl.ordering.set(BODY, o)],
	["firewall.matching.list", "GET", `${SITE}/traffic-matching-lists`, null, (a) => a.firewall.matching.list()],
	["firewall.matching.create", "POST", `${SITE}/traffic-matching-lists`, BODY, (a, o) => a.firewall.matching.create(BODY, o)],
	["firewall.matching.get", "GET", `${SITE}/traffic-matching-lists/${MATCHING_ID}`, null, (a) => a.firewall.matching.get(MATCHING_ID)],
	[
		"firewall.matching.update",
		"PUT",
		`${SITE}/traffic-matching-lists/${MATCHING_ID}`,
		BODY,
		(a, o) => a.firewall.matching.update(MATCHING_ID, BODY, o)
	],
	[
		"firewall.matching.delete",
		"DELETE",
		`${SITE}/traffic-matching-lists/${MATCHING_ID}`,
		null,
		(a, o) => a.firewall.matching.delete(MATCHING_ID, o)
	],
	["wlans.list", "GET", `${SITE}/wifi/broadcasts`, null, (a) => a.wlans.list()],
	["wlans.create", "POST", `${SITE}/wifi/broadcasts`, BODY, (a, o) => a.wlans.create(BODY, o)],
	["wlans.get", "GET", `${SITE}/wifi/broadcasts/${WLAN_ID}`, null, (a) => a.wlans.get(WLAN_ID)],
	["wlans.update", "PUT", `${SITE}/wifi/broadcasts/${WLAN_ID}`, BODY, (a, o) => a.wlans.update(WLAN_ID, BODY, o)],
	["wlans.delete", "DELETE", `${SITE}/wifi/broadcasts/${WLAN_ID}`, null, (a, o) => a.wlans.delete(WLAN_ID, o)],
	["hotspot.vouchers.list", "GET", `${SITE}/hotspot/vouchers`, null, (a) => a.hotspot.vouchers.list()],
	["hotspot.vouchers.create", "POST", `${SITE}/hotspot/vouchers`, BODY, (a, o) => a.hotspot.vouchers.create(BODY, o)],
	["hotspot.vouchers.get", "GET", `${SITE}/hotspot/vouchers/${VOUCHER_ID}`, null, (a) => a.hotspot.vouchers.get(VOUCHER_ID)],
	["hotspot.vouchers.delete", "DELETE", `${SITE}/hotspot/vouchers/${VOUCHER_ID}`, null, (a, o) => a.hotspot.vouchers.delete(VOUCHER_ID, o)],
	[
		"hotspot.vouchers.purge",
		"DELETE",
		`${SITE}/hotspot/vouchers`,
		null,
		(a, o) => a.hotspot.vouchers.purge(o?.dryRun ? { dryRun: true } : { confirm: true })
	],
	["radius.profiles.list", "GET", `${SITE}/radius/profiles`, null, (a) => a.radius.profiles.list()],
	["switching.lags.list", "GET", `${SITE}/switching/lags`, null, (a) => a.switching.lags.list()],
	["switching.lags.get", "GET", `${SITE}/switching/lags/${LAG_ID}`, null, (a) => a.switching.lags.get(LAG_ID)],
	["switching.stacks.list", "GET", `${SITE}/switching/switch-stacks`, null, (a) => a.switching.stacks.list()],
	["switching.stacks.get", "GET", `${SITE}/switching/switch-stacks/${STACK_ID}`, null, (a) => a.switching.stacks.get(STACK_ID)],
	["switching.mclag.list", "GET", `${SITE}/switching/mc-lag-domains`, null, (a) => a.switching.mclag.list()],
	["switching.mclag.get", "GET", `${SITE}/switching/mc-lag-domains/${MCLAG_ID}`, null, (a) => a.switching.mclag.get(MCLAG_ID)],
	["vpn.servers.list", "GET", `${SITE}/vpn/servers`, null, (a) => a.vpn.servers.list()],
	["vpn.tunnels.list", "GET", `${SITE}/vpn/site-to-site-tunnels`, null, (a) => a.vpn.tunnels.list()],
	["wan.list", "GET", `${SITE}/wans`, null, (a) => a.wan.list()],
	["dpi.applications.list", "GET", `${OFFICIAL_ROOT}/dpi/applications`, null, (a) => a.dpi.applications.list()],
	["dpi.categories.list", "GET", `${OFFICIAL_ROOT}/dpi/categories`, null, (a) => a.dpi.categories.list()],
	["countries.list", "GET", `${OFFICIAL_ROOT}/countries`, null, (a) => a.countries.list()]
];

/** The operations whose leaves gate on the probe's own verdict and answer their own refusal when the official lane is not usable. */
const OWN_GATE = new Set(["devices.statistics.latest", "dns.records.get"]);

const isRead = (method) => method === "GET";

/** A switch the 404 case flips after the probe: the route answers 404 only once it is on. */
function refusal(method, path) {
	const state = { on: false };
	return { state, route: { method, path, status: 404, body: PROBLEM, match: () => state.on } };
}

/** The wire calls made after `since`, minus the site lookup every site-scoped route starts with. */
const sentSince = (fetch, since) => fetch.calls.slice(since).filter((call) => call.pathname !== `${OFFICIAL_ROOT}/sites`);

/** Runs `body` with a fresh instance and always shuts it down, so a failing assertion does not leave the instance behind. */
async function withInstance(routes, credentials, body) {
	const fetch = mockFetch(routes);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials });
	try {
		return await body(unifi, fetch);
	} finally {
		await unifi.slothlet.shutdown();
	}
}

/**
 * Defines the per-operation tests for a slice of `CASES`.
 * @param {typeof CASES} cases
 */
export function defineOfficialOnlyTests(cases) {
	describe.each(cases)("%s", (op, method, path, body, run, query = "") => {
		test("sends the same request as before, and is reported as walked", () =>
			withInstance(officialRoutes(), API_KEY, async (unifi, fetch) => {
				const before = (await unifi.capabilities()).operations[op];
				// Never called yet: untried, not not-migrated, with the one official row planned.
				expect(before.status).toBe("untried");
				expect(before.planned.first).toMatch(new RegExp(`^${op.replaceAll(".", "\\.")}@official:`));
				const rowId = before.planned.first;

				if (!isRead(method)) {
					// A dry run sends nothing and names the row it would use.
					const since = fetch.calls.length;
					const plan = await run(unifi, { dryRun: true });
					expect(plan).toMatchObject({
						dryRun: true,
						capability: "official",
						request: { method, url: `${CONTROLLER}${path}${query}`, body },
						row: { id: rowId }
					});
					expect(plan.candidates).toEqual([rowId]);
					expect(sentSince(fetch, since).filter((call) => call.method !== "GET")).toEqual([]);
				}

				// The live call: one request, the same method, path and body the hand-written dispatch sent.
				const since = fetch.calls.length;
				const result = await run(unifi, {});
				const sent = sentSince(fetch, since);
				expect(sent.map((call) => `${call.method} ${call.pathname}`)).toEqual([`${method} ${path}`]);
				expect(sent[0].body === null || sent[0].body === undefined ? null : JSON.parse(sent[0].body)).toEqual(body);

				// A write that answered carries the row and the attempt on top of its old fields.
				if (!isRead(method)) {
					expect(result).toMatchObject({
						ok: true,
						capability: "official",
						row: { id: rowId },
						attempts: [{ row: rowId, outcome: "answered", status: 200 }]
					});
					expect("response" in result).toBe(true);
				}

				const after = (await unifi.capabilities()).operations[op];
				expect(after).toMatchObject({ status: "answered", row: rowId, reason: expect.any(String) });
				expect(after.attempts).toHaveLength(1);
			}));

		test("a 404 on its only row is the controller's own ApiError, one attempt, tagged with the row", () => {
			const { state, route } = refusal(method, path);
			return withInstance([route, ...officialRoutes()], API_KEY, async (unifi) => {
				const rowId = (await unifi.capabilities()).operations[op].planned.first;
				state.on = true;
				const error = await run(unifi, {}).catch((e) => e);
				expect(error).toMatchObject({ name: "ApiError", status: 404, route: rowId });
				expect(error.message).toMatch(
					new RegExp(`^${method} ${CONTROLLER.replaceAll(".", "\\.")}${path.replaceAll(".", "\\.")}(\\?[^ ]*)? answered 404: gone$`)
				);
				expect(error.attempts).toHaveLength(1);
				expect(error.attempts[0]).toMatchObject({ row: rowId, lane: "official", method, outcome: "refused", status: 404 });
				if (isRead(method)) expect(error.writeState).toBeUndefined();
				else expect(error.writeState).toBe("not-applied");
				expect((await unifi.capabilities()).operations[op]).toMatchObject({ status: "unavailable", row: null });
			});
		});
	});

	describe("on an instance with no official surface", () => {
		let unifi;
		let fetch;
		beforeAll(async () => {
			fetch = mockFetch(legacyRoutes());
			unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
			await unifi.capabilities();
		});
		afterAll(async () => {
			await unifi.slothlet.shutdown();
		});

		test.each(cases.filter(([op]) => !OWN_GATE.has(op)))(
			"%s is refused with the leaf's own message, nothing sent",
			async (op, _method, _path, _body, run) => {
				const since = fetch.calls.length;
				const capability = op.split(".").slice(0, -1).join(".");
				const error = await run(unifi, {}).catch((e) => e);
				expect(error).toMatchObject({ name: "CapabilityError", code: "CAPABILITY_UNAVAILABLE", capability });
				expect(error.message).toBe(
					`the ${capability} surface is official-Integration-API only and the official path is unavailable (no API key, or the controller refused it)`
				);
				expect(fetch.calls.slice(since)).toEqual([]);
			}
		);
	});
}
