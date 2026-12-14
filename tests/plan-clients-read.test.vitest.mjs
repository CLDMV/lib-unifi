/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/plan-clients-read.test.vitest.mjs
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
 * @fileoverview `devices.ip.plan` and its clients read (lib-unifi#33 stage 13): the refusal of a `"none"` clients verdict names the verdict,
 * not the credentials; the plan swallows that refusal and a 404 only, every other failure of `stat/sta` or `rest/user` surfaces as it came;
 * a plan made without the client rows says so (`clientsKnown: false`); a body that is not a list counts as no rows, except a 200 whose
 * text is not JSON — that is wrong data and stops the plan (lib-unifi#63 step 7a S7-4). Hand-written rows,
 * documentation MACs (RFC 7042) and documentation addresses (RFC 5737) only.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const T = (n) => `198.51.100.${n}`;
const RULES = {
	sections: [
		{ id: "room", pattern: "\\bR(?<n>\\d{2})\\b", flags: "i", second: "n", ip: { third: 100, fourth: "second", fourthOffset: 40 } }
	],
	ip: { prefix: "198.51" }
};
const NETWORK = { type: "static", netmask: "255.255.255.0", gateway: T(1), dns1: T(2), dnssuffix: "example.test", bonding_enabled: false };
const envelope = (data) => ({ meta: { rc: "ok" }, data });
const device = (n, name) => ({
	_id: `b1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
	mac: mac(n),
	ip: `192.0.2.${n}`,
	name,
	type: "usw",
	model: "US8",
	adopted: true,
	config_network: { ...NETWORK, ip: `192.0.2.${n}` }
});
const record = (n) => ({ _id: `u1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`, mac: mac(n), name: `doc-client-${n}` });

/**
 * A legacy controller with one device and its record. After the probe, `mode.value` changes how `stat/sta` and `rest/user` answer:
 * a status code, "hang" (until the request's own timeout), or "empty" (a 200 with a body that is not a list).
 */
async function open() {
	const mode = { value: null, only: null };
	const base = mockFetch([
		{ path: /\/stat\/device$/, body: envelope([device(11, "R05 switch")]) },
		{ path: /\/rest\/user$/, body: envelope([record(11)]) },
		{ path: /\/stat\/sta$/, body: envelope([]) },
		...legacyRoutes({ devices: false, userRecords: false, sta: false })
	]);
	const fetch = async (url, init = {}) => {
		const path = new URL(String(url)).pathname;
		const hit = /\/(stat\/sta|rest\/user)$/.test(path) && (mode.only === null || path.endsWith(mode.only));
		if (mode.value === null || !hit) return base(url, init);
		if (mode.value === "hang") {
			return new Promise((_, reject) => {
				init.signal?.addEventListener("abort", () => reject(new DOMException("This operation was aborted", "TimeoutError")), {
					once: true
				});
			});
		}
		if (mode.value === "empty") return new Response("{}", { status: 200 });
		if (mode.value === "html") return new Response("<!DOCTYPE html><title>UniFi</title>", { status: 200 });
		return new Response(JSON.stringify({ meta: { rc: "error", msg: "api.err.Doc" }, data: [] }), { status: mode.value });
	};
	fetch.calls = base.calls;
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS, timeoutMs: 400 });
	expect((await unifi.capabilities()).clients).toBe("legacy");
	return { unifi, mode };
}

/** What a failure looks like to a caller. */
const shape = (error) => ({ name: error?.name, code: error?.code, status: error?.status });

describe("the refusal of a none clients verdict", () => {
	test("names the verdict and the refresh, not the credentials, when the login worked", async () => {
		const staOn = { value: false };
		const fetch = mockFetch([
			{ path: /\/stat\/sta$/, body: envelope([]), match: () => staOn.value },
			{ path: /\/rest\/user$/, body: envelope([record(11)]) },
			...legacyRoutes({ devices: false, userRecords: false, sta: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		expect((await unifi.capabilities()).clients).toBe("none");
		staOn.value = true;
		const error = await unifi.clients.fixed.ip.set(mac(11), "192.0.2.71").catch((caught) => caught);
		expect(error).toMatchObject({ name: "CapabilityError", code: "CAPABILITY_UNAVAILABLE", capability: "clients" });
		expect(error.message).toMatch(/probe found the clients collection unusable/);
		expect(error.message).not.toMatch(/credentials|login/i);
		expect(error.hint ?? error.details?.hint).toMatch(/capabilities\(\{ refresh: true \}\)/);
		await unifi.slothlet.shutdown();
	});
});

describe("devices.ip.plan swallows only the refusal and a 404", () => {
	const FAILURES = [
		["500", 500, { name: "ApiError", status: 500 }],
		["403", 403, { name: "ApiError", status: 403 }],
		["401, answered again after the re-login", 401, { name: "ApiError", status: 401 }],
		["a timeout", "hang", { name: "TransportError" }]
	];
	for (const path of ["stat/sta", "rest/user"]) {
		for (const [label, value, expected] of FAILURES) {
			test(`${label} on ${path} rejects the plan as it did before the read moved`, async () => {
				const { unifi, mode } = await open();
				mode.value = value;
				mode.only = path;
				const error = await unifi.devices.ip.plan(RULES).then(
					() => null,
					(caught) => caught
				);
				expect(error).not.toBeNull();
				expect(shape(error)).toMatchObject(expected);
				expect(error.code).not.toBe("CAPABILITY_UNAVAILABLE");
				await unifi.slothlet.shutdown();
			});
		}
	}
});

describe("clientsKnown", () => {
	test("is absent when the client rows were read", async () => {
		const { unifi } = await open();
		expect(await unifi.devices.ip.plan(RULES)).not.toHaveProperty("clientsKnown");
		await unifi.slothlet.shutdown();
	});

	test("is false when stat/sta answers 404", async () => {
		const { unifi, mode } = await open();
		mode.value = 404;
		mode.only = "stat/sta";
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan).toMatchObject({ clientsKnown: false, fixedKnown: true });
		await unifi.slothlet.shutdown();
	});

	test("is false when the clients verdict is none, and the plan still sets the device's address", async () => {
		const staOn = { value: false };
		const fetch = mockFetch([
			{ path: /\/stat\/device$/, body: envelope([device(11, "R05 switch")]) },
			{ path: /\/rest\/user$/, body: envelope([record(11)]) },
			{ path: /\/stat\/sta$/, body: envelope([]), match: () => staOn.value },
			{ method: "PUT", path: /\/rest\/user\/[^/]+$/, body: envelope([]) },
			...legacyRoutes({ devices: false, userRecords: false, sta: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		expect((await unifi.capabilities()).clients).toBe("none");
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan).toMatchObject({ clientsKnown: false });
		expect(plan.entries.find((entry) => entry.mac === mac(11))).toMatchObject({ action: "set" });
		await unifi.slothlet.shutdown();
	});
});

describe("a clients body that is not a list", () => {
	test("a 200 with a {} body plans from the devices alone instead of throwing", async () => {
		const { unifi, mode } = await open();
		mode.value = "empty";
		mode.only = "stat/sta";
		const plan = await unifi.devices.ip.plan(RULES);
		expect(plan).toMatchObject({ clientsKnown: false });
		expect(plan.entries.find((entry) => entry.mac === mac(11))).toMatchObject({ action: "set", target: T(45) });
		await unifi.slothlet.shutdown();
	});

	test("a start page — a 200 whose text is not JSON — stops the plan (lib-unifi#63 step 7a S7-4)", async () => {
		const { unifi, mode } = await open();
		mode.value = "html";
		mode.only = "stat/sta";
		const error = await unifi.devices.ip.plan(RULES).catch((caught) => caught);
		// The lone ready stat/sta row rethrows its own not-JSON answer, so the plan never runs on a page: the design's named test
		// ("a start page on the client list stops devices.ip.plan"). A plan that kept going would hand out addresses that are in use.
		expect(error).toMatchObject({ name: "TransportError", code: "TRANSPORT_BODY_NOT_JSON" });
		expect(error.attempts.map((attempt) => attempt.outcome)).toEqual(["wrong-data"]);
		await unifi.slothlet.shutdown();
	});
});
