/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/version-refresh-previous.test.vitest.mjs
 *	@Date: 2026-12-12T05:34:07-08:00 (1797082447)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T05:35:04-08:00 (1797082504)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview CLDMV/lib-unifi#55: a controller version that was read is held for later calls. An explicit refresh reports what it read,
 * null included, with the version before it in `previousVersion`; the next ordinary call retries a lost version once; a new
 * connection starts both over.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { createLegacyAuth } from "../src/lib/auth-client.mjs";
import { TlsPinError } from "../src/lib/errors.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";
import { officialRoutes, legacyRoutes, mockFetch, CONTROLLER, OFFICIAL_ROOT } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const BOTH_CREDS = { apiKey: "doc-api-key", ...LEGACY_CREDS };
const SYSINFO_PATHS = ["/proxy/network/api/s/default/stat/sysinfo", "/api/s/default/stat/sysinfo"];

/** Both sysinfo paths answering with the console fixture, `patch` applied to its row. */
function consoleSysinfo(patch = {}) {
	const body = fixture("legacy/sysinfo-console");
	body.data = [{ ...body.data[0], ...patch }];
	return SYSINFO_PATHS.map((path) => ({ path, body }));
}
const down = (...paths) => paths.map((path) => ({ path, status: 503, body: "" }));
const loginDown = down("/api/auth/login", "/api/login").map((route) => ({ ...route, method: "POST" }));
const up = (patch) => [...consoleSysinfo(patch), ...legacyRoutes({ sysinfo: null })];
const sysinfoDown = [...down(...SYSINFO_PATHS), ...legacyRoutes({ sysinfo: null })];

/** An instance probed against the first route set, then switched to the second. */
async function probedThen(first, second, credentials = LEGACY_CREDS) {
	const sets = [mockFetch(first), mockFetch(second)];
	let index = 0;
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: (url, init) => sets[index](url, init), credentials });
	const before = await unifi.capabilities();
	index = 1;
	return { unifi, before };
}

const V9 = { version: "9.3.43", from: "sysinfo.version", raw: "9.3.43" };
const V10 = { version: "10.0.160", from: "sysinfo.version", raw: "10.0.160" };
const UNKNOWN = { version: null, from: null, raw: null };
const loginsOf = (fetch) => fetch.calls.filter((call) => call.method === "POST" && call.pathname === "/api/auth/login").length;

/** An instance whose route set `use(i)` picks (the first one to start with). `logins()` counts the logins of every set: one per probe. */
async function switching(sets, credentials = LEGACY_CREDS) {
	const mocks = sets.map((routes) => mockFetch(routes));
	let index = 0;
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: (url, init) => mocks[index](url, init), credentials });
	return { unifi, use: (i) => (index = i), logins: () => mocks.reduce((sum, mock) => sum + loginsOf(mock), 0) };
}

