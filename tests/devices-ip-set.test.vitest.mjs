/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/devices-ip-set.test.vitest.mjs
 *	@Date: 2026-12-09T17:29:26-08:00 (1796866166)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T17:44:19-08:00 (1796867059)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Tests for `devices.ip.set`: the fixed address of an adopted device, written through the device's own
 * `config_network` (`PUT rest/device/{id}`). Hand-written rows only: documentation MACs (RFC 7042) and documentation addresses (RFC 5737).
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const MAC = "00:00:5e:00:53:31";
const ID = "d1a2b3c4d5e6f7a8b9c0d131";
const STATIC = {
	type: "static",
	ip: "192.0.2.10",
	netmask: "255.255.255.0",
	gateway: "192.0.2.1",
	dns1: "192.0.2.2",
	dns2: "192.0.2.3",
	dnssuffix: "example.test",
	bonding_enabled: false
};

/** A legacy stat/device row for an adopted device. */
const row = (extra = {}) => ({
	_id: ID,
	mac: MAC,
	ip: "192.0.2.10",
	name: "doc-switch",
	type: "usw",
	model: "US8",
	adopted: true,
	state: 1,
	config_network: { ...STATIC },
	...extra
});

const OK_PUT = { method: "PUT", path: /\/rest\/device\/[^/]+$/, body: { meta: { rc: "ok" }, data: [] } };
const writeCalls = (fetch) => fetch.calls.filter((call) => call.method !== "GET" && !/\/auth\/login$|\/api\/login$/.test(call.pathname));
const putCalls = (fetch) => fetch.calls.filter((call) => call.method === "PUT");
const bodyOf = (call) => JSON.parse(call.body);

/** A legacy controller serving these device rows (the array is served by reference, so a test can change it). */
async function open({ devices = [row()], put = [OK_PUT], wrap = (fetch) => fetch } = {}) {
	const fetch = mockFetch([
		{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: devices } },
		...put,
		...legacyRoutes({ devices: false })
	]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: wrap(fetch), credentials: LEGACY_CREDS });
	return { unifi, fetch };
}

