/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/applications.test.vitest.mjs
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
 * @fileoverview The capability report's `applications` block (lib-unifi#58): what the probe found running on the console at baseUrl, per
 * application, from the shared UniFi OS rules (#59) applied to one uncredentialed round — the control, Network, Protect and Access, never
 * Talk and Connect — and to what the login read. A Network version beats the comparison; when the comparison leaves Protect unknown the
 * existing Protect bootstrap read is sent once. `network` is `not-found` only when Protect is found, the comparison says `not-found`, at
 * least two Network reads were sent with the login or the API key and every one got the start page, a 404 or a 405, and no Network version
 * has been read on this connection. Hand-written fixtures, documentation values only.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { classifyReadError, isNetworkAbsent, protectFromBootstrap, roundVerdicts } from "../src/lib/applications.mjs";
import { legacyRoutes, officialRoutes, mockFetch, uniFiOsLoginResponse, CONTROLLER } from "./helpers/routes.mjs";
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
const callsTo = (fetch, path) => fetch.calls.filter((call) => call.pathname === path);

/**
 * A UniFi OS recorder with only Protect: the control, the Network application and Access answer the start page (an application the console
 * answers not-found), Protect answers 401, and every credentialed Network read answers the start page too — the form of refusal a
 * logged-in read gets on a recorder has not been measured, so this fixture reads the unmeasured case as the same start page.
 * @param {{ protect?: object, sysinfo?: object }} [options]
 */
function recorderRoutes({ protect = authWall, sysinfo = startPage } = {}) {
	return [
		{ method: "POST", path: "/api/auth/login", ...uniFiOsLoginResponse() },
		{ path: "/proxy/no-such-app/api", ...startPage },
		{ path: "/proxy/network/api", ...startPage },
		{ path: "/proxy/protect/api", ...protect },
		{ path: "/proxy/access/api", ...startPage },
		{ path: "/proxy/network/api/s/default/stat/sysinfo", ...sysinfo },
		{ path: "/proxy/network/api/stat/sites", ...startPage },
		{ path: "/proxy/network/status", ...startPage },
		{ path: "/proxy/network/api/s/default/rest/networkconf", ...startPage },
		{ path: "/proxy/network/api/s/default/stat/sta", ...startPage },
		{ path: "/proxy/network/v2/api/site/default/clients/active", ...startPage },
		{ path: "/proxy/network/v2/api/site/default/static-dns", ...startPage },
		{ path: "/proxy/network/api/s/default/rest/static-dns", ...startPage },
		{ path: BOOTSTRAP, body: fixture("legacy/bootstrap") }
	];
}

async function open(routes, credentials = LEGACY_CREDS) {
	const fetch = mockFetch(routes);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials });
	return { unifi, fetch };
}

async function probe(routes, credentials = LEGACY_CREDS) {
	const { unifi, fetch } = await open(routes, credentials);
	try {
		return { fetch, caps: await unifi.capabilities() };
	} finally {
		await unifi.slothlet.shutdown();
	}
}

