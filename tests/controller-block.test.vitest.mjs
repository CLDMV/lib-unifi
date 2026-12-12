/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/controller-block.test.vitest.mjs
 *	@Date: 2026-12-09T23:51:23-08:00 (1796889083)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:02:31-08:00 (1796889751)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The report's `controller` block, built from what the probe saw: surface, Network version, OS version and model, each
 * with the field it came from.
 */

import { describe, expect, test } from "vitest";
import { buildController } from "../src/lib/controller.mjs";

const CONSOLE = {
	version: "9.3.43",
	ubnt_device_type: "EXAMPLE-CONSOLE",
	udm_version: "4.1.13.0000000",
	console_display_version: "4.1.13"
};

describe("surface", () => {
	test("a UniFi OS login is decisive, and every agreeing signal is listed", () => {
		const c = buildController({
			loginType: "unifi-os",
			sysinfo: CONSOLE,
			hostKind: "udm",
			official: { applicationVersion: "9.3.43", defaultBase: true }
		});
		expect(c.surface).toBe("unifi-os");
		expect(c.surfaceFrom).toEqual(["login:unifi-os", "sysinfo:console-fields", "host:proxy-network", "official:proxy-base"]);
		expect(c.conflicts).toEqual([]);
	});

	test("a UniFi OS login with no corroboration is still unifi-os", () => {
		const c = buildController({ loginType: "unifi-os", sysinfo: { version: "9.3.43" }, hostKind: "unknown", official: null });
		expect(c.surface).toBe("unifi-os");
		expect(c.surfaceFrom).toEqual(["login:unifi-os"]);
	});

	test("a standalone login sets standalone, and missing console fields prove nothing", () => {
		const c = buildController({ loginType: "standalone", sysinfo: { version: "8.0.28" }, hostKind: "unknown", official: null });
		expect(c.surface).toBe("standalone");
		expect(c.surfaceFrom).toEqual(["login:standalone"]);
		expect(c.conflicts).toEqual([]);
	});

	test("console-only fields set unifi-os when there is no login", () => {
		const c = buildController({ loginType: null, sysinfo: { ubnt_device_type: "EXAMPLE-CONSOLE" }, hostKind: null, official: null });
		expect(c.surface).toBe("unifi-os");
		expect(c.surfaceFrom).toEqual(["sysinfo:console-fields"]);
	});

	test.each(["udm_version", "console_display_version", "ubnt_device_type"])("%s alone counts as a console-only field", (key) => {
		const c = buildController({ loginType: null, sysinfo: { [key]: "x" }, hostKind: null, official: null });
		expect(c.surface).toBe("unifi-os");
	});

	test("the proxy host answering sets unifi-os when nothing earlier did", () => {
		const c = buildController({ loginType: null, sysinfo: null, hostKind: "udm", official: null });
		expect(c.surface).toBe("unifi-os");
		expect(c.surfaceFrom).toEqual(["host:proxy-network"]);
	});

	test("a Protect-only host answer is not a Network proxy signal", () => {
		const c = buildController({ loginType: null, sysinfo: null, hostKind: "nvr", official: null });
		expect(c.surface).toBe(null);
		expect(c.surfaceFrom).toEqual([]);
	});

	test("an official-only instance on the default base is unifi-os", () => {
		const c = buildController({
			loginType: null,
			sysinfo: null,
			hostKind: null,
			official: { applicationVersion: "10.5.67", defaultBase: true }
		});
		expect(c.surface).toBe("unifi-os");
		expect(c.surfaceFrom).toEqual(["official:proxy-base"]);
	});

	test("an official-only instance on a caller-configured base gives no surface", () => {
		const c = buildController({
			loginType: null,
			sysinfo: null,
			hostKind: null,
			official: { applicationVersion: "10.5.67", defaultBase: false }
		});
		expect(c.surface).toBe(null);
		expect(c.surfaceFrom).toEqual([]);
		expect(c.network.version).toBe("10.5.67");
	});

	test("nothing seen gives an all-unknown block", () => {
		expect(buildController({ loginType: null, sysinfo: null, hostKind: null, official: null })).toEqual({
			surface: null,
			surfaceFrom: [],
			network: { version: null, from: null, raw: null },
			os: { version: null, from: null },
			model: null,
			conflicts: []
		});
	});

	test("a signal that disagrees with the login is a conflict, and the login wins", () => {
		const c = buildController({ loginType: "standalone", sysinfo: CONSOLE, hostKind: "udm", official: null });
		expect(c.surface).toBe("standalone");
		expect(c.surfaceFrom).toEqual(["login:standalone"]);
		expect(c.conflicts).toEqual([
			{
				field: "surface",
				values: [
					{ from: "login:standalone", value: "standalone" },
					{ from: "sysinfo:console-fields", value: "unifi-os" },
					{ from: "host:proxy-network", value: "unifi-os" }
				]
			}
		]);
	});
});

