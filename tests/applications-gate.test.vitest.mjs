/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/applications-gate.test.vitest.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T18:52:19-08:00 (1797130339)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The gate a Protect-only device's report puts in front of the Network calls (lib-unifi#58): with `applications.network` at
 * `not-found`, one check before any lane is chosen fails every Network call with `CAPABILITY_UNAVAILABLE` and a message naming the reason —
 * never "not installed" — and sends nothing. It covers the calls that would slip past today: dns.forward.list (which would return an empty
 * list), the device address calls and topology.build. A call outside the Network surface is untouched, `legacyLogin` stays true and the
 * report's version stays the Protect one. The verdict is not kept for good: the first Network call more than a minute later probes again,
 * each repeat with the same result doubles the wait up to an hour, and the new report replaces the old one whole. Hand-written fixtures,
 * documentation values only.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { mockFetch, uniFiOsLoginResponse, CONTROLLER } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const BOOTSTRAP = "/proxy/protect/api/bootstrap";
const START_PAGE_BODY = "<!DOCTYPE html><html><head><title>UniFi OS</title></head><body>UNIFI_OS_MANIFEST</body></html>";
const startPage = { status: 200, headers: { "Content-Type": "text/html" }, body: START_PAGE_BODY };
const authWall = {
	status: 401,
	headers: { "Content-Type": "application/json" },
	body: { error: { code: "unauthorized", message: "login required" } }
};
const REFUSAL = {
	code: "CAPABILITY_UNAVAILABLE",
	message: "Protect was found on this device, but no Network application was found"
};

const adminRoutes = [
	{ path: "/proxy/network/v2/api/site/default/user", body: fixture("legacy/admins") },
	{ path: "/proxy/network/api/s/default/rest/admin", body: fixture("legacy/admins") }
];

/**
 * The same console, with every answer readable at request time: `state.up` says whether the Network application is running. When it is,
 * the Network application answers 401 with a JSON error and the credentialed reads answer their fixtures; when it is not, everything
 * answers the start page.
 */
function openFlipping() {
	const state = { up: false };
	// A route whose answer is read at each request, so a test can flip `state.up` after a probe (the getters must survive: a
	// spread would freeze the first answer into the route).
	const flip = (path, down, up) => ({
		path,
		get status() {
			return state.up ? (up?.status ?? 200) : (down.status ?? 200);
		},
		get headers() {
			return state.up ? up?.headers : down.headers;
		},
		get body() {
			return state.up ? up?.body : down.body;
		}
	});
	const routes = [
		{ method: "POST", path: "/api/auth/login", ...uniFiOsLoginResponse() },
		{ path: "/proxy/no-such-app/api", ...startPage },
		{ path: "/proxy/protect/api", ...authWall },
		{ path: "/proxy/access/api", ...startPage },
		{ path: BOOTSTRAP, body: fixture("legacy/bootstrap") },
		...adminRoutes,
		flip("/proxy/network/api", startPage, authWall),
		flip("/proxy/network/api/s/default/stat/sysinfo", startPage, { body: fixture("legacy/sysinfo") }),
		flip("/proxy/network/api/stat/sites", startPage, { body: fixture("legacy/sites") }),
		flip("/proxy/network/status", startPage, startPage),
		flip("/proxy/network/api/s/default/rest/networkconf", startPage, { body: fixture("legacy/networkconf") }),
		flip("/proxy/network/api/s/default/stat/sta", startPage, { body: fixture("legacy/sta") }),
		flip("/proxy/network/v2/api/site/default/clients/active", startPage, { body: fixture("legacy/v2-clients-active") }),
		flip("/proxy/network/v2/api/site/default/static-dns", startPage, { body: fixture("legacy/static-dns") }),
		flip("/proxy/network/api/s/default/rest/static-dns", startPage, { body: fixture("legacy/static-dns") })
	];
	const fetch = mockFetch(routes);
	return { state, fetch };
}

async function open() {
	const { state, fetch } = openFlipping();
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	return { unifi, fetch, state };
}

afterEach(() => {
	vi.useRealTimers();
});