describe("an explicit refresh reports what it read, with the previous version beside it", () => {
	test("the first probe has no previous version", async () => {
		const { unifi } = await switching([up({ version: "9.3.43" })]);
		const { controller, previousVersion } = await unifi.capabilities();
		expect(controller.network).toEqual(V9);
		expect(previousVersion).toEqual({ network: null, os: null });
		await unifi.slothlet.shutdown();
	});

	test("a new version is the current one, the old one is the previous one, and reading it again keeps both", async () => {
		const { unifi, before } = await probedThen(up({ version: "9.3.43" }), up({ version: "10.0.160" }));
		expect(before.version).toBe("9.3.43");
		for (let round = 0; round < 2; round += 1) {
			const after = await unifi.capabilities({ refresh: true });
			expect(after.version).toBe("10.0.160");
			expect(after.controller.network).toEqual(V10);
			expect(after.previousVersion.network).toEqual(V9);
		}
		await unifi.slothlet.shutdown();
	});

	test("the same version again is not its own previous version", async () => {
		const { unifi } = await probedThen(up({ version: "9.3.43" }), up({ version: "9.3.43" }));
		const after = await unifi.capabilities({ refresh: true });
		expect(after.controller.network).toEqual(V9);
		expect(after.previousVersion.network).toBeNull();
		await unifi.slothlet.shutdown();
	});

	test.each([
		["sysinfo answers 503", sysinfoDown, null],
		["the login is unreachable", [...loginDown, ...legacyRoutes()], null],
		[
			"sysinfo answers without a version",
			up({ version: undefined, server_version: undefined, console_display_version: undefined, udm_version: undefined }),
			null
		],
		[
			"only the Protect bootstrap answers",
			[{ path: "/proxy/protect/api/bootstrap", body: { nvr: { version: "5.1.2" } } }, ...sysinfoDown],
			"5.1.2"
		]
	])("nothing read (%s): null, and the last version that was read stays the previous one", async (_name, second, version) => {
		const { unifi, before } = await probedThen(up({ version: "9.3.43" }), second);
		expect(before.controller.os.version).not.toBeNull();
		for (let round = 0; round < 3; round += 1) {
			const after = await unifi.capabilities({ refresh: true });
			expect(after.controller.network).toEqual(UNKNOWN);
			expect(after.controller.os).toEqual({ version: null, from: null });
			expect(after.previousVersion).toEqual({ network: V9, os: before.controller.os });
			expect(after.version).toBe(version);
			expect(after.applicationVersion).toBeNull();
		}
		await unifi.slothlet.shutdown();
	});

	test("back to the first version: the previous one is the one in between", async () => {
		const { unifi, use } = await switching([up({ version: "9.3.43" }), up({ version: "10.0.160" })]);
		await unifi.capabilities();
		use(1);
		await unifi.capabilities({ refresh: true });
		use(0);
		const after = await unifi.capabilities({ refresh: true });
		expect(after.controller.network).toEqual(V9);
		expect(after.previousVersion.network).toEqual(V10);
		await unifi.slothlet.shutdown();
	});

	test("after a lost version, a new one has the last one read as its previous version", async () => {
		const { unifi, use } = await switching([up({ version: "9.3.43" }), sysinfoDown, up({ version: "10.0.160" })]);
		await unifi.capabilities();
		use(1);
		await unifi.capabilities({ refresh: true });
		use(2);
		const after = await unifi.capabilities({ refresh: true });
		expect(after.controller.network).toEqual(V10);
		expect(after.previousVersion.network).toEqual(V9);
		await unifi.slothlet.shutdown();
	});

	test("the official version: null once `/info` fails, with its source in the previous one", async () => {
		const info = { method: "GET", path: `${OFFICIAL_ROOT}/info`, status: 503, body: "" };
		const { unifi, before } = await probedThen(
			[...officialRoutes(), ...legacyRoutes()],
			[info, ...loginDown, ...officialRoutes()],
			BOTH_CREDS
		);
		const after = await unifi.capabilities({ refresh: true });
		expect(after).toMatchObject({ official: false, version: null, applicationVersion: null });
		expect(after.previousVersion.network).toEqual(before.controller.network);
		expect(before.controller.network.from).toBe("official.applicationVersion");
		await unifi.slothlet.shutdown();
	});

	test("Forward Domain is decided from the current version only", async () => {
		const { unifi, before } = await probedThen(up({ version: "9.3.43" }), sysinfoDown);
		expect(before.dns.forward).toBe("legacy");
		const after = await unifi.capabilities({ refresh: true });
		expect(after.dns.records).toBe("legacy");
		expect(after.dns.forward).toBe("none");
		await unifi.slothlet.shutdown();
	});
});

