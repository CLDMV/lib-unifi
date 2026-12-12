/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/legacy-login-selection.test.vitest.mjs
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

/**
 * @fileoverview The lane and route selection that still read the deprecated `endpointVersion` now read `legacyLogin` (lib-unifi#51). Every
 * answer is the one the library always gave: a report carrying `legacyLogin` is answered from it alone (its `endpointVersion` is missing,
 * as after a future major), and a hand-built or older report without `legacyLogin` still falls back to `endpointVersion`. Hand-written
 * values only; documentation values only.
 */

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { lanesForOp } from "../src/lib/lanes.mjs";
import { ipCapabilities } from "../src/lib/ip-lane.mjs";
import { hasLegacySession } from "../src/lib/legacy-session.mjs";

const VERDICTS = { networks: "official", clients: "official", devices: "none" };

describe("hasLegacySession", () => {
	test("legacyLogin answers on its own, whatever endpointVersion says or lacks", () => {
		expect(hasLegacySession({ legacyLogin: true })).toBe(true);
		expect(hasLegacySession({ legacyLogin: false })).toBe(false);
		expect(hasLegacySession({ legacyLogin: true, endpointVersion: null })).toBe(true);
		expect(hasLegacySession({ legacyLogin: false, endpointVersion: "unifi_os_v2" })).toBe(false);
	});

	test("a report without legacyLogin falls back to endpointVersion, as before", () => {
		expect(hasLegacySession({ endpointVersion: "legacy" })).toBe(true);
		expect(hasLegacySession({ endpointVersion: "unifi_os_v1" })).toBe(true);
		expect(hasLegacySession({ endpointVersion: null })).toBe(false);
	});

	test("a report with neither field answers the caller's default (what each site always did)", () => {
		expect(hasLegacySession({})).toBe(false);
		expect(hasLegacySession({}, true)).toBe(true);
		expect(hasLegacySession(undefined)).toBe(false);
		expect(hasLegacySession(null, true)).toBe(true);
	});
});

describe("lanesForOp reads legacyLogin", () => {
	const report = (over) => ({ official: true, ...VERDICTS, ...over });

	test("a legacy login with no endpointVersion opens the legacy lane", () => {
		expect(lanesForOp(report({ legacyLogin: true }), "networks.list")).toEqual({ official: true, legacy: true });
		expect(lanesForOp(report({ legacyLogin: true }), "devices.get")).toEqual({ official: false, legacy: true });
		expect(lanesForOp(report({ legacyLogin: true }), "sites.list")).toEqual({ official: true, legacy: true });
	});

	test("no legacy login closes it, endpointVersion or not", () => {
		expect(lanesForOp(report({ legacyLogin: false }), "networks.list")).toEqual({ official: true, legacy: false });
		expect(lanesForOp(report({ legacyLogin: false }), "devices.get")).toEqual({ official: false, legacy: false });
		expect(lanesForOp(report({ legacyLogin: false, endpointVersion: "unifi_os_v2" }), "devices.get")).toEqual({
			official: false,
			legacy: false
		});
	});

	test("a report without legacyLogin keeps answering from endpointVersion", () => {
		expect(lanesForOp(report({ endpointVersion: "unifi_os_v2" }), "devices.get")).toEqual({ official: false, legacy: true });
		expect(lanesForOp(report({ endpointVersion: null }), "devices.get")).toEqual({ official: false, legacy: false });
		expect(lanesForOp(report({}), "devices.get")).toEqual({ official: false, legacy: false });
	});
});

describe("ipCapabilities reads legacyLogin", () => {
	const base = { official: false, applicationVersion: null, fixedIp: "none" };

	test("a legacy login with no endpointVersion reports the device write on the legacy lane", () => {
		expect(ipCapabilities({ ...base, legacyLogin: true }).device).toBe("legacy");
	});

	test("no legacy login reports none", () => {
		expect(ipCapabilities({ ...base, legacyLogin: false }).device).toBe("none");
		expect(ipCapabilities({ ...base, legacyLogin: false, endpointVersion: "unifi_os_v2" }).device).toBe("none");
	});

	test("a report without legacyLogin keeps answering from endpointVersion (a missing one counts as set, as before)", () => {
		expect(ipCapabilities({ ...base, endpointVersion: "unifi_os_v2" }).device).toBe("legacy");
		expect(ipCapabilities({ ...base, endpointVersion: null }).device).toBe("none");
		expect(ipCapabilities({ ...base }).device).toBe("legacy");
	});
});

describe("the moved sites no longer read endpointVersion", () => {
	const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
	const codeOnly = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

	test.each([
		"src/lib/lanes.mjs",
		"src/api/capabilities.mjs",
		"src/api/clients/get.mjs",
		"src/api/devices/get.mjs",
		"src/lib/ip-lane.mjs",
		"src/api/devices/ip/apply.mjs"
	])("%s", (rel) => {
		const code = codeOnly(read(rel));
		expect(code).not.toContain("endpointVersion");
		expect(code).toContain("hasLegacySession");
	});

	test("the RADIUS sync apply still compares the plan's lane (it names more than a login)", () => {
		expect(codeOnly(read("src/api/radius/users/sync/apply.mjs"))).toContain("endpointVersion");
	});
});