describe("the applications block", () => {
	test("a console with Network and Protect, without Access", async () => {
		const { fetch, caps } = await probe([
			...legacyRoutes({ udmProbe: false, nvrProbe: false }),
			{ path: "/proxy/no-such-app/api", ...startPage },
			{ path: "/proxy/network/api", ...authWall },
			{ path: "/proxy/protect/api", ...authWall },
			{ path: "/proxy/access/api", ...startPage }
		]);
		expect(caps.applications).toEqual({
			network: { state: "found", reason: null, from: "sysinfo" },
			protect: { state: "found", reason: null, from: null },
			access: { state: "not-found", reason: null, from: null }
		});
		// the round found Protect, so no bootstrap read was needed for it
		expect(callsTo(fetch, BOOTSTRAP)).toHaveLength(0);
		// the round asked the control and the three applications once, and Talk and Connect were never asked; the control is asked twice
		// because the host detection shares its reads (the round adds only Access)
		expect(callsTo(fetch, "/proxy/no-such-app/api")).toHaveLength(2);
		expect(callsTo(fetch, "/proxy/access/api")).toHaveLength(1);
		expect(callsTo(fetch, "/proxy/talk/api")).toHaveLength(0);
		expect(callsTo(fetch, "/proxy/connect/api")).toHaveLength(0);
		// the capabilities are untouched: the Network application answered
		expect(caps.networks).toBe("legacy");
	});

	test("a recorder with only Protect: network not-found", async () => {
		const { fetch, caps } = await probe(recorderRoutes());
		expect(caps.applications).toEqual({
			network: { state: "not-found", reason: null, from: null },
			protect: { state: "found", reason: null, from: null },
			access: { state: "not-found", reason: null, from: null }
		});
		// the Protect version came from the bootstrap read the version detection already sent
		expect(callsTo(fetch, BOOTSTRAP)).toHaveLength(1);
		expect(caps.legacyLogin).toBe(true);
		expect(caps.version).toBe("4.1.22");
		expect(caps.controller.network).toEqual({ version: null, from: null, raw: null });
		// the Network capabilities are none, the address writes with them
		expect(caps.networks).toBe("none");
		expect(caps.clients).toBe("none");
		expect(caps.devices).toBe("none");
		expect(caps.fixedIp).toBe("none");
		expect(caps.dns).toEqual({ records: "none", forward: "none", family: null, forwardReason: "network-absent" });
		expect(caps.ip).toEqual({ device: "none", client: "none" });
	});

	test("a Protect 401 without a JSON error is a login wall to the comparison, and the bootstrap names Protect", async () => {
		const { caps } = await probe(recorderRoutes({ protect: { status: 401, body: "refused" } }));
		expect(caps.applications.protect).toEqual({ state: "found", reason: null, from: "bootstrap" });
		// without another application found by rule 2, the comparison cannot say not-found
		expect(caps.applications.network).toEqual({ state: "unknown", reason: "unrecognised", from: null });
	});

	test("the bootstrap read is sent once when the comparison leaves Protect unknown", async () => {
		const { fetch, caps } = await probe([
			...legacyRoutes({ udmProbe: false, nvrProbe: false }),
			{ path: "/proxy/no-such-app/api", ...startPage },
			{ path: "/proxy/network/api", ...authWall },
			{ path: "/proxy/protect/api", ...{ status: 401, body: "refused" } },
			{ path: "/proxy/access/api", ...startPage },
			{ path: BOOTSTRAP, body: fixture("legacy/bootstrap") }
		]);
		// the version detection read a Network version, so its own bootstrap read was skipped; the block sent it once for Protect
		expect(callsTo(fetch, BOOTSTRAP)).toHaveLength(1);
		expect(caps.applications.protect).toEqual({ state: "found", reason: null, from: "bootstrap" });
		expect(caps.applications.network).toEqual({ state: "found", reason: null, from: "sysinfo" });
	});

	test("a Network version beats the comparison", async () => {
		const { caps } = await probe(recorderRoutes({ sysinfo: { body: fixture("legacy/sysinfo") } }));
		expect(caps.applications.network).toEqual({ state: "found", reason: null, from: "sysinfo" });
		expect(caps.applications.protect).toEqual({ state: "found", reason: null, from: null });
		// the version was read, so the Network application is there; the networks collection itself still answered the start page
		expect(caps.networks).toBe("none");
	});

	test("a login wall among the reads keeps Network unknown", async () => {
		const { caps } = await probe(recorderRoutes({ sysinfo: authWall }));
		expect(caps.applications.network).toEqual({ state: "unknown", reason: "unrecognised", from: null });
		expect(caps.applications.protect).toEqual({ state: "found", reason: null, from: null });
	});

	test("a version read earlier on this connection keeps Network unknown", async () => {
		const state = { up: true };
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
		const { unifi } = await open(routes);
		try {
			// the Network application answered: a version was read on this connection
			expect((await unifi.capabilities()).controller.network.version).toBe("9.3.43");
			state.up = false;
			const caps = await unifi.capabilities({ refresh: true });
			// the comparison now says not-found and every read got the start page, but a version was read before on this connection
			expect(caps.applications.network).toEqual({ state: "unknown", reason: "unrecognised", from: null });
		} finally {
			await unifi.slothlet.shutdown();
		}
	});

	test("a retry that reads less never removes an application the refresh found", async () => {
		// probe 1: a version read and a Protect the comparison cannot see, named by the bootstrap read
		// refresh: sysinfo answers the start page (the version is lost, the retry is owed)
		// retry: the version comes back but the networks collection and the bootstrap refuse; the found Protect stays
		const state = { up: true, stores: true, bootstrap: true };
		const flip = (path, answers) => ({
			path,
			get status() {
				return answers[state.up ? "up" : "down"].status ?? 200;
			},
			get headers() {
				return answers[state.up ? "up" : "down"].headers;
			},
			get body() {
				return answers[state.up ? "up" : "down"].body;
			}
		});
		const shapeless401 = { status: 401, body: "refused" };
		const routes = [
			{ method: "POST", path: "/api/auth/login", ...uniFiOsLoginResponse() },
			{ path: "/proxy/no-such-app/api", ...startPage },
			{ path: "/proxy/protect/api", ...shapeless401 },
			{ path: "/proxy/access/api", ...startPage },
			{
				path: BOOTSTRAP,
				get status() {
					return state.bootstrap ? 200 : 404;
				},
				get body() {
					return state.bootstrap ? fixture("legacy/bootstrap") : { meta: { rc: "error" }, data: [] };
				}
			},
			flip("/proxy/network/api", { down: startPage, up: authWall }),
			flip("/proxy/network/api/s/default/stat/sysinfo", { down: startPage, up: { body: fixture("legacy/sysinfo") } }),
			flip("/proxy/network/api/s/default/rest/networkconf", { down: startPage, up: { body: fixture("legacy/networkconf") } }),
			{ path: "/proxy/network/api/stat/sites", ...startPage },
			{ path: "/proxy/network/status", ...startPage },
			{ path: "/proxy/network/api/s/default/stat/sta", ...startPage },
			{ path: "/proxy/network/v2/api/site/default/clients/active", ...startPage },
			{ path: "/proxy/network/v2/api/site/default/static-dns", ...startPage },
			{ path: "/proxy/network/api/s/default/rest/static-dns", ...startPage }
		];
		const { unifi } = await open(routes);
		try {
			const first = await unifi.capabilities();
			expect(first.applications.protect).toEqual({ state: "found", reason: null, from: "bootstrap" });
			expect(first.applications.network).toEqual({ state: "found", reason: null, from: "sysinfo" });
			state.up = false;
			const refreshed = await unifi.capabilities({ refresh: true });
			expect(refreshed.controller.network.version).toBeNull();
			state.up = true;
			state.stores = false;
			state.bootstrap = false;
			const retried = await unifi.capabilities();
			// the retry read the version but lost the networks collection; the report is the merged one — the lanes stay the refresh's
			// (both probes refused the read), and the Protect the refresh found is still in it
			expect(retried.controller.network.version).toBe("9.3.43");
			expect(retried.networks).toBe("none");
			expect(retried.applications.protect).toEqual({ state: "found", reason: null, from: "bootstrap" });
			expect(retried.applications.network).toEqual({ state: "found", reason: null, from: "sysinfo" });
		} finally {
			await unifi.slothlet.shutdown();
		}
	});

	test("a standalone controller is not asked, and neither are the others", async () => {
		const { fetch, caps } = await probe(legacyRoutes({ login: "legacy", sysinfo: "sysinfo-standalone", udmProbe: false }));
		// what the login reads beats the comparison: the standalone's own Network version is a Network version, so network is found;
		// Protect and Access were never asked (another port of the same address can still run Protect)
		expect(caps.applications).toEqual({
			network: { state: "found", reason: null, from: "sysinfo" },
			protect: { state: "unknown", reason: "not-asked", from: null },
			access: { state: "unknown", reason: "not-asked", from: null }
		});
		// the round asked nothing: the one control read is the host detection's, and Access was never asked
		expect(callsTo(fetch, "/proxy/no-such-app/api")).toHaveLength(1);
		expect(callsTo(fetch, "/proxy/access/api")).toHaveLength(0);
	});

	test("a refused login asks nothing", async () => {
		const { caps } = await probe(legacyRoutes({ login: "none", sysinfo: null, udmProbe: false }));
		expect(caps.applications).toEqual({
			network: { state: "unknown", reason: "not-asked", from: null },
			protect: { state: "unknown", reason: "not-asked", from: null },
			access: { state: "unknown", reason: "not-asked", from: null }
		});
	});

	test("an official-only probe reads the version and asks nothing else", async () => {
		const { caps } = await probe(officialRoutes(), { apiKey: "doc-api-key" });
		expect(caps.applications.network).toEqual({ state: "found", reason: null, from: "official" });
		expect(caps.applications.protect).toEqual({ state: "unknown", reason: "not-asked", from: null });
		expect(caps.applications.access).toEqual({ state: "unknown", reason: "not-asked", from: null });
	});
});