describe("the gate on a Protect-only device", () => {
	test("every Network call fails before any lane is chosen, and sends nothing", async () => {
		const { unifi, fetch } = await open();
		try {
			await unifi.capabilities();
			const mark = fetch.calls.length;
			await expect(unifi.networks.list()).rejects.toMatchObject(REFUSAL);
			await expect(unifi.clients.list()).rejects.toMatchObject(REFUSAL);
			await expect(unifi.devices.list()).rejects.toMatchObject(REFUSAL);
			await expect(unifi.dns.records.list()).rejects.toMatchObject(REFUSAL);
			await expect(unifi.dns.forward.list()).rejects.toMatchObject(REFUSAL);
			await expect(unifi.topology.build()).rejects.toMatchObject(REFUSAL);
			await expect(unifi.networks.update("net-id", { dns: ["192.0.2.53"] }, { dryRun: true })).rejects.toMatchObject(REFUSAL);
			expect(fetch.calls.length).toBe(mark);
		} finally {
			await unifi.slothlet.shutdown();
		}
	});

	test("the refusal names the collection and the operation", async () => {
		const { unifi } = await open();
		try {
			await unifi.capabilities();
			await expect(unifi.networks.list()).rejects.toMatchObject({ capability: "networks", operation: "networks.list" });
			await expect(unifi.dns.forward.list()).rejects.toMatchObject({ capability: "dns.forward", operation: "dns.forward.list" });
			// topology.build fails through the gate on its first Network read (the devices list): the refusal names that read
			await expect(unifi.topology.build()).rejects.toMatchObject({ capability: "devices", operation: "devices.list" });
		} finally {
			await unifi.slothlet.shutdown();
		}
	});

	test("the device address calls refuse through the same gate", async () => {
		const { unifi, fetch } = await open();
		try {
			await unifi.capabilities();
			const mark = fetch.calls.length;
			await expect(unifi.clients.fixed.ip.set("00:00:5e:00:53:01", "192.0.2.10")).rejects.toMatchObject(REFUSAL);
			await expect(unifi.devices.ip.set("00:00:5e:00:53:31", "192.0.2.50")).rejects.toMatchObject(REFUSAL);
			expect(fetch.calls.length).toBe(mark);
		} finally {
			await unifi.slothlet.shutdown();
		}
	});

	test("a call outside the Network surface still works, and legacyLogin stays true", async () => {
		const { unifi } = await open();
		try {
			const report = await unifi.capabilities();
			expect(report.legacyLogin).toBe(true);
			expect(report.version).toBe("4.1.22");
			const admins = await unifi.admins.list();
			expect(Array.isArray(admins)).toBe(true);
		} finally {
			await unifi.slothlet.shutdown();
		}
	});

	test("the first Network call within the minute probes nothing, one after it probes once, and a repeat doubles the wait", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const { unifi, fetch } = await open();
		try {
			await unifi.capabilities();
			const mark = fetch.calls.length;
			await expect(unifi.networks.list()).rejects.toMatchObject(REFUSAL);
			expect(fetch.calls.length).toBe(mark);
			vi.setSystemTime(Date.now() + 61_000);
			await expect(unifi.networks.list()).rejects.toMatchObject(REFUSAL);
			const afterFirstReprobe = fetch.calls.length;
			expect(afterFirstReprobe).toBeGreaterThan(mark);
			// the wait doubled to two minutes: a call 61 seconds into it probes nothing
			vi.setSystemTime(Date.now() + 61_000);
			await expect(unifi.networks.list()).rejects.toMatchObject(REFUSAL);
			expect(fetch.calls.length).toBe(afterFirstReprobe);
		} finally {
			await unifi.slothlet.shutdown();
		}
	});

	test("the new report replaces the old one whole when the Network application comes back", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const { unifi, fetch, state } = await open();
		try {
			await unifi.capabilities();
			const mark = fetch.calls.length;
			vi.setSystemTime(Date.now() + 61_000);
			await expect(unifi.networks.list()).rejects.toMatchObject(REFUSAL);
			state.up = true;
			vi.setSystemTime(Date.now() + 121_000);
			const networks = await unifi.networks.list();
			expect(Array.isArray(networks)).toBe(true);
			expect(fetch.calls.length).toBeGreaterThan(mark);
			// the report the gate probed is the cached one, whole: found applications, legacy lanes, the Network version
			const caps = await unifi.capabilities();
			expect(caps.applications.network).toEqual({ state: "found", reason: null, from: "sysinfo" });
			expect(caps.applications.protect).toEqual({ state: "found", reason: null, from: null });
			expect(caps.networks).toBe("legacy");
			expect(caps.controller.network.version).toBe("9.3.43");
			expect(caps.ip).toEqual({ device: "legacy", client: "legacy" });
		} finally {
			await unifi.slothlet.shutdown();
		}
	});
});
