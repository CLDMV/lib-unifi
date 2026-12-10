/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/ip-lanes.test.vitest.mjs
 *	@Date: 2026-12-09T17:43:40-08:00 (1796867020)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T17:44:18-08:00 (1796867058)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Tests for the address-write lanes: `caps.ip` (which API carries each address write) and `resolveLane` (what `via` picks).
 * The official route table for address writes is empty (no published Integration API operation sets a device or client address), so the
 * official outcome is exercised with an injected table and an injected capability report. Hand-written values only.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { ipCapabilities, OFFICIAL_IP_SINCE, readVia, resolveLane, resolveWritableLane } from "../src/lib/ip-lane.mjs";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const LEGACY_UP = { official: false, applicationVersion: null, endpointVersion: "unifi_os_v2", fixedIp: "legacy" };

describe("ipCapabilities", () => {
	test("the shipped table has no official address write, so a controller with both lanes reports legacy", () => {
		expect(OFFICIAL_IP_SINCE).toEqual({ device: null, client: null });
		expect(ipCapabilities({ official: true, applicationVersion: "11.1.61", endpointVersion: "unifi_os_v2", fixedIp: "legacy" })).toEqual({
			device: "legacy",
			client: "legacy"
		});
	});

	test("an official-only controller and a controller with no credentials report none (the legacy write is not available)", () => {
		expect(ipCapabilities({ official: true, applicationVersion: "11.1.61", endpointVersion: null, fixedIp: "none" })).toEqual({
			device: "none",
			client: "none"
		});
		expect(ipCapabilities({ official: false, applicationVersion: null, endpointVersion: null, fixedIp: "none" })).toEqual({
			device: "none",
			client: "none"
		});
	});

	test("with a table entry, official is reported from that application version on, per write, and never when the version is unknown", () => {
		const since = { device: "10.0.0", client: null };
		const report = (applicationVersion, official = true) => ({ ...LEGACY_UP, official, applicationVersion });
		expect(ipCapabilities(report("10.5.67"), since)).toEqual({ device: "official", client: "legacy" });
		expect(ipCapabilities(report("10.0.0"), since)).toEqual({ device: "official", client: "legacy" });
		expect(ipCapabilities(report("9.9.99"), since)).toEqual({ device: "legacy", client: "legacy" });
		expect(ipCapabilities(report("11.0.97"), since).device).toBe("official");
		expect(ipCapabilities(report(null), since).device).toBe("legacy");
		expect(ipCapabilities(report("10.5.67", false), since).device).toBe("legacy");
		expect(ipCapabilities({ official: true, applicationVersion: "10.5.67", endpointVersion: null, fixedIp: "none" }, since)).toEqual({
			device: "official",
			client: "none"
		});
	});

	test("the probe puts it on the capability report", async () => {
		const legacy = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(legacyRoutes()), credentials: LEGACY_CREDS });
		expect((await legacy.capabilities()).ip).toEqual({ device: "legacy", client: "legacy" });
		await legacy.slothlet.shutdown();
		const official = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(officialRoutes()), credentials: { apiKey: "doc-api-key" } });
		expect((await official.capabilities()).ip).toEqual({ device: "none", client: "none" });
		await official.slothlet.shutdown();
		const both = await createUnifi({
			baseUrl: CONTROLLER,
			fetch: mockFetch([...officialRoutes(), ...legacyRoutes()]),
			credentials: { apiKey: "doc-api-key", ...LEGACY_CREDS }
		});
		expect((await both.capabilities()).ip).toEqual({ device: "legacy", client: "legacy" });
		await both.slothlet.shutdown();
		const none = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch([]) });
		expect((await none.capabilities()).ip).toEqual({ device: "none", client: "none" });
		await none.slothlet.shutdown();
	});
});

describe("readVia and resolveLane", () => {
	test("via is auto, official or legacy; anything else is VALIDATION_VIA", () => {
		expect(readVia(undefined)).toBe("auto");
		for (const via of ["auto", "official", "legacy"]) expect(readVia(via)).toBe(via);
		for (const bad of ["Legacy", "", null, 1, {}]) expect(() => readVia(bad)).toThrow(expect.objectContaining({ code: "VALIDATION_VIA" }));
	});

	test("auto: the documented API wherever the capability report says it is supported, else legacy", () => {
		expect(resolveLane("device", { ip: { device: "official", client: "legacy" } }, "auto")).toBe("official");
		expect(resolveLane("client", { ip: { device: "official", client: "legacy" } }, "auto")).toBe("legacy");
		expect(resolveLane("device", { ip: { device: "legacy", client: "legacy" } }, "auto")).toBe("legacy");
		// "none" resolves to legacy so the legacy gate answers with its own CapabilityError and hint.
		expect(resolveLane("device", { ip: { device: "none", client: "none" } }, "auto")).toBe("legacy");
	});

	test("legacy: the explicit override wins over official support", () => {
		expect(resolveLane("device", { ip: { device: "official", client: "official" } }, "legacy")).toBe("legacy");
	});

	test("official: only where the report says official; otherwise a CapabilityError, never a quiet fallback", () => {
		expect(resolveLane("device", { ip: { device: "official", client: "legacy" } }, "official")).toBe("official");
		for (const ip of [{ device: "legacy", client: "legacy" }, { device: "none", client: "none" }, undefined]) {
			expect(() => resolveLane("device", { ip }, "official")).toThrow(expect.objectContaining({ code: "CAPABILITY_UNAVAILABLE" }));
		}
	});
});

describe("resolveWritableLane", () => {
	test("legacy is the only lane a write can run on today: auto and legacy answer legacy, including when the report says none", () => {
		for (const device of ["legacy", "none"]) {
			expect(resolveWritableLane("device", { ip: { device, client: "legacy" } }, "auto")).toBe("legacy");
		}
		expect(resolveWritableLane("client", { ip: { device: "official", client: "official" } }, "legacy")).toBe("legacy");
	});

	test("a report that says official (a table entry without a route in this library) is a CapabilityError for auto, never a quiet legacy fallback", () => {
		const caps = { ip: { device: "official", client: "official" } };
		for (const via of ["auto", "official"]) {
			expect(() => resolveWritableLane("device", caps, via)).toThrow(
				expect.objectContaining({ code: "CAPABILITY_UNAVAILABLE", capability: "devices.ip" })
			);
			expect(() => resolveWritableLane("client", caps, via)).toThrow(expect.objectContaining({ code: "CAPABILITY_UNAVAILABLE" }));
		}
	});

	test("via: official on a report that does not say official is the same CapabilityError as resolveLane's", () => {
		expect(() => resolveWritableLane("device", { ip: { device: "legacy", client: "legacy" } }, "official")).toThrow(
			expect.objectContaining({ code: "CAPABILITY_UNAVAILABLE" })
		);
	});
});