describe("devices.ip.set", () => {
	test("writes a static config_network to rest/device/{id} and says which write it used", async () => {
		const { unifi, fetch } = await open();
		const result = await unifi.devices.ip.set(MAC, "192.0.2.50");
		expect(result).toMatchObject({ ok: true, mac: MAC, ip: "192.0.2.50", id: ID, write: "device-config" });
		const puts = putCalls(fetch);
		expect(puts).toHaveLength(1);
		expect(puts[0].pathname).toMatch(new RegExp(`/rest/device/${ID}$`));
		expect(bodyOf(puts[0])).toEqual({ config_network: { ...STATIC, ip: "192.0.2.50" } });
		expect(fetch.calls.some((call) => /\/rest\/user/.test(call.pathname) && call.method !== "GET")).toBe(false);
		await unifi.slothlet.shutdown();
	});

	test("merges into the current config_network: fields the caller did not set are kept as the device has them", async () => {
		const { unifi, fetch } = await open({
			devices: [row({ config_network: { ...STATIC, dnssuffix: "lan.example.test", bonding_enabled: true } })]
		});
		await unifi.devices.ip.set(MAC, "192.0.2.51");
		expect(bodyOf(putCalls(fetch)[0]).config_network).toEqual({
			...STATIC,
			ip: "192.0.2.51",
			dnssuffix: "lan.example.test",
			bonding_enabled: true
		});
		await unifi.slothlet.shutdown();
	});

	test("the caller's netmask, gateway and DNS replace the current ones", async () => {
		const { unifi, fetch } = await open();
		await unifi.devices.ip.set(MAC, "198.51.100.20", {
			netmask: "255.255.255.128",
			gateway: "198.51.100.1",
			dns1: "198.51.100.2",
			dns2: "198.51.100.3"
		});
		expect(bodyOf(putCalls(fetch)[0]).config_network).toEqual({
			...STATIC,
			ip: "198.51.100.20",
			netmask: "255.255.255.128",
			gateway: "198.51.100.1",
			dns1: "198.51.100.2",
			dns2: "198.51.100.3"
		});
		await unifi.slothlet.shutdown();
	});

	test("a DHCP device takes the netmask, gateway and DNS it is given; without them nothing is derived and nothing is written", async () => {
		const { unifi, fetch } = await open({ devices: [row({ config_network: { type: "dhcp" } })] });
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50")).rejects.toMatchObject({ code: "VALIDATION_DEVICE_NETMASK_REQUIRED" });
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50", { netmask: "255.255.255.0" })).rejects.toMatchObject({
			code: "VALIDATION_DEVICE_GATEWAY_REQUIRED"
		});
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50", { netmask: "255.255.255.0", gateway: "192.0.2.1" })).rejects.toMatchObject({
			code: "VALIDATION_DEVICE_DNS_REQUIRED"
		});
		expect(writeCalls(fetch)).toHaveLength(0);
		const done = await unifi.devices.ip.set(MAC, "192.0.2.50", { netmask: "255.255.255.0", gateway: "192.0.2.1", dns1: "192.0.2.2" });
		expect(done.ok).toBe(true);
		expect(bodyOf(putCalls(fetch)[0])).toEqual({
			config_network: { type: "static", ip: "192.0.2.50", netmask: "255.255.255.0", gateway: "192.0.2.1", dns1: "192.0.2.2" }
		});
		await unifi.slothlet.shutdown();
	});

	test("M-1: the netmask, gateway and DNS left on a DHCP block are not the device's own: they are never copied", async () => {
		const leftovers = {
			type: "dhcp",
			ip: "192.0.2.10",
			netmask: "255.255.255.0",
			gateway: "192.0.2.1",
			dns1: "192.0.2.2",
			dns2: "192.0.2.3",
			dnssuffix: "example.test"
		};
		const { unifi, fetch } = await open({ devices: [row({ config_network: leftovers })] });
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50")).rejects.toMatchObject({ code: "VALIDATION_DEVICE_NETMASK_REQUIRED" });
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50", { netmask: "255.255.255.0" })).rejects.toMatchObject({
			code: "VALIDATION_DEVICE_GATEWAY_REQUIRED"
		});
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50", { netmask: "255.255.255.0", gateway: "192.0.2.1" })).rejects.toMatchObject({
			code: "VALIDATION_DEVICE_DNS_REQUIRED"
		});
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.devices.ip.set(MAC, "192.0.2.50", { netmask: "255.255.255.0", gateway: "192.0.2.254", dns1: "192.0.2.8" });
		expect(bodyOf(putCalls(fetch)[0]).config_network).toEqual({
			type: "static",
			ip: "192.0.2.50",
			netmask: "255.255.255.0",
			gateway: "192.0.2.254",
			dns1: "192.0.2.8",
			dnssuffix: "example.test"
		});
		await unifi.slothlet.shutdown();
	});

	test("a type-less config_network is not a static block either", async () => {
		const { unifi, fetch } = await open({
			devices: [row({ config_network: { ip: "192.0.2.10", netmask: "255.255.255.0", gateway: "192.0.2.1" } })]
		});
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50")).rejects.toMatchObject({ code: "VALIDATION_DEVICE_NETMASK_REQUIRED" });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("S-3: a static block with no dns1 is refused unless the caller gives one (a hostname inform URL cannot resolve without DNS)", async () => {
		const noDns = { ...STATIC, dns1: undefined };
		const { unifi, fetch } = await open({ devices: [row({ config_network: noDns })] });
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50")).rejects.toMatchObject({ code: "VALIDATION_DEVICE_DNS_REQUIRED" });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.devices.ip.set(MAC, "192.0.2.50", { dns1: "192.0.2.2" });
		expect(bodyOf(putCalls(fetch)[0]).config_network).toMatchObject({ dns1: "192.0.2.2", ip: "192.0.2.50" });
		await unifi.slothlet.shutdown();
	});

	test("M-2 and N-6: a gateway equal to the address, or to the network address, is refused", async () => {
		const { unifi, fetch } = await open();
		await expect(unifi.devices.ip.set(MAC, "192.0.2.1")).rejects.toMatchObject({ code: "VALIDATION_DEVICE_GATEWAY" });
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50", { gateway: "192.0.2.50" })).rejects.toMatchObject({
			code: "VALIDATION_DEVICE_GATEWAY"
		});
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50", { gateway: "192.0.2.0" })).rejects.toMatchObject({
			code: "VALIDATION_DEVICE_GATEWAY"
		});
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50", { gateway: "192.0.2.255" })).rejects.toMatchObject({
			code: "VALIDATION_DEVICE_GATEWAY"
		});
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test.each([["true"], [1], [0], [null], [{}]])("S-1: dryRun %j is not a boolean: refused, never read as a real write", async (dryRun) => {
		const { unifi, fetch } = await open();
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50", { dryRun })).rejects.toMatchObject({ code: "VALIDATION_DEVICE_OPTIONS" });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test.each([
		["udm", "UDM"],
		["ugw", "UGW3"],
		["uxg", "UXG-Lite"]
	])(
		"S-2: a gateway-class device (%s) is refused with DEVICE_GATEWAY_UNVERIFIED: no source covers what its config_network controls",
		async (type, model) => {
			const { unifi, fetch } = await open({ devices: [row({ type, model })] });
			await expect(unifi.devices.ip.set(MAC, "192.0.2.50")).rejects.toMatchObject({ code: "DEVICE_GATEWAY_UNVERIFIED" });
			await expect(unifi.devices.ip.set(MAC, "192.0.2.50", { dryRun: true })).rejects.toMatchObject({ code: "DEVICE_GATEWAY_UNVERIFIED" });
			expect(writeCalls(fetch)).toHaveLength(0);
			await unifi.slothlet.shutdown();
		}
	);

	test("the device is found by MAC (any case, colons or dashes) or by its _id; an unknown device is a 404-shaped error and nothing is written", async () => {
		const { unifi, fetch } = await open();
		expect((await unifi.devices.ip.set(MAC.toUpperCase().replaceAll(":", "-"), "192.0.2.52")).id).toBe(ID);
		expect((await unifi.devices.ip.set(ID, "192.0.2.53")).mac).toBe(MAC);
		const before = putCalls(fetch).length;
		await expect(unifi.devices.ip.set("00:00:5e:00:53:99", "192.0.2.54")).rejects.toMatchObject({ code: "API_ERROR", status: 404 });
		expect(putCalls(fetch)).toHaveLength(before);
		await unifi.slothlet.shutdown();
	});

	test("the device is read again before every write", async () => {
		const devices = [row()];
		const { unifi, fetch } = await open({ devices });
		await unifi.devices.ip.set(MAC, "192.0.2.55");
		devices[0].config_network = { ...STATIC, gateway: "192.0.2.254", dns1: "192.0.2.9" };
		await unifi.devices.ip.set(MAC, "192.0.2.56");
		const puts = putCalls(fetch).map(bodyOf);
		expect(puts[0].config_network).toMatchObject({ gateway: "192.0.2.1", dns1: "192.0.2.2" });
		expect(puts[1].config_network).toMatchObject({ gateway: "192.0.2.254", dns1: "192.0.2.9", ip: "192.0.2.56" });
		expect(fetch.calls.filter((call) => call.method === "GET" && /\/stat\/device$/.test(call.pathname)).length).toBeGreaterThanOrEqual(2);
		await unifi.slothlet.shutdown();
	});

	test("refuses a device that is not adopted, or has no config_network, and sends nothing", async () => {
		const { unifi, fetch } = await open({
			devices: [row({ adopted: false }), row({ _id: "d1a2b3c4d5e6f7a8b9c0d132", mac: "00:00:5e:00:53:32", config_network: undefined })]
		});
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50")).rejects.toMatchObject({ code: "VALIDATION_DEVICE_NOT_ADOPTED" });
		await expect(unifi.devices.ip.set("00:00:5e:00:53:32", "192.0.2.50")).rejects.toMatchObject({
			code: "VALIDATION_DEVICE_NO_NETWORK_CONFIG"
		});
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test.each([
		["octet above 255", "192.0.2.256"],
		["not an address", "doc-host"],
		["a number", 3232235777],
		["missing", undefined]
	])("refuses an address that is not canonical: %s", async (_label, ip) => {
		const { unifi, fetch } = await open();
		await expect(unifi.devices.ip.set(MAC, ip)).rejects.toMatchObject({ code: "VALIDATION_IP" });
		expect(fetch.calls.filter((call) => /\/stat\/device$/.test(call.pathname))).toHaveLength(0);
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test.each([
		["leading zeros", "192.0.2.050"],
		["leading whitespace", " 192.0.2.50"],
		["trailing whitespace", "192.0.2.50 "]
	])("repairs an address that is not canonical and writes the canonical form: %s", async (_label, ip) => {
		const { unifi, fetch } = await open();
		await expect(unifi.devices.ip.set(MAC, ip)).resolves.toMatchObject({ ok: true, ip: "192.0.2.50" });
		expect(bodyOf(putCalls(fetch)[0]).config_network.ip).toBe("192.0.2.50");
		await unifi.slothlet.shutdown();
	});

	test.each([
		["the network address", "192.0.2.0"],
		["the broadcast address", "192.0.2.255"],
		["a loopback address", "127.0.0.1"]
	])("refuses %s as a host address (under the device's netmask) and writes nothing", async (_label, ip) => {
		const { unifi, fetch } = await open();
		await expect(unifi.devices.ip.set(MAC, ip)).rejects.toMatchObject({ code: "VALIDATION_IP" });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("refuses a bad device argument, a bad netmask, a gateway outside the subnet, an address outside the gateway's subnet and unknown options", async () => {
		const { unifi, fetch } = await open();
		await expect(unifi.devices.ip.set("", "192.0.2.50")).rejects.toMatchObject({ code: "VALIDATION_DEVICE_REQUIRED" });
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50", { netmask: "255.0.255.0" })).rejects.toMatchObject({
			code: "VALIDATION_DEVICE_NETMASK"
		});
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50", { gateway: "198.51.100.1" })).rejects.toMatchObject({
			code: "VALIDATION_DEVICE_GATEWAY"
		});
		await expect(unifi.devices.ip.set(MAC, "198.51.100.50")).rejects.toMatchObject({ code: "VALIDATION_DEVICE_GATEWAY" });
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50", { dns1: "192.0.2.002" })).rejects.toMatchObject({ code: "VALIDATION_IP" });
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50", { mtu: 1500 })).rejects.toMatchObject({ code: "VALIDATION_DEVICE_OPTIONS" });
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50", [])).rejects.toMatchObject({ code: "VALIDATION_DEVICE_OPTIONS" });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("dryRun sends nothing with a side effect and answers the request it would send", async () => {
		const { unifi, fetch } = await open();
		const result = await unifi.devices.ip.set(MAC, "192.0.2.57", { dryRun: true });
		expect(result).toMatchObject({ dryRun: true, mac: MAC, ip: "192.0.2.57", id: ID, write: "device-config" });
		expect(result.request.method).toBe("PUT");
		expect(result.request.url).toMatch(new RegExp(`/rest/device/${ID}$`));
		expect(result.request.body).toEqual({ config_network: { ...STATIC, ip: "192.0.2.57" } });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("dryRun refuses what a write refuses", async () => {
		const { unifi, fetch } = await open({ devices: [row({ adopted: false })] });
		await expect(unifi.devices.ip.set(MAC, "192.0.2.57", { dryRun: true })).rejects.toMatchObject({
			code: "VALIDATION_DEVICE_NOT_ADOPTED"
		});
		await expect(unifi.devices.ip.set(MAC, "192.0.2.256", { dryRun: true })).rejects.toMatchObject({ code: "VALIDATION_IP" });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("the official lane has no device-config write: a CapabilityError, nothing sent", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50")).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		await expect(unifi.devices.ip.set(MAC, "192.0.2.50", { dryRun: true })).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a controller rejection is thrown as an ApiError; a transport error is thrown as a TransportError and never retried", async () => {
		const reject = { ...OK_PUT, status: 400, body: { meta: { rc: "error", msg: "api.err.InvalidPayload" }, data: [] } };
		const a = await open({ put: [reject] });
		await expect(a.unifi.devices.ip.set(MAC, "192.0.2.58")).rejects.toMatchObject({ code: "API_ERROR", status: 400 });
		expect(putCalls(a.fetch)).toHaveLength(1);
		await a.unifi.slothlet.shutdown();

		const failPut =
			(fetch) =>
			async (url, init = {}) => {
				if ((init.method ?? "GET").toUpperCase() === "PUT") {
					fetch.calls.push({ method: "PUT", url: String(url), pathname: new URL(String(url)).pathname, body: init.body });
					throw new Error("socket hang up");
				}
				return fetch(url, init);
			};
		const b = await open({ wrap: failPut });
		await expect(b.unifi.devices.ip.set(MAC, "192.0.2.58")).rejects.toMatchObject({ code: "TRANSPORT_REQUEST_FAILED" });
		expect(putCalls(b.fetch)).toHaveLength(1);
		await b.unifi.slothlet.shutdown();
	});
	test("the result names the lane and the write; via: legacy is the same write; via: official is a CapabilityError with nothing sent (no official route exists)", async () => {
		const { unifi, fetch } = await open();
		expect(await unifi.devices.ip.set(MAC, "192.0.2.60")).toMatchObject({ write: "device-config", lane: "legacy" });
		expect(await unifi.devices.ip.set(MAC, "192.0.2.61", { via: "legacy" })).toMatchObject({ write: "device-config", lane: "legacy" });
		expect(await unifi.devices.ip.set(MAC, "192.0.2.62", { via: "legacy", dryRun: true })).toMatchObject({ dryRun: true, lane: "legacy" });
		const puts = putCalls(fetch).length;
		await expect(unifi.devices.ip.set(MAC, "192.0.2.63", { via: "official" })).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		await expect(unifi.devices.ip.set(MAC, "192.0.2.63", { via: "official", dryRun: true })).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE"
		});
		expect(putCalls(fetch)).toHaveLength(puts);
		await expect(unifi.devices.ip.set(MAC, "192.0.2.63", { via: "everything" })).rejects.toMatchObject({ code: "VALIDATION_VIA" });
		await unifi.slothlet.shutdown();
	});
});