describe("after a refresh that lost the version, the next call retries once", () => {
	test("the version is back: the current one again, Forward Domain with it, and nothing more is asked", async () => {
		const { unifi, use, logins } = await switching([up({ version: "9.3.43" }), sysinfoDown]);
		await unifi.capabilities();
		use(1);
		await unifi.capabilities({ refresh: true });
		use(0);
		expect(logins()).toBe(2);
		const after = await unifi.capabilities();
		expect(after.controller.network).toEqual(V9);
		expect(after.previousVersion.network).toBeNull();
		expect(after.dns.forward).toBe("legacy");
		await unifi.capabilities();
		expect(logins()).toBe(3);
		await unifi.slothlet.shutdown();
	});

	test("an ordinary leaf call is enough", async () => {
		const { unifi, use, logins } = await switching([up({ version: "9.3.43" }), sysinfoDown]);
		await unifi.capabilities();
		use(1);
		await unifi.capabilities({ refresh: true });
		use(0);
		await unifi.devices.list();
		expect(logins()).toBe(3);
		expect((await unifi.capabilities()).version).toBe("9.3.43");
		expect(logins()).toBe(3);
		await unifi.slothlet.shutdown();
	});

	test("calls at the same time share the retry", async () => {
		const { unifi, use, logins } = await switching([up({ version: "9.3.43" }), sysinfoDown]);
		await unifi.capabilities();
		use(1);
		await unifi.capabilities({ refresh: true });
		use(0);
		const reports = await Promise.all(Array.from({ length: 5 }, () => unifi.capabilities()));
		expect(reports.map((report) => report.version)).toEqual(Array(5).fill("9.3.43"));
		expect(logins()).toBe(3);
		await unifi.slothlet.shutdown();
	});

	test("a retry that fails is the only one, until a refresh loses the version again", async () => {
		const { unifi, use, logins } = await switching([up({ version: "9.3.43" }), sysinfoDown]);
		await unifi.capabilities();
		use(1);
		await unifi.capabilities({ refresh: true });
		for (let call = 0; call < 4; call += 1) {
			const report = await unifi.capabilities();
			expect(report.controller.network).toEqual(UNKNOWN);
			expect(report.previousVersion.network).toEqual(V9);
		}
		expect(logins()).toBe(3);
		await unifi.capabilities({ refresh: true });
		await unifi.capabilities();
		await unifi.capabilities();
		expect(logins()).toBe(5);
		await unifi.slothlet.shutdown();
	});

	/** Refreshes against sysinfo being down, then hands the retry the given routes. */
	async function retriedWith(routes, { first = up({ version: "9.3.43" }), lost = sysinfoDown, credentials = LEGACY_CREDS } = {}) {
		const { unifi, use, logins } = await switching([first, lost, routes], credentials);
		await unifi.capabilities();
		use(1);
		const refreshed = await unifi.capabilities({ refresh: true });
		expect(refreshed.controller.network.version).toBeNull();
		use(2);
		return { unifi, use, logins, refreshed, retried: await unifi.capabilities() };
	}
	const networksDown = down("/proxy/network/api/s/default/rest/networkconf");

	test("a retry that cannot log in takes nothing away from the report", async () => {
		const { unifi, refreshed, retried } = await retriedWith([...loginDown, ...legacyRoutes()]);
		expect(refreshed).toMatchObject({ legacyLogin: true, networks: "legacy", authError: null });
		expect(retried).toMatchObject({ legacyLogin: true, networks: "legacy", authError: null });
		await unifi.slothlet.shutdown();
	});

	test("one failed read in a retry without a version closes nothing: the collection is still read", async () => {
		const { unifi, use, retried } = await retriedWith([...networksDown, ...sysinfoDown]);
		expect(retried.networks).toBe("legacy");
		use(1);
		expect((await unifi.networks.list()).length).toBeGreaterThan(0);
		await unifi.slothlet.shutdown();
	});

	test("one failed read in a retry that read the version: the version and Forward Domain come back, the rest stays", async () => {
		const { unifi, refreshed, retried } = await retriedWith([...networksDown, ...up({ version: "9.3.43" })]);
		expect(refreshed.dns.forward).toBe("none");
		expect(retried.controller.network).toEqual(V9);
		expect(retried.version).toBe("9.3.43");
		expect(retried.dns.forward).toBe("legacy");
		expect(retried.networks).toBe("legacy");
		// The OS version it read is held too.
		expect(refreshed.controller.os.version).toBeNull();
		expect(retried.controller.os.version).not.toBeNull();
		expect(retried.previousVersion.os).toBeNull();
		await unifi.slothlet.shutdown();
	});

	test("versions that disagree in a retry that lost a collection are listed as a conflict", async () => {
		const { unifi, retried } = await retriedWith([...networksDown, ...up({ version: "10.0.160", server_version: "10.0.159" })]);
		expect(retried.networks).toBe("legacy");
		expect(retried.controller.network).toEqual(V10);
		expect(retried.controller.conflicts).toEqual([
			{
				field: "network.version",
				values: [
					{ from: "sysinfo.version", value: "10.0.160" },
					{ from: "sysinfo.server_version", value: "10.0.159" }
				]
			}
		]);
		expect(retried.previousVersion.network).toEqual(V9);
		await unifi.slothlet.shutdown();
	});

	test("a capability the refresh found on the official lane does not move to the legacy one", async () => {
		const unreadable = { method: "GET", path: `${OFFICIAL_ROOT}/info`, body: {} };
		const refusedNetworks = { method: "GET", path: new RegExp(`^${OFFICIAL_ROOT}/sites/[^/]+/networks$`), status: 503, body: "" };
		const { unifi, refreshed, retried } = await retriedWith(
			[refusedNetworks, unreadable, ...officialRoutes(), ...up({ version: "9.3.43" })],
			{
				first: [...officialRoutes(), ...up({ version: "9.3.43" })],
				lost: [unreadable, ...officialRoutes(), ...sysinfoDown],
				credentials: BOTH_CREDS
			}
		);
		expect(refreshed).toMatchObject({ official: true, networks: "official" });
		expect(retried).toMatchObject({ official: true, networks: "official", version: "9.3.43" });
		await unifi.slothlet.shutdown();
	});

	test("a retry that reads the version on one lane and loses the other keeps the lost lane", async () => {
		const infoDown = { method: "GET", path: `${OFFICIAL_ROOT}/info`, status: 503, body: "" };
		const { unifi, refreshed, retried } = await retriedWith([...loginDown, ...officialRoutes()], {
			first: [...officialRoutes(), ...up({ version: "9.3.43" })],
			lost: [infoDown, ...officialRoutes(), ...sysinfoDown],
			credentials: BOTH_CREDS
		});
		expect(refreshed).toMatchObject({ official: false, legacyLogin: true });
		expect(retried).toMatchObject({ legacyLogin: true, fixedIp: "legacy", authError: null, version: "10.5.67" });
		expect(retried.controller.network.from).toBe("official.applicationVersion");
		// The DNS verdicts name the lane that is open, not the official one the report says is unusable.
		expect(retried.official).toBe(false);
		expect(retried.dns).toEqual({ ...refreshed.dns, forwardReason: "dns-unread" });
		expect(retried.dns.records).toBe("legacy");
		await unifi.slothlet.shutdown();
	});

	test("a retry that gets more than the refresh did is adopted, without a version too", async () => {
		const { unifi, refreshed, retried } = await retriedWith(sysinfoDown, { lost: [...loginDown, ...legacyRoutes()] });
		expect(refreshed).toMatchObject({ legacyLogin: false, networks: "none" });
		expect(retried).toMatchObject({ legacyLogin: true, networks: "legacy", authError: null, version: null });
		expect(retried.previousVersion.network).toEqual(V9);
		await unifi.slothlet.shutdown();
	});

	test("a retry that meets another surface reports that controller, with no previous version", async () => {
		const standalone = [...networksDown, ...down(...SYSINFO_PATHS), ...legacyRoutes({ login: "legacy", sysinfo: null, sites: false })];
		const { unifi, retried } = await retriedWith(standalone);
		expect(retried.controller.surface).toBe("standalone");
		expect(retried.previousVersion).toEqual({ network: null, os: null });
		await unifi.slothlet.shutdown();
	});

	/** An instance whose refresh lost the version; `intercept(pathname)` runs before every request of the retry's route set. */
	async function interrupted(intercept) {
		const mocks = [up({ version: "9.3.43" }), sysinfoDown, up({ version: "10.0.160" })].map((routes) => mockFetch(routes));
		let index = 0;
		const fetch = async (url, init) => {
			const mock = mocks[index];
			if (index === 2) await intercept(new URL(url).pathname);
			return mock(url, init);
		};
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		index = 1;
		await unifi.capabilities({ refresh: true });
		index = 2;
		return { unifi, requests: () => mocks[2].calls.length, logins: () => loginsOf(mocks[2]) };
	}

	test("a refresh that arrives during the retry waits for it and runs its own probe", async () => {
		let refresh = null;
		let unifi = null;
		const instance = await interrupted(() => {
			refresh ??= unifi.capabilities({ refresh: true });
		});
		unifi = instance.unifi;
		expect((await unifi.capabilities()).version).toBe("10.0.160");
		expect((await refresh).version).toBe("10.0.160");
		expect(instance.logins()).toBe(2);
		await unifi.slothlet.shutdown();
	});

	test("a pin mismatch during the retry leaves the report alone, and is not retried", async () => {
		let attempts = 0;
		const { unifi } = await interrupted(() => {
			attempts += 1;
			throw new TlsPinError("TLS_PIN_MISMATCH", "the key matched no pin");
		});
		const report = await unifi.capabilities();
		expect(report).toMatchObject({ version: null, legacyLogin: true });
		expect(report.previousVersion.network).toEqual(V9);
		const sent = attempts;
		expect(sent).toBeGreaterThan(0);
		await unifi.capabilities();
		expect(attempts).toBe(sent);
		await unifi.slothlet.shutdown();
	});

	test("a shutdown during the retry ends it: nothing more is sent", async () => {
		let release = null;
		const held = new Promise((resolve) => (release = resolve));
		const { unifi, requests } = await interrupted(() => held);
		const call = unifi.devices.list().then(
			() => "answered",
			() => "refused"
		);
		await new Promise((resolve) => setTimeout(resolve, 20));
		await unifi.slothlet.shutdown();
		release();
		expect(await call).toBe("refused");
		// Only the login that was already on the wire reached the controller.
		expect(requests()).toBeLessThanOrEqual(1);
	});

	test("a version that was never read is not retried", async () => {
		const { unifi, logins } = await switching([sysinfoDown]);
		await unifi.capabilities();
		await unifi.capabilities({ refresh: true });
		await unifi.capabilities();
		expect(logins()).toBe(2);
		await unifi.slothlet.shutdown();
	});
});