describe("Network version", () => {
	test("official applicationVersion wins over sysinfo, and the raw string is kept", () => {
		const c = buildController({
			loginType: "unifi-os",
			sysinfo: { version: "9.3.43" },
			hostKind: null,
			official: { applicationVersion: "9.3.43-beta.2", defaultBase: true }
		});
		expect(c.network).toEqual({ version: "9.3.43", from: "official.applicationVersion", raw: "9.3.43-beta.2" });
	});

	test("sysinfo version, then server_version", () => {
		expect(
			buildController({ loginType: null, sysinfo: { version: "8.2.93", server_version: "8.0.1" }, hostKind: null, official: null }).network
		).toEqual({
			version: "8.2.93",
			from: "sysinfo.version",
			raw: "8.2.93"
		});
		expect(buildController({ loginType: null, sysinfo: { server_version: "7.3.83" }, hostKind: null, official: null }).network).toEqual({
			version: "7.3.83",
			from: "sysinfo.server_version",
			raw: "7.3.83"
		});
	});

	test("an unreadable source is skipped, not read as zero", () => {
		const c = buildController({
			loginType: null,
			sysinfo: { version: "unknown", server_version: "7.3.83" },
			hostKind: null,
			official: { applicationVersion: null, defaultBase: true }
		});
		expect(c.network.from).toBe("sysinfo.server_version");
	});

	test("two sources that disagree keep the first and list both", () => {
		const c = buildController({
			loginType: null,
			sysinfo: { version: "9.3.43", server_version: "8.0.1" },
			hostKind: null,
			official: { applicationVersion: "10.5.67", defaultBase: true }
		});
		expect(c.network.version).toBe("10.5.67");
		expect(c.conflicts).toEqual([
			{
				field: "network.version",
				values: [
					{ from: "official.applicationVersion", value: "10.5.67" },
					{ from: "sysinfo.version", value: "9.3.43" },
					{ from: "sysinfo.server_version", value: "8.0.1" }
				]
			}
		]);
	});

	test("sources that agree after the suffix is dropped are not a conflict", () => {
		const c = buildController({
			loginType: null,
			sysinfo: { version: "9.3.43", server_version: "9.3.43-rc1" },
			hostKind: null,
			official: null
		});
		expect(c.conflicts).toEqual([]);
	});

	test("the Protect bootstrap never supplies a version, stat/sites does (#54)", () => {
		const bootstrap = buildController({
			loginType: "unifi-os",
			sysinfo: null,
			hostKind: null,
			official: null,
			bootstrap: { version: "9.9.9" }
		});
		expect(bootstrap.network.version).toBe(null);
		const c = buildController({ loginType: "unifi-os", sysinfo: null, hostKind: null, official: null, sites: { version: "9.9.9" } });
		expect(c.network).toEqual({ version: "9.9.9", from: "sites.version", raw: "9.9.9" });
	});
});

describe("OS version and model", () => {
	test("console_display_version first, then udm_version", () => {
		expect(buildController({ loginType: "unifi-os", sysinfo: CONSOLE, hostKind: null, official: null }).os).toEqual({
			version: "4.1.13",
			from: "sysinfo.console_display_version"
		});
		expect(
			buildController({ loginType: "unifi-os", sysinfo: { udm_version: "4.1.13.0000000" }, hostKind: null, official: null }).os
		).toEqual({
			version: "4.1.13.0",
			from: "sysinfo.udm_version"
		});
	});

	test("an unreadable console_display_version falls through to udm_version", () => {
		const c = buildController({
			loginType: "unifi-os",
			sysinfo: { console_display_version: "n/a", udm_version: "4.0.6" },
			hostKind: null,
			official: null
		});
		expect(c.os).toEqual({ version: "4.0.6", from: "sysinfo.udm_version" });
	});

	test("neither field gives an unknown OS version", () => {
		expect(buildController({ loginType: "standalone", sysinfo: { version: "8.0.28" }, hostKind: null, official: null }).os).toEqual({
			version: null,
			from: null
		});
	});

	test("model is ubnt_device_type, else device_type", () => {
		expect(
			buildController({
				loginType: null,
				sysinfo: { ubnt_device_type: "EXAMPLE-CONSOLE", device_type: "other" },
				hostKind: null,
				official: null
			}).model
		).toBe("EXAMPLE-CONSOLE");
		expect(buildController({ loginType: null, sysinfo: { device_type: "UCK" }, hostKind: null, official: null }).model).toBe("UCK");
		expect(buildController({ loginType: null, sysinfo: {}, hostKind: null, official: null }).model).toBe(null);
	});
});

describe("hostile input", () => {
	test("non-string and odd sysinfo values never throw", () => {
		const c = buildController({
			loginType: "unifi-os",
			sysinfo: { version: 9, server_version: {}, udm_version: [], console_display_version: null, ubnt_device_type: 5 },
			hostKind: null,
			official: null
		});
		expect(c.network.version).toBe(null);
		expect(c.os.version).toBe(null);
		expect(c.model).toBe(null);
		expect(c.surface).toBe("unifi-os");
	});

	test("an unknown login type is ignored", () => {
		expect(buildController({ loginType: "mystery", sysinfo: null, hostKind: null, official: null }).surface).toBe(null);
	});
});
