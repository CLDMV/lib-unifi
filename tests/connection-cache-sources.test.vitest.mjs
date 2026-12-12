/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/connection-cache-sources.test.vitest.mjs
 *	@Date: 2026-12-11T21:30:00-08:00 (1797053400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-11T21:30:00-08:00 (1797053400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview CLDMV/lib-unifi#54: the Network version sources `stat/sites` and `/status` in the `controller` block, and in the
 * connection-cache identity under their own names. A source that is newly read is not a controller change; a source read twice with
 * a different value still is.
 */

import { describe, expect, test } from "vitest";
import { buildController, versionReadings } from "../src/lib/controller.mjs";
import { adoptController, controllerIdentity, getEpoch } from "../src/lib/session.mjs";

const SYSINFO = { version: "10.2.5", server_version: "10.2.4" };

describe("buildController: the new sources", () => {
	test("sites come after the sysinfo entries, status last, each under its own name", () => {
		const c = buildController({
			loginType: "unifi-os",
			official: { applicationVersion: "10.5.67" },
			sysinfo: SYSINFO,
			sites: { version: "10.1.0", server_version: "10.0.9" },
			status: { server_version: "10.0.1" }
		});
		expect(c.network).toEqual({ version: "10.5.67", from: "official.applicationVersion", raw: "10.5.67" });
		expect(c.conflicts).toEqual([
			{
				field: "network.version",
				values: [
					{ from: "official.applicationVersion", value: "10.5.67" },
					{ from: "sysinfo.version", value: "10.2.5" },
					{ from: "sysinfo.server_version", value: "10.2.4" },
					{ from: "sites.version", value: "10.1.0" },
					{ from: "sites.server_version", value: "10.0.9" },
					{ from: "status.server_version", value: "10.0.1" }
				]
			}
		]);
	});

	test.each([
		["sites.version", { sites: { version: "10.1.0" } }, "10.1.0"],
		["sites.server_version", { sites: { server_version: "10.1.1" } }, "10.1.1"],
		["status.server_version", { status: { server_version: "10.0.1" } }, "10.0.1"]
	])("%s alone is chosen", (from, inputs, version) => {
		expect(buildController(inputs).network).toEqual({ version, from, raw: version });
	});

	test("a sysinfo version beats sites and status", () => {
		const c = buildController({ sysinfo: { version: "9.3.43" }, sites: { version: "10.1.0" }, status: { server_version: "10.0.1" } });
		expect(c.network.from).toBe("sysinfo.version");
	});

	test.each([
		["no sites row", { sites: null }],
		["a sites value that is not an object", { sites: "10.1.0" }],
		["a sites row with a non-text version", { sites: { version: 10, server_version: {} } }],
		["a sites row with an unreadable version", { sites: { version: "n/a" } }],
		["a status value that is not an object", { status: "10.0.1" }],
		["a status with no server_version", { status: {} }]
	])("%s reads as unknown, not as an error", (_label, inputs) => {
		expect(buildController(inputs).network).toEqual({ version: null, from: null, raw: null });
		expect(versionReadings(inputs)).toEqual({});
	});

	test("an array of sites rows is not read as one row", () => {
		expect(buildController({ sites: [{ version: "10.1.0" }] }).network.version).toBe(null);
	});
});

describe("the connection-cache identity", () => {
	test("versionReadings and the identity carry the new sources under their own names", () => {
		const inputs = { sysinfo: null, sites: { version: "10.1.0" }, status: { server_version: "10.0.1" } };
		expect(versionReadings(inputs)).toEqual({ "network@sites.version": "10.1.0", "network@status.server_version": "10.0.1" });
		const report = { controller: buildController(inputs) };
		expect(controllerIdentity(report, versionReadings(inputs))).toEqual({
			"network@sites.version": "10.1.0",
			"network@status.server_version": "10.0.1"
		});
	});

	test("a source newly read is not a controller change", () => {
		const before = { controller: buildController({ sysinfo: { version: "10.2.5" } }) };
		adoptController(before, versionReadings({ sysinfo: { version: "10.2.5" } }));
		const epoch = getEpoch();
		// sysinfo went quiet and the sites row now carries a version: a new key, nothing to compare it with.
		const inputs = { sysinfo: null, sites: { version: "10.9.9" } };
		expect(adoptController({ controller: buildController(inputs) }, versionReadings(inputs))).toBe(false);
		expect(getEpoch()).toBe(epoch);
		const statusOnly = { sysinfo: null, status: { server_version: "10.8.8" } };
		expect(adoptController({ controller: buildController(statusOnly) }, versionReadings(statusOnly))).toBe(false);
		expect(getEpoch()).toBe(epoch);
	});

	test("a source read again with a different value is a change, and bumps the epoch", () => {
		const first = { sysinfo: null, sites: { version: "10.9.9" } };
		adoptController({ controller: buildController(first) }, versionReadings(first));
		const epoch = getEpoch();
		const next = { sysinfo: null, sites: { version: "11.0.0" } };
		expect(adoptController({ controller: buildController(next) }, versionReadings(next))).toBe(true);
		expect(getEpoch()).toBe(epoch + 1);
		const status = { sysinfo: null, status: { server_version: "10.0.1" } };
		adoptController({ controller: buildController(status) }, versionReadings(status));
		const again = { sysinfo: null, status: { server_version: "11.0.1" } };
		expect(adoptController({ controller: buildController(again) }, versionReadings(again))).toBe(true);
	});

	test("a source that goes unreadable on a later probe is unknown, not a change", () => {
		const first = { sites: { version: "11.0.0" }, status: { server_version: "11.0.1" } };
		adoptController({ controller: buildController(first) }, versionReadings(first));
		expect(adoptController({ controller: buildController({}) }, versionReadings({}))).toBe(false);
	});
});