describe("probes that overlap", () => {
	test("a refresh that reads no version, overtaken by one that reads the new version, does not bring the old one back", async () => {
		const [before, unreadable, after] = [up({ version: "9.3.43" }), sysinfoDown, up({ version: "10.0.160" })].map((routes) =>
			mockFetch(routes)
		);
		let current = before;
		let overtaking = null;
		let unifi = null;
		const fetch = async (url, init) => {
			const answer = current;
			// The first refresh has finished its version reads when it asks for static DNS: the second one starts here, and gets the time
			// to finish first if nothing makes it wait.
			if (current === unreadable && new URL(url).pathname.includes("static-dns")) {
				current = after;
				overtaking = unifi.capabilities({ refresh: true });
				await Promise.race([overtaking, new Promise((resolve) => setTimeout(resolve, 300))]);
			}
			return answer(url, init);
		};
		unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		current = unreadable;
		const first = await unifi.capabilities({ refresh: true });
		const second = await overtaking;
		const cached = await unifi.capabilities();
		expect([first.version, first.controller.network.version]).toEqual([null, null]);
		expect(first.previousVersion.network.version).toBe("9.3.43");
		expect([second.version, second.controller.network.version]).toEqual(["10.0.160", "10.0.160"]);
		expect([cached.version, cached.controller.network.version]).toEqual(["10.0.160", "10.0.160"]);
		await unifi.slothlet.shutdown();
	});

	test("two first calls share one probe; two refreshes run one each", async () => {
		const fetch = mockFetch(up({ version: "9.3.43" }));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const reports = await Promise.all([unifi.capabilities(), unifi.capabilities()]);
		expect(reports.map((report) => report.version)).toEqual(["9.3.43", "9.3.43"]);
		expect(loginsOf(fetch)).toBe(1);
		await Promise.all([unifi.capabilities({ refresh: true }), unifi.capabilities({ refresh: true })]);
		expect(loginsOf(fetch)).toBe(3);
		await unifi.slothlet.shutdown();
	});

	/** A legacy-only instance whose login answers can be held back; `gate.hold()` holds them until the function it returns is called. */
	async function gated(routes = up({ version: "9.3.43" })) {
		const mock = mockFetch(routes);
		let held = Promise.resolve();
		const gate = {
			hold() {
				let release;
				held = new Promise((resolve) => (release = resolve));
				return release;
			}
		};
		const fetch = async (url, init) => {
			if (new URL(url).pathname === "/api/auth/login") await held;
			return mock(url, init);
		};
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		return { unifi, gate, logins: () => loginsOf(mock) };
	}

	test("refreshes that arrive while a probe runs share the next one, however many there are", async () => {
		const { unifi, gate, logins } = await gated();
		await unifi.capabilities();
		const release = gate.hold();
		const refreshes = Array.from({ length: 6 }, () => unifi.capabilities({ refresh: true }));
		release();
		await Promise.all(refreshes);
		expect(logins()).toBe(3);
		await unifi.capabilities({ refresh: true });
		expect(logins()).toBe(4);
		await unifi.slothlet.shutdown();
	});

	test("a call with nothing cached is answered by the running probe, not by the refresh waiting behind it", async () => {
		const { unifi, gate, logins } = await gated();
		const releaseFirst = gate.hold();
		const first = unifi.capabilities();
		const refresh = unifi.capabilities({ refresh: true });
		const plain = unifi.capabilities();
		// The first probe's login already waits on the first gate; the refresh's will wait on this one.
		await new Promise((resolve) => setTimeout(resolve, 20));
		const releaseSecond = gate.hold();
		releaseFirst();
		expect((await first).version).toBe("9.3.43");
		expect((await plain).version).toBe("9.3.43");
		expect(logins()).toBe(1);
		releaseSecond();
		await refresh;
		expect(logins()).toBe(2);
		await unifi.slothlet.shutdown();
	});

	test("a shutdown while a refresh waits refuses it, and it sends nothing", async () => {
		const { unifi, gate, logins } = await gated();
		await unifi.capabilities();
		const release = gate.hold();
		const refreshes = [unifi.capabilities({ refresh: true }), unifi.capabilities({ refresh: true })].map((call) =>
			call.then(
				() => "answered",
				() => "refused"
			)
		);
		await new Promise((resolve) => setTimeout(resolve, 20));
		const before = logins();
		await unifi.slothlet.shutdown();
		release();
		expect((await Promise.all(refreshes))[1]).toBe("refused");
		// The login the first refresh was holding goes out when the gate opens; the waiting one never logs in.
		expect(logins()).toBeLessThanOrEqual(before + 1);
	});
});

