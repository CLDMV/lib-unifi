/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/network-facts.test.vitest.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T19:50:56-08:00 (1797133856)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The Network drivers' facts (lib-unifi#63 step 4): what a Network version can do, asked by the probe and the lane
 * picker instead of hard-coded bounds. The pins here are today's behaviour, moved verbatim — including unifi-cli's own `parseFloat`
 * quirks, which the design keeps until `endpointVersion` goes (S4) — and the rule that the bounds live in the facts, nowhere else.
 */

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
	classifyEndpointVersion,
	FORWARD_DOMAIN_SINCE,
	hasForwardDomain,
	OFFICIAL_IP_SINCE,
	UNIFI_OS_SINCE,
	versionNumber
} from "../src/lib/drivers/network/facts.mjs";
import { OFFICIAL_IP_SINCE as OFFICIAL_IP_SINCE_FROM_IP_LANE } from "../src/lib/ip-lane.mjs";

/** Source text without its comments, as the source checks read it. */
const codeOnly = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

describe("the facts", () => {
	test("say what a Network version can do, per application, not per API", () => {
		expect(UNIFI_OS_SINCE).toBe("7.4");
		expect(FORWARD_DOMAIN_SINCE).toBe("9.0");
		expect(OFFICIAL_IP_SINCE).toEqual({ device: null, client: null });
		expect(Object.isFrozen(OFFICIAL_IP_SINCE)).toBe(true);
	});
});

describe("hasForwardDomain", () => {
	test("is the 9.0 fact, whatever the API", () => {
		expect(hasForwardDomain("9")).toBe(true);
		expect(hasForwardDomain("9.0.180")).toBe(true);
		expect(hasForwardDomain("10.0.1")).toBe(true);
	});

	test("refuses a version that cannot carry it, and an unreadable one", () => {
		expect(hasForwardDomain("8.10.1")).toBe(false);
		expect(hasForwardDomain("7.4.187")).toBe(false);
		expect(hasForwardDomain(null)).toBe(false);
		expect(hasForwardDomain("")).toBe(false);
		expect(hasForwardDomain("not a version")).toBe(false);
	});
});

describe("classifyEndpointVersion", () => {
	test("is unifi-cli's rule: 7.4 and later run UniFi OS", () => {
		expect(classifyEndpointVersion("7.4")).toBe("unifi_os_v2");
		expect(classifyEndpointVersion("7.4.187")).toBe("unifi_os_v2");
		expect(classifyEndpointVersion("7.3.55")).toBe("unifi_os_v1");
		expect(classifyEndpointVersion(null)).toBe("unifi_os_v1");
	});

	test("keeps unifi-cli's parseFloat reading (S4): 7.10.x reads as 7.1, below the floor", () => {
		expect(versionNumber("7.10.1")).toBe(7.1);
		expect(versionNumber("7.4.187")).toBe(7.4);
		expect(versionNumber("9.0.180")).toBe(9);
		expect(versionNumber(null)).toBeNaN();
		expect(classifyEndpointVersion("7.10.1")).toBe("unifi_os_v1");
	});
});

describe("the wiring", () => {
	test("ip-lane re-exports the same fact object", () => {
		expect(OFFICIAL_IP_SINCE_FROM_IP_LANE).toBe(OFFICIAL_IP_SINCE);
	});

	test("the probe and the lane picker ask the facts; the bounds are hard-coded nowhere else", () => {
		expect(read("src/lib/probe.mjs")).toContain('from "./drivers/network/facts.mjs"');
		expect(read("src/lib/ip-lane.mjs")).toContain('from "./drivers/network/facts.mjs"');
		const probe = codeOnly(read("src/lib/probe.mjs"));
		const lane = codeOnly(read("src/lib/ip-lane.mjs"));
		expect(probe, "the Forward Domain bound").not.toMatch(/>=\s*9\b/);
		expect(probe, "the UniFi OS bound").not.toMatch(/\b7\.4\b/);
		expect(lane, "the UniFi OS bound").not.toMatch(/\b7\.4\b/);
	});
});
