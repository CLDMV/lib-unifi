/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/probe-version-sources.test.vitest.mjs
 *	@Date: 2026-12-11T20:59:27-08:00 (1797051567)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-19T18:02:47-08:00 (1797732167)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview CLDMV/lib-unifi#54: the probe uses every Network version source before a walk treats the version as unknown. After
 * the official `/info` and sysinfo, the `stat/sites` read the probe already makes supplies a version; when none of them did, one
 * `/status` GET (the proxied form on a UniFi OS console, the root form on a standalone controller) supplies `meta.server_version` as
 * the last source. Hand-written fixtures and documentation addresses only (RFC 5737).
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { TlsPinError } from "../src/lib/errors.mjs";
import { officialRoutes, legacyRoutes, mockFetch, CONTROLLER, LEGACY_ROOT } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const BOTH = { apiKey: "doc-api-key", ...LEGACY_CREDS };

const KINDS = {
	"UniFi OS console": {
		legacy: {},
		sitesPath: `${LEGACY_ROOT}/stat/sites`,
		statusPath: "/proxy/network/status",
		surface: "unifi-os"
	},
	"standalone controller": {
		legacy: { login: "legacy", udmProbe: false },
		sitesPath: "/api/stat/sites",
		statusPath: "/status",
		surface: "standalone"
	}
};

const sitesBody = (extra = {}) => ({
	meta: { rc: "ok" },
	data: [{ _id: "5e5e5e5e5e5e5e5e5e5e5e5e", name: "default", desc: "Default", attr_hidden_id: "default", device_count: 3, ...extra }]
});
const statusBody = (version) => ({ meta: { up: true, server_version: version, uuid: "00000000-0000-4000-8000-000000000000" }, data: [] });

/**
 * The routes of one controller kind: no version in sysinfo, and the `stat/sites` and `/status` answers the case wants.
 * `sites` is a body, or null for the fixture row (no version); `status` is a body, a route override, or null for no route at all.
 */
function routesOf(kind, { sites = null, status = null, sysinfo = null } = {}) {
	const k = KINDS[kind];
	const routes = [];
	if (sites) routes.push({ path: k.sitesPath, body: sites });
	if (status) routes.push({ path: k.statusPath, ...("body" in status ? status : { body: status }) });
	return [...routes, ...legacyRoutes({ sysinfo, ...(sites ? { sites: false } : {}), ...k.legacy })];
}

async function probe(routes, credentials = LEGACY_CREDS, extra = {}) {
	const fetch = mockFetch(routes);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials, ...extra });
	const caps = await unifi.capabilities();
	return { caps, fetch, unifi };
}

const callsTo = (fetch, path) => fetch.calls.filter((call) => call.pathname === path);