describe("a new connection starts both versions over", () => {
	test("a controller on another surface: no previous version, read or not", async () => {
		const standalone = (sysinfo) => legacyRoutes({ login: "legacy", sysinfo, sites: false });
		const unreadable = [...down(...SYSINFO_PATHS), ...standalone(null)];
		const { unifi, use, logins } = await switching([up({ version: "9.3.43" }), unreadable, standalone("sysinfo-standalone")]);
		await unifi.capabilities();
		use(1);
		const unread = await unifi.capabilities({ refresh: true });
		expect(unread.controller.surface).toBe("standalone");
		expect(unread.controller.network).toEqual(UNKNOWN);
		expect(unread.previousVersion).toEqual({ network: null, os: null });
		const probes = logins();
		await unifi.capabilities();
		expect(logins()).toBe(probes);
		use(2);
		const read = await unifi.capabilities({ refresh: true });
		expect(read.controller.network.version).not.toBeNull();
		expect(read.previousVersion.network).toBeNull();
		await unifi.slothlet.shutdown();
	});

	test.each(["reload", "restart"])("%s() starts over", async (how) => {
		const { unifi, use } = await switching([up({ version: "9.3.43" }), up({ version: "10.0.160" })]);
		await unifi.capabilities();
		use(1);
		await unifi.slothlet[how]();
		const after = await unifi.capabilities();
		expect(after.controller.network).toEqual(V10);
		expect(after.previousVersion).toEqual({ network: null, os: null });
		await unifi.slothlet.shutdown();
	});

	test("reload({ keepInstanceID: true }) is the same connection: the version is held and the next refresh has a previous one", async () => {
		const { unifi, use } = await switching([up({ version: "9.3.43" }), up({ version: "10.0.160" })]);
		await unifi.capabilities();
		use(1);
		await unifi.slothlet.reload({ keepInstanceID: true });
		expect((await unifi.capabilities()).controller.network).toEqual(V9);
		const after = await unifi.capabilities({ refresh: true });
		expect(after.controller.network).toEqual(V10);
		expect(after.previousVersion.network).toEqual(V9);
		await unifi.slothlet.shutdown();
	});

	test("two instances never share a previous version", async () => {
		const first = await probedThen(up({ version: "9.3.43" }), up({ version: "10.0.160" }));
		await first.unifi.capabilities({ refresh: true });
		const second = await switching([up({ version: "10.0.160" })]);
		expect((await second.unifi.capabilities()).previousVersion).toEqual({ network: null, os: null });
		await first.unifi.slothlet.shutdown();
		await second.unifi.slothlet.shutdown();
	});
});