describe("the not-found rule (pure)", () => {
	const base = { roundNotFound: true, protectFound: true, reads: ["start-page", "404"], readVersion: false, previousVersion: false };

	test("all four conditions hold", () => {
		expect(isNetworkAbsent(base)).toBe(true);
	});

	test("a 405 is a refusal of an installed application, like a 404", () => {
		expect(isNetworkAbsent({ ...base, reads: ["start-page", "405"] })).toBe(true);
	});

	test.each([
		["one JSON answer", { reads: ["start-page", "json"] }],
		["a login wall", { reads: ["start-page", "login-wall"] }],
		["a 5xx", { reads: ["start-page", "5xx"] }],
		["a failed read", { reads: ["start-page", "failed"] }],
		["anything else", { reads: ["start-page", "other"] }],
		["fewer than two reads", { reads: ["start-page"] }],
		["no read at all", { reads: [] }],
		["Protect not found", { protectFound: false }],
		["the comparison does not say not-found", { roundNotFound: false }],
		["a Network version was read", { readVersion: true }],
		["a version read earlier on this connection", { previousVersion: true }]
	])("%s keeps it unknown", (_name, patch) => {
		expect(isNetworkAbsent({ ...base, ...patch })).toBe(false);
	});
});

describe("the round verdicts (pure)", () => {
	const answer = (over = {}) => ({ failed: false, status: 200, text: "", contentType: null, loginRedirect: false, ...over });
	const startPageAnswer = answer({ text: START_PAGE_BODY, contentType: "text/html" });
	const authWallAnswer = answer({ status: 401, text: JSON.stringify({ error: { code: "x", message: "y" } }) });

	test("a round whose control is not the start page finds nothing", () => {
		const verdicts = roundVerdicts({
			control: answer({ status: 404 }),
			network: authWallAnswer,
			protect: authWallAnswer,
			access: startPageAnswer
		});
		expect(verdicts.network).toEqual({ state: "unknown", reason: "login-required", from: null });
		expect(verdicts.protect).toEqual({ state: "unknown", reason: "login-required", from: null });
		expect(verdicts.access).toEqual({ state: "unknown", reason: "unrecognised", from: null });
	});

	test("a start-page application is not-found only beside another application found in the same round", () => {
		const round = { control: startPageAnswer, network: startPageAnswer, protect: startPageAnswer, access: startPageAnswer };
		expect(roundVerdicts(round).network).toEqual({ state: "unknown", reason: "unrecognised", from: null });
		round.protect = authWallAnswer;
		expect(roundVerdicts(round).network).toEqual({ state: "not-found", reason: null, from: null });
		expect(roundVerdicts(round).protect).toEqual({ state: "found", reason: null, from: null });
	});

	test("a round that was not asked leaves every application not-asked", () => {
		expect(roundVerdicts(null)).toEqual({
			network: { state: "unknown", reason: "not-asked", from: null },
			protect: { state: "unknown", reason: "not-asked", from: null },
			access: { state: "unknown", reason: "not-asked", from: null }
		});
	});
});

