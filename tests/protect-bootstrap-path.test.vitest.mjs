/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/protect-bootstrap-path.test.vitest.mjs
 *	@Date: 2026-12-12T11:00:00-08:00 (1797102000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-12T11:00:00-08:00 (1797102000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The probe's Protect bootstrap check asks the Protect application, not the Network one (lib-unifi#57): `/proxy/protect/api/bootstrap`
 * on a UniFi OS console, `/api/bootstrap` on a standalone controller, a path fixed in the code. A 401 or 403 from Protect is one more refused detection
 * read: the Network session stays, nothing logs in again, and the rest of the probe reads what it read without it. A Protect version is never the
 * Network version. Hand-written fixtures, documentation values only.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { ROWS_BY_ID } from "../src/lib/rows/table.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const PROTECT = "/proxy/protect/api/bootstrap";
const NETWORK_BOOTSTRAP = "/proxy/network/api/bootstrap";
const nvr = (version) => ({ meta: { rc: "ok" }, data: [], nvr: { version, name: "nvr" } });
const callsTo = (fetch, path) => fetch.calls.filter((call) => call.pathname === path);
const logins = (fetch) => fetch.calls.filter((call) => call.method === "POST" && /\/(auth\/login|login)$/.test(call.pathname));

/** The part of the report the bootstrap check could change, or that must not change when it is refused. */
const verdicts = (caps) => ({
	endpointVersion: caps.endpointVersion,
	version: caps.version,
	controller: caps.controller,
	legacyLogin: caps.legacyLogin,
	networks: caps.networks,
	clients: caps.clients,
	devices: caps.devices,
	fixedIp: caps.fixedIp,
	dns: caps.dns
});

async function probe(protect, { login = "unifi_os", extra = [] } = {}) {
	const fetch = mockFetch([...(protect ? [protect] : []), ...extra, ...legacyRoutes({ sysinfo: null, sites: false, login })]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	const caps = await unifi.capabilities();
	return { unifi, fetch, caps };
}

describe("the path", () => {
	test("on a UniFi OS console the check asks the Protect application, never the Network one", async () => {
		const { unifi, fetch, caps } = await probe({ path: PROTECT, body: fixture("legacy/bootstrap") });
		expect(callsTo(fetch, PROTECT)).toHaveLength(1);
		expect(callsTo(fetch, PROTECT)[0].method).toBe("GET");
		expect(callsTo(fetch, NETWORK_BOOTSTRAP)).toHaveLength(0);
		// the answer is still read as a Protect NVR
		expect(caps.endpointVersion).toBe("unifi_os_v2");
		await unifi.slothlet.shutdown();
	});

	test("the request carries the session of the console it was configured for, and nothing else", async () => {
		const { unifi, fetch } = await probe({ path: PROTECT, body: fixture("legacy/bootstrap") });
		const [call] = callsTo(fetch, PROTECT);
		expect(new URL(call.url).origin).toBe(new URL(CONTROLLER).origin);
		expect(call.headers.Cookie).toBeTruthy();
		expect(Object.keys(call.headers).some((name) => /api-key/i.test(name))).toBe(false);
		await unifi.slothlet.shutdown();
	});

	test("on a standalone controller the path stays /api/bootstrap", async () => {
		const { unifi, fetch, caps } = await probe({ path: "/api/bootstrap", body: fixture("legacy/bootstrap") }, { login: "legacy" });
		expect(callsTo(fetch, "/api/bootstrap")).toHaveLength(1);
		expect(fetch.calls.some((call) => /\/proxy\//.test(call.pathname) && /bootstrap/.test(call.pathname))).toBe(false);
		expect(caps.endpointVersion).toBe("unifi_os_v2");
		await unifi.slothlet.shutdown();
	});

	test("the table row says the same: the Protect path on UniFi OS, the plain one on a standalone controller", () => {
		const rows = Object.values(ROWS_BY_ID).filter((row) => row.op === "detect.bootstrap");
		const paths = rows.map((row) => [row.surface, row.prefix, row.path]);
		expect(paths).toContainEqual(["unifi-os", "origin-root", "/proxy/protect/api/bootstrap"]);
		expect(rows.some((row) => row.surface === "standalone" && /(^|\/)api\/bootstrap$/.test(row.path))).toBe(true);
		for (const row of rows) expect(row.verified).toBe(false);
	});
});

describe("a Protect refusal", () => {
	test.each([401, 403])("a %i from Protect leaves the Network session and the rest of the probe as they were", async (status) => {
		const refused = await probe({ path: PROTECT, status, body: { code: "UNAUTHORIZED", message: "refused" } });
		const missing = await probe({ path: PROTECT, status: 404, body: "Cannot GET /api/bootstrap" });
		// Protect was asked, and answered the refusal
		expect(callsTo(refused.fetch, PROTECT)).toHaveLength(1);
		// no second login, no logout, no retry of the refused read
		expect(logins(refused.fetch)).toHaveLength(1);
		expect(refused.fetch.calls.some((call) => /logout/.test(call.pathname))).toBe(false);
		// the probe read exactly what it reads when Protect is absent
		expect(verdicts(refused.caps)).toEqual(verdicts(missing.caps));
		expect(refused.caps.legacyLogin).toBe(true);
		// and the Network session still works afterwards, with its own cookie
		const mark = refused.fetch.calls.length;
		await refused.unifi.networks.list();
		const after = refused.fetch.calls.slice(mark);
		expect(after.length).toBeGreaterThan(0);
		expect(after.every((call) => call.headers.Cookie || call.headers.cookie)).toBe(true);
		expect(logins(refused.fetch)).toHaveLength(1);
		await refused.unifi.slothlet.shutdown();
		await missing.unifi.slothlet.shutdown();
	});

	test.each([401, 403])("a %i from Protect does not make later calls log in again", async (status) => {
		const { unifi, fetch } = await probe({ path: PROTECT, status, body: {} });
		await unifi.networks.list();
		await unifi.clients.list();
		expect(logins(fetch)).toHaveLength(1);
		expect(callsTo(fetch, PROTECT)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});
});

describe("the Protect version", () => {
	test("never supplies the Network version, on the new path as before", async () => {
		const { unifi, caps } = await probe({ path: PROTECT, body: nvr("9.9.9") });
		expect(caps.controller.network).toEqual({ version: null, from: null, raw: null });
		expect(caps.dns.forward).toBe("none");
		await unifi.slothlet.shutdown();
	});

	test("a readable /status version is the report's version beside a Protect one, as the block's", async () => {
		const status = { path: "/proxy/network/status", body: { meta: { rc: "ok", up: true, server_version: "10.3.1" } } };
		const { unifi, caps } = await probe({ path: PROTECT, body: nvr("5.1.2") }, { extra: [status] });
		expect(caps.version).toBe("10.3.1");
		expect(caps.controller.network).toMatchObject({ version: "10.3.1", from: "status.server_version" });
		await unifi.slothlet.shutdown();
	});

	test("with no Network version at all the Protect version stays the report's version", async () => {
		const { unifi, caps } = await probe({ path: PROTECT, body: nvr("5.1.2") });
		expect(caps.version).toBe("5.1.2");
		expect(caps.controller.network.version).toBe(null);
		await unifi.slothlet.shutdown();
	});

	test("a Network version read from /status stays the Network version beside a Protect one", async () => {
		const status = { path: "/proxy/network/status", body: { meta: { rc: "ok", up: true, server_version: "10.3.1" } } };
		const { unifi, caps } = await probe({ path: PROTECT, body: nvr("5.1.2") }, { extra: [status] });
		expect(caps.controller.network).toMatchObject({ version: "10.3.1", from: "status.server_version" });
		await unifi.slothlet.shutdown();
	});
});