describe("a 401 re-login keeps what the probe detected", () => {
	const DETECTED = {
		endpointType: "network",
		endpointVersion: "unifi_os_v1",
		version: "7.2.97",
		hostname: "console",
		name: "Console",
		deviceType: "udm"
	};

	/** A closure on a controller whose next read answers 401 once; `logins` lists which login steps work, in order. */
	function closure(logins, { refusal = () => new Response("", { status: 401 }), sent = [] } = {}) {
		let expired = true;
		let login = null;
		const fetch = async (url, init) => {
			const { pathname } = new URL(url);
			if (pathname === "/api/auth/login") {
				login = logins.shift() ?? "none";
				return login === "os"
					? new Response("{}", { status: 200, headers: { "set-cookie": "TOKEN=doc", "x-csrf-token": "doc-csrf" } })
					: new Response("", { status: 401 });
			}
			if (pathname === "/api/login") {
				return login === "legacy"
					? new Response("{}", { status: 200, headers: { "set-cookie": "unifises=doc" } })
					: new Response("", { status: 401 });
			}
			sent.push(new Headers(init?.headers));
			if (expired) {
				expired = false;
				return refusal();
			}
			return Response.json({ meta: { rc: "ok" }, data: [] });
		};
		return createLegacyAuth({
			fetch,
			credentials: { username: "digby", password: "doc-password" },
			baseUrl: CONTROLLER,
			site: "default",
			timeoutMs: 5000,
			loginTimeoutMs: 5000,
			userAgent: "test"
		});
	}
	async function expire(logins, { op = "clients.list", row, ...options } = {}) {
		const auth = closure(logins, options);
		await auth.call("session.login");
		await auth.call("session.setMeta", { patch: DETECTED });
		const read = await auth.call(op, { row }).then(
			() => "answered",
			(error) => error.code
		);
		return { auth, read, meta: await auth.call("session.meta") };
	}

	test("the same login type: every detected field is still there", async () => {
		const { read, meta } = await expire(["os", "os"]);
		expect(read).toBe("answered");
		expect(meta).toMatchObject({ ...DETECTED, loggedIn: true, loginType: "unifi_os" });
	});

	test("an expired session reported in a v2 body keeps them too", async () => {
		const refusal = () => Response.json({ errorCode: 401, code: "api.err.LoginRequired" });
		const { read, meta } = await expire(["os", "os"], { refusal, op: "dns.records.list", row: "dns.records.list@legacy:v2-static-dns" });
		expect(read).toBe("answered");
		expect(meta).toMatchObject({ ...DETECTED, epoch: 2, loggedIn: true });
	});

	test("the re-login fails: the login is gone, the detected fields are not", async () => {
		const { read, meta } = await expire(["os", "none"]);
		expect(read).toBe("AUTH_LOGIN_FAILED");
		expect(meta).toMatchObject({ ...DETECTED, loggedIn: false, loginType: null, hostUrl: null });
	});

	test("the cookie and the CSRF token do not outlive a failed re-login", async () => {
		const sent = [];
		const { auth } = await expire(["os", "none"], { sent });
		expect(sent[0].get("cookie")).toBe("TOKEN=doc");
		sent.length = 0;
		// A detection check is sent without logging in first, so its headers show what the ended session left behind.
		await auth.call("detect.sysinfo");
		expect(sent).toHaveLength(1);
		expect(sent[0].get("cookie")).toBeNull();
		expect(sent[0].get("x-csrf-token")).toBeNull();
	});

	test("a login that nothing was detected under leaves nothing behind", async () => {
		const auth = closure(["os", "none"]);
		await auth.call("session.login");
		await expect(auth.call("clients.list")).rejects.toMatchObject({ code: "AUTH_LOGIN_FAILED" });
		expect(await auth.call("session.meta")).toMatchObject({ loggedIn: false, loginType: null, version: null, endpointVersion: null });
	});

	test("another login type is another controller: nothing is kept", async () => {
		const { meta } = await expire(["os", "legacy"]);
		expect(meta).toMatchObject({ loggedIn: true, loginType: "legacy", version: null, endpointVersion: null, deviceType: null });
	});
});