describe("the bootstrap and the read outcomes (pure)", () => {
	test("a bootstrap answer names Protect only when a recorder is in it", () => {
		expect(protectFromBootstrap({ got: "json", body: { meta: { rc: "ok" }, data: [], nvr: { version: "4.1.22" } } })).toEqual({
			state: "found",
			reason: null,
			from: "bootstrap"
		});
		expect(protectFromBootstrap({ got: "json", body: { meta: { rc: "ok" }, data: [] } })).toBeNull();
		expect(protectFromBootstrap({ got: "404", body: { nvr: { version: "4.1.22" } } })).toBeNull();
		expect(protectFromBootstrap(null)).toBeNull();
	});

	test("the version source names the read", () => {
		expect(
			classifyReadError(
				Object.assign(new Error("x"), {
					code: "TRANSPORT_BODY_UNPARSEABLE",
					message: "response body is not JSON: <html><title>UniFi OS</title>"
				})
			)
		).toBe("start-page");
		expect(
			classifyReadError(
				Object.assign(new Error("x"), { code: "TRANSPORT_BODY_UNPARSEABLE", message: "response body is not JSON: <html>other page" })
			)
		).toBe("other");
		expect(classifyReadError(Object.assign(new Error("x"), { code: "TRANSPORT_BODY_TOO_LARGE" }))).toBe("json");
		expect(classifyReadError(Object.assign(new Error("x"), { status: 200 }))).toBe("json");
		expect(classifyReadError(Object.assign(new Error("x"), { status: 404 }))).toBe("404");
		expect(classifyReadError(Object.assign(new Error("x"), { status: 405 }))).toBe("405");
		expect(classifyReadError(Object.assign(new Error("x"), { status: 401 }))).toBe("login-wall");
		expect(classifyReadError(Object.assign(new Error("x"), { status: 403 }))).toBe("login-wall");
		expect(classifyReadError(Object.assign(new Error("x"), { status: 503 }))).toBe("5xx");
		expect(classifyReadError(Object.assign(new Error("x"), { status: 400 }))).toBe("other");
		expect(classifyReadError(Object.assign(new Error("x"), { code: "TRANSPORT_REQUEST_FAILED" }))).toBe("failed");
	});
});
