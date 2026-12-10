/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/probe-controller.test.vitest.mjs
 *	@Date: 2026-12-09T23:51:26-08:00 (1796889086)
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
 * @fileoverview The capability probe's `controller` block on a composed instance, against hand-written documentation fixtures.
 * `endpointVersion` is untouched (deprecated); selection reads only the block.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { officialRoutes, legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const BOTH = { apiKey: "doc-api-key", ...LEGACY_CREDS };

async function probe(routes, credentials, extra = {}) {
	const fetch = mockFetch(routes);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials, ...extra });
	try {
		return await unifi.capabilities();
	} finally {
		await unifi.slothlet.shutdown();
	}
}

describe("probe controller block: legacy", () => {
	test("a UniFi OS login with a console sysinfo reports every signal and both versions", async () => {
		const caps = await probe(legacyRoutes({ sysinfo: "sysinfo-console" }), LEGACY_CREDS);
		expect(caps.controller).toEqual({
			surface: "unifi-os",
			surfaceFrom: ["login:unifi-os", "sysinfo:console-fields", "host:proxy-network"],
			network: { version: "9.3.43", from: "sysinfo.version", raw: "9.3.43" },
			os: { version: "4.1.13", from: "sysinfo.console_display_version" },
			model: "EXAMPLE-CONSOLE",
			conflicts: []
		});
	});

	test("a UniFi OS login with no console fields and no proxy host is still unifi-os from the login", async () => {
		const caps = await probe(legacyRoutes({ sysinfo: "sysinfo-standalone", udmProbe: false }), LEGACY_CREDS);
		expect(caps.controller.surface).toBe("unifi-os");
		expect(caps.controller.surfaceFrom).toEqual(["login:unifi-os"]);
		expect(caps.controller.network).toEqual({ version: "8.0.28", from: "sysinfo.version", raw: "8.0.28" });
		expect(caps.controller.model).toBe(null);
	});

	test("a standalone :8443 login reports standalone", async () => {
		const caps = await probe(legacyRoutes({ login: "legacy", sysinfo: "sysinfo-standalone", udmProbe: false }), LEGACY_CREDS);
		expect(caps.controller.surface).toBe("standalone");
		expect(caps.controller.surfaceFrom).toEqual(["login:standalone"]);
	});

	test("a standalone login that serves console fields is a surface conflict, and the login wins", async () => {
		const caps = await probe(legacyRoutes({ login: "legacy", sysinfo: "sysinfo-console", udmProbe: false }), LEGACY_CREDS);
		expect(caps.controller.surface).toBe("standalone");
		expect(caps.controller.conflicts).toEqual([
			{
				field: "surface",
				values: [
					{ from: "login:standalone", value: "standalone" },
					{ from: "sysinfo:console-fields", value: "unifi-os" }
				]
			}
		]);
	});

	test("an unreadable sysinfo leaves the versions unknown; the surface still comes from the login", async () => {
		const caps = await probe(legacyRoutes({ sysinfo: null, udmProbe: false }), LEGACY_CREDS);
		expect(caps.controller.network).toEqual({ version: null, from: null, raw: null });
		expect(caps.controller.os).toEqual({ version: null, from: null });
		expect(caps.controller.surface).toBe("unifi-os");
	});

	test("the sites fallback supplies a legacy version in the report but never to the controller block", async () => {
		const caps = await probe(legacyRoutes({ sysinfo: null, udmProbe: false }), LEGACY_CREDS);
		expect(caps.endpointVersion).toBe("unifi_os_v2");
		expect(caps.controller.network.version).toBe(null);
	});

	test("a refused login leaves the block all-unknown", async () => {
		const caps = await probe(legacyRoutes({ login: "none" }), LEGACY_CREDS);
		expect(caps.authError).not.toBe(null);
		expect(caps.controller).toMatchObject({
			surface: null,
			surfaceFrom: [],
			network: { version: null },
			os: { version: null },
			model: null
		});
	});

	test("endpointVersion is computed exactly as before", async () => {
		const caps = await probe(legacyRoutes({ sysinfo: "sysinfo-console" }), LEGACY_CREDS);
		expect(caps.endpointVersion).toBe("unifi_os_v2");
		const old = await probe(legacyRoutes({ sysinfo: "sysinfo-7.3" }), LEGACY_CREDS);
		expect(old.endpointVersion).toBe("unifi_os_v1");
	});
});

describe("probe controller block: official", () => {
	test("an official-only instance on the default base is unifi-os with the application version", async () => {
		const caps = await probe(officialRoutes(), { apiKey: "doc-api-key" });
		expect(caps.controller).toMatchObject({
			surface: "unifi-os",
			surfaceFrom: ["official:proxy-base"],
			network: { version: "10.5.67", from: "official.applicationVersion", raw: "10.5.67" },
			model: null
		});
	});

	test("an official-only instance on a caller-configured base reports no surface", async () => {
		const prefix = "/custom/integration";
		const routes = officialRoutes().map((r) => ({
			...r,
			path: typeof r.path === "string" ? r.path.replace("/proxy/network/integration/v1", prefix) : r.path
		}));
		const caps = await probe(routes, { apiKey: "doc-api-key" }, { officialBase: prefix });
		expect(caps.official).toBe(true);
		expect(caps.controller.surface).toBe(null);
		expect(caps.controller.network.version).toBe("10.5.67");
	});

	test("both credentials: the login decides, the official default base agrees, a newer official version wins and is a conflict", async () => {
		const caps = await probe([...officialRoutes(), ...legacyRoutes({ sysinfo: "sysinfo-console" })], BOTH);
		expect(caps.controller.surface).toBe("unifi-os");
		expect(caps.controller.surfaceFrom).toEqual(["login:unifi-os", "sysinfo:console-fields", "host:proxy-network", "official:proxy-base"]);
		expect(caps.controller.network).toEqual({ version: "10.5.67", from: "official.applicationVersion", raw: "10.5.67" });
		expect(caps.controller.conflicts).toEqual([
			{
				field: "network.version",
				values: [
					{ from: "official.applicationVersion", value: "10.5.67" },
					{ from: "sysinfo.version", value: "9.3.43" }
				]
			}
		]);
	});

	test("no credentials at all: the block is present and unknown", async () => {
		const caps = await probe([], {});
		expect(caps.controller).toMatchObject({ surface: null, surfaceFrom: [], network: { version: null } });
	});
});