describe.each(Object.keys(KINDS))("the Network version sources: %s", (kind) => {
	const k = KINDS[kind];

	test("a version only from stat/sites is read, under the sites source, with no /status request", async () => {
		const { caps, fetch, unifi } = await probe(routesOf(kind, { sites: sitesBody({ version: "10.2.5" }) }));
		expect(caps.controller.surface).toBe(k.surface);
		expect(caps.controller.network).toEqual({ version: "10.2.5", from: "sites.version", raw: "10.2.5" });
		expect(callsTo(fetch, k.sitesPath)).toHaveLength(1);
		expect(callsTo(fetch, k.statusPath)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a server_version only from stat/sites is read under its own source name", async () => {
		const { caps, fetch, unifi } = await probe(routesOf(kind, { sites: sitesBody({ server_version: "10.2.6" }) }));
		expect(caps.controller.network).toEqual({ version: "10.2.6", from: "sites.server_version", raw: "10.2.6" });
		expect(callsTo(fetch, k.statusPath)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a version only from /status is read as the last source, from exactly one GET", async () => {
		const { caps, fetch, unifi } = await probe(routesOf(kind, { status: statusBody("10.3.1") }));
		expect(caps.controller.network).toEqual({ version: "10.3.1", from: "status.server_version", raw: "10.3.1" });
		expect(callsTo(fetch, k.statusPath)).toHaveLength(1);
		expect(callsTo(fetch, k.statusPath)[0].method).toBe("GET");
		await unifi.slothlet.shutdown();
	});

	test("both missing: the version stays unknown, and a static-DNS read asks the rest collection first as before", async () => {
		const { caps, fetch, unifi } = await probe(routesOf(kind));
		expect(caps.controller.network).toEqual({ version: null, from: null, raw: null });
		expect(caps.legacyLogin).toBe(true);
		expect(callsTo(fetch, k.statusPath)).toHaveLength(1);
		if (kind === "UniFi OS console") {
			const dns = fetch.calls.filter((call) => /static-dns$/.test(call.pathname)).map((call) => call.pathname);
			expect(dns[0]).toBe(`${LEGACY_ROOT}/s/default/rest/static-dns`);
		}
		await unifi.slothlet.shutdown();
	});

	test.each([
		["refused with a 403", { status: 403, body: { meta: { rc: "error", msg: "api.err.NoPermission" } } }],
		["not found", { status: 404, body: "Not Found" }],
		["answering something that is not JSON", { body: "<html>login</html>" }],
		["answering without a server_version", { body: { meta: { up: true }, data: [] } }]
	])("/status %s leaves the version unknown and never fails the probe", async (_label, status) => {
		const { caps, fetch, unifi } = await probe(routesOf(kind, { status }));
		expect(caps.controller.network.version).toBe(null);
		expect(caps.legacyLogin).toBe(true);
		expect(caps.networks).toBe("legacy");
		expect(callsTo(fetch, k.statusPath)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("a version from sysinfo means no /status request", async () => {
		const { caps, fetch, unifi } = await probe(routesOf(kind, { sysinfo: "sysinfo-standalone", status: statusBody("10.3.1") }));
		expect(caps.controller.network.from).toBe("sysinfo.version");
		expect(callsTo(fetch, k.statusPath)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a version from the official /info means no /status request", async () => {
		const { caps, fetch, unifi } = await probe([...officialRoutes(), ...routesOf(kind, { status: statusBody("10.3.1") })], BOTH);
		expect(caps.controller.network).toEqual({ version: "10.5.67", from: "official.applicationVersion", raw: "10.5.67" });
		expect(callsTo(fetch, k.statusPath)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a version from stat/sites means no /status request even when /status would differ", async () => {
		const { caps, fetch, unifi } = await probe(routesOf(kind, { sites: sitesBody({ version: "10.2.5" }), status: statusBody("10.9.9") }));
		expect(caps.controller.network.from).toBe("sites.version");
		expect(callsTo(fetch, k.statusPath)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("no legacy session (the login refused): no /status request", async () => {
		const { caps, fetch, unifi } = await probe([...routesOf(kind, { status: statusBody("10.3.1") }).filter((r) => r.method !== "POST")]);
		expect(caps.authError).not.toBe(null);
		expect(callsTo(fetch, k.statusPath)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("the report lists a sites version that differs from the official one as a conflict, the official one still wins", async () => {
		const { caps, unifi } = await probe([...officialRoutes(), ...routesOf(kind, { sites: sitesBody({ version: "10.2.5" }) })], BOTH);
		expect(caps.controller.network).toMatchObject({ version: "10.5.67", from: "official.applicationVersion" });
		expect(caps.controller.conflicts).toContainEqual({
			field: "network.version",
			values: [
				{ from: "official.applicationVersion", value: "10.5.67" },
				{ from: "sites.version", value: "10.2.5" }
			]
		});
		await unifi.slothlet.shutdown();
	});
});

describe("a 10.x console whose version comes only from stat/sites or /status", () => {
	const staticDns = (fetch) => fetch.calls.filter((call) => /static-dns/.test(call.pathname)).map((call) => call.pathname);
	const V2 = "/proxy/network/v2/api/site/default/static-dns";

	test.each([
		["stat/sites", { sites: sitesBody({ version: "10.2.5" }) }],
		["/status", { status: statusBody("10.3.1") }]
	])("version from %s: dns.records.list asks v2 first and sends no refused request, probe included", async (_label, source) => {
		const { caps, fetch, unifi } = await probe(routesOf("UniFi OS console", source));
		expect(caps.dns).toMatchObject({ records: "legacy", family: "static-dns:v2" });
		const records = await unifi.dns.records.list();
		expect(records.length).toBeGreaterThan(0);
		const paths = staticDns(fetch);
		expect(paths.length).toBeGreaterThan(0);
		expect(paths.every((path) => path === V2)).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("control: with the version unknown, the rest collection is asked first and refused (the cost the sources remove)", async () => {
		const { fetch, unifi } = await probe(routesOf("UniFi OS console"));
		await unifi.dns.records.list();
		expect(staticDns(fetch)[0]).toBe(`${LEGACY_ROOT}/s/default/rest/static-dns`);
		await unifi.slothlet.shutdown();
	});
});

describe("the report's version and Forward Domain read the controller block", () => {
	const OS = "UniFi OS console";
	const fwd = async (opts) => {
		const { caps, unifi } = await probe(routesOf(OS, opts));
		await unifi.slothlet.shutdown();
		return caps;
	};

	test.each([
		["/status", "10.3.1", "legacy", { status: statusBody("10.3.1") }],
		["/status", "8.2.1", "none", { status: statusBody("8.2.1") }],
		["stat/sites", "10.1.0", "legacy", { sites: sitesBody({ version: "10.1.0" }) }],
		["stat/sites", "8.2.1", "none", { sites: sitesBody({ version: "8.2.1" }) }]
	])("a version only from %s (%s): version and dns.forward (%s) follow it", async (_source, version, forward, opts) => {
		const caps = await fwd(opts);
		expect(caps.controller.network.version).toBe(version);
		expect(caps.version).toBe(version);
		expect(caps.dns).toMatchObject({ records: "legacy", forward });
	});

	test("a v-prefixed /status version the block reads enables Forward Domain, and the report keeps what was read", async () => {
		const caps = await fwd({ status: statusBody("v10.3.1") });
		expect(caps.controller.network).toMatchObject({ version: "10.3.1", from: "status.server_version" });
		expect(caps.version).toBe("v10.3.1");
		expect(caps.dns.forward).toBe("legacy");
	});

	test("a sysinfo version that is not readable does not hide a readable /status version from Forward Domain", async () => {
		const sysinfo = { path: `${LEGACY_ROOT}/s/default/stat/sysinfo`, body: { meta: { rc: "ok" }, data: [{ version: "n/a" }] } };
		const { caps, unifi } = await probe([sysinfo, ...routesOf(OS, { status: statusBody("10.3.1") })]);
		await unifi.slothlet.shutdown();
		expect(caps.controller.network).toMatchObject({ version: "10.3.1", from: "status.server_version" });
		expect(caps.dns.forward).toBe("legacy");
	});

	test("an unreadable /status version stays unknown in the report, as without /status", async () => {
		const caps = await fwd({ status: statusBody("n/a") });
		expect(caps.controller.network.version).toBe(null);
		expect(caps.version).toBe(null);
		expect(caps.dns.forward).toBe("none");
	});

	test("a Protect bootstrap version never supplies the Network version or Forward Domain when /status is refused", async () => {
		const bootstrap = {
			path: "/proxy/protect/api/bootstrap",
			body: { meta: { rc: "ok" }, data: [], nvr: { version: "9.5.1", name: "nvr" } }
		};
		const { caps, unifi } = await probe([bootstrap, ...routesOf(OS, { status: { status: 403, body: {} } })]);
		await unifi.slothlet.shutdown();
		expect(caps.controller.network).toEqual({ version: null, from: null, raw: null });
		expect(caps.dns.records).toBe("legacy");
		expect(caps.dns.forward).toBe("none");
	});

	test("official /info at 10.x with the policies read refused and no sysinfo version: Forward Domain is legacy, with no /status request", async () => {
		const { caps, fetch, unifi } = await probe(
			[...officialRoutes({ policies: false }), ...routesOf(OS, { status: statusBody("10.3.1") })],
			BOTH
		);
		await unifi.slothlet.shutdown();
		expect(caps.controller.network).toMatchObject({ version: "10.5.67", from: "official.applicationVersion" });
		expect(caps.dns).toMatchObject({ records: "legacy", forward: "legacy" });
		expect(callsTo(fetch, "/proxy/network/status")).toHaveLength(0);
	});

	test("a Protect bootstrap version beside a readable /status version: the Network version is the /status one", async () => {
		const bootstrap = {
			path: "/proxy/protect/api/bootstrap",
			body: { meta: { rc: "ok" }, data: [], nvr: { version: "5.1.2", name: "nvr" } }
		};
		const { caps, unifi } = await probe([bootstrap, ...routesOf(OS, { status: statusBody("10.3.1") })]);
		await unifi.slothlet.shutdown();
		expect(caps.controller.network).toMatchObject({ version: "10.3.1", from: "status.server_version" });
		expect(caps.dns.forward).toBe("legacy");
	});
});

describe("/status through the legacy closure: pin and shutdown", () => {
	const PATH = "/proxy/network/status";

	test("a pin mismatch at /status rejects the probe", async () => {
		const inner = mockFetch(routesOf("UniFi OS console", { status: statusBody("10.3.1") }));
		const fetch = async (url, init) => {
			if (new URL(String(url)).pathname !== PATH) return inner(url, init);
			inner.calls.push({ pathname: PATH, method: "GET" });
			throw new TypeError("fetch failed", { cause: new TlsPinError("TLS_PIN_MISMATCH", "the presented key is not pinned") });
		};
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await expect(unifi.capabilities()).rejects.toMatchObject({ code: "TLS_PIN_MISMATCH" });
		expect(callsTo(inner, PATH)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("a shutdown during /status sends nothing more", async () => {
		const inner = mockFetch(routesOf("UniFi OS console", { status: statusBody("10.3.1") }));
		const holder = {};
		const fetch = async (url, init) => {
			const response = await inner(url, init);
			if (new URL(String(url)).pathname === PATH) await holder.unifi.slothlet.shutdown();
			return response;
		};
		holder.unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await expect(holder.unifi.capabilities()).rejects.toBeDefined();
		expect(inner.calls.at(-1).pathname).toBe(PATH);
	});
});
