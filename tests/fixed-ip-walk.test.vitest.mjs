/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/fixed-ip-walk.test.vitest.mjs
 *	@Date: 2026-12-10T02:53:56-08:00 (1796900036)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T02:53:56-08:00 (1796900036)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The fixed-IP write on the shared walk (lib-unifi#33 stage 10, #34). The behaviour is #34's, unchanged: the `network_id`
 * form falls back to the plain form only after a refusal (a 400, or a 2xx error envelope that is not a session or permission code); every
 * other answer surfaces after one PUT. What the walk adds is the report: the row and the attempts on the result, `writeState` on the errors,
 * the operation in the capabilities report, and `devices.ip.apply` pinned to the row.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { FIXED_IP_FORMS } from "../src/lib/normalize/fixed-ip.mjs";
import { ROWS } from "../src/lib/rows/table.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const MAC = "00:00:5e:00:53:41";
const NETWORK_ID = "n1a2b3c4d5e64f7a8b9c0d1e2f3a4b5c";
const RECORD_ID = "u9a2b3c4d5e64f7a8b9c0d1e2f3a4b5c";
const ROW = "clients.fixed.ip.set@legacy:rest-user-id";
const OLD_PAYLOAD = { fixed_ip: "192.0.2.91", use_fixedip: true };
const NEW_PAYLOAD = { ...OLD_PAYLOAD, network_id: NETWORK_ID };

const recordRoute = (withNetworkId = true) => ({
	path: /\/rest\/user$/,
	body: {
		meta: { rc: "ok" },
		data: [{ _id: RECORD_ID, mac: MAC, name: "doc-client", ...(withNetworkId ? { network_id: NETWORK_ID } : {}) }]
	}
});
const bodyOf = (call) => JSON.parse(call.body);
const putCalls = (fetch) => fetch.calls.filter((call) => call.method === "PUT");
const errorBody = (msg) => ({ meta: { rc: "error", msg }, data: [] });
const putRoute = ({ withNetworkId, status = 200, body = { meta: { rc: "ok" }, data: [] } }) => ({
	method: "PUT",
	path: /\/rest\/user\/[^/]+$/,
	status,
	body,
	match: ({ init }) => "network_id" in JSON.parse(init.body) === withNetworkId
});

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

async function open(routes, wrap = (fetch) => fetch, extra = {}) {
	const fetch = mockFetch([...routes, ...legacyRoutes()]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: wrap(fetch), credentials: LEGACY_CREDS, ...extra });
	return { unifi, fetch };
}

describe("the result and the report name the row", () => {
	test("a write that answered on the first form reports the row and one attempt", async () => {
		const { unifi } = await open([recordRoute(), putRoute({ withNetworkId: true })]);
		const result = await unifi.clients.fixed.ip.set(MAC, "192.0.2.91");
		expect(result).toMatchObject({ ok: true, payloadForm: "with-network-id", row: { id: ROW } });
		expect(result.attempts).toHaveLength(1);
		expect(result.attempts[0]).toMatchObject({
			row: ROW,
			method: "PUT",
			path: "api/s/{site}/rest/user/{id}",
			form: "with-network-id",
			outcome: "answered"
		});
		await unifi.slothlet.shutdown();
	});

	test("a fallback reports both forms, in order, as attempts of the one row", async () => {
		const { unifi } = await open([
			recordRoute(),
			putRoute({ withNetworkId: true, status: 400, body: errorBody("api.err.InvalidPayload") }),
			putRoute({ withNetworkId: false })
		]);
		const result = await unifi.clients.fixed.ip.set(MAC, "192.0.2.91");
		expect(result.attempts.map((a) => [a.row, a.form, a.outcome, a.status])).toEqual([
			[ROW, "with-network-id", "refused", 400],
			[ROW, "without-network-id", "answered", 200]
		]);
		expect(result.row.id).toBe(ROW);
		await unifi.slothlet.shutdown();
	});

	test("the operations report says the operation went through the walk", async () => {
		const { unifi } = await open([recordRoute(), putRoute({ withNetworkId: true })]);
		await unifi.clients.fixed.ip.set(MAC, "192.0.2.91");
		const operation = (await unifi.capabilities()).operations["clients.fixed.ip.set"];
		expect(operation).toMatchObject({ status: "answered", row: ROW });
		expect(operation.planned.order).toEqual([ROW]);
		expect(operation.skipped).toContainEqual({
			row: "clients.fixed.ip.set@legacy:v2-client-patch",
			why: "not-ready",
			blockedBy: expect.any(String)
		});
		await unifi.slothlet.shutdown();
	});

	test("a dry run sends nothing and names the row it would use", async () => {
		const { unifi, fetch } = await open([recordRoute()]);
		const plan = await unifi.clients.fixed.ip.set(MAC, "192.0.2.91", { dryRun: true });
		expect(plan).toMatchObject({ dryRun: true, payloadForm: "with-network-id", row: { id: ROW }, candidates: [ROW] });
		expect(plan.request.body).toEqual(NEW_PAYLOAD);
		expect(putCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});

describe("the table row and the body builder agree", () => {
	test("the row's forms are the forms the handler builds, in the same order", () => {
		expect(ROWS.find((row) => row.id === ROW).forms).toEqual([...FIXED_IP_FORMS]);
	});
});

describe("the refusal rule is the walk's, and #34's", () => {
	// A permission or session code is the controller judging the caller, not refusing the body: the old payload would meet the same answer.
	test.each([
		["a 2xx envelope", "api.err.NoPermission", 200],
		["a 2xx envelope", "api.err.LoginRequired", 200],
		["a 400", "api.err.NoPermission", 400],
		["a 2xx envelope", "api.err.NoSiteContext", 200]
	])("%s carrying %s stops after one PUT", async (_label, msg, status) => {
		const { unifi, fetch } = await open([
			recordRoute(),
			putRoute({ withNetworkId: true, status, body: errorBody(msg) }),
			putRoute({ withNetworkId: false })
		]);
		const err = await unifi.clients.fixed.ip.set(MAC, "192.0.2.91").catch((e) => e);
		expect(err).toMatchObject({ name: "ApiError", controllerCode: msg, writeState: "not-applied" });
		expect(putCalls(fetch).filter((c) => !("network_id" in bodyOf(c)))).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("a later write starts with network_id again after a fallback (the row is cached, not the form)", async () => {
		const { unifi, fetch } = await open([
			recordRoute(),
			putRoute({ withNetworkId: true, status: 400, body: errorBody("api.err.InvalidPayload") }),
			putRoute({ withNetworkId: false })
		]);
		await unifi.clients.fixed.ip.set(MAC, "192.0.2.91");
		await unifi.clients.fixed.ip.set(MAC, "192.0.2.91");
		expect(putCalls(fetch).map((c) => "network_id" in bodyOf(c))).toEqual([true, false, true, false]);
		await unifi.slothlet.shutdown();
	});

	test("a record with no network_id sends one form only, even when the controller refuses it", async () => {
		const { unifi, fetch } = await open([
			recordRoute(false),
			putRoute({ withNetworkId: false, status: 400, body: errorBody("api.err.InvalidPayload") }),
			putRoute({ withNetworkId: true })
		]);
		const err = await unifi.clients.fixed.ip.set(MAC, "192.0.2.91").catch((e) => e);
		expect(err).toMatchObject({ name: "ApiError", status: 400, writeState: "not-applied" });
		expect(err.attempts.map((a) => a.form)).toEqual(["without-network-id"]);
		expect(putCalls(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});
});

describe("writeState on the errors", () => {
	test.each([
		[403, "not-applied"],
		[404, "not-applied"],
		[409, "not-applied"],
		[500, "unknown"],
		[503, "unknown"]
	])("%i on the first PUT: writeState %s, one attempt on the error", async (status, writeState) => {
		const { unifi } = await open([recordRoute(), putRoute({ withNetworkId: true, status, body: errorBody("api.err.Doc") })]);
		const err = await unifi.clients.fixed.ip.set(MAC, "192.0.2.91").catch((e) => e);
		expect(err).toMatchObject({ name: "ApiError", status, writeState });
		expect(err.attempts).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("a timeout leaves the write state unknown", async () => {
		const hangPut =
			(fetch) =>
			async (url, init = {}) => {
				if ((init.method ?? "GET").toUpperCase() === "PUT") {
					fetch.calls.push({ method: "PUT", url: String(url), body: init.body });
					return new Promise((_resolve, reject) => {
						init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
					});
				}
				return fetch(url, init);
			};
		const { unifi, fetch } = await open([recordRoute(), putRoute({ withNetworkId: false })], hangPut, { timeoutMs: 50 });
		const err = await unifi.clients.fixed.ip.set(MAC, "192.0.2.91").catch((e) => e);
		expect(err).toMatchObject({ code: "TRANSPORT_REQUEST_FAILED", writeState: "unknown" });
		expect(putCalls(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("two refused forms: the typed error says nothing was applied", async () => {
		const { unifi } = await open([
			recordRoute(),
			putRoute({ withNetworkId: true, status: 400, body: errorBody("api.err.InvalidPayload") }),
			putRoute({ withNetworkId: false, status: 400, body: errorBody("api.err.InvalidPayload") })
		]);
		const err = await unifi.clients.fixed.ip.set(MAC, "192.0.2.91").catch((e) => e);
		expect(err).toMatchObject({ code: "FIXED_IP_WRITE_FAILED", writeState: "not-applied" });
		expect(err.attempts.map((a) => [a.form, a.status])).toEqual([
			["with-network-id", 400],
			["without-network-id", 400]
		]);
		await unifi.slothlet.shutdown();
	});

	test("a refusal then a 5xx: the typed error says the state is unknown", async () => {
		const { unifi } = await open([
			recordRoute(),
			putRoute({ withNetworkId: true, status: 400, body: errorBody("api.err.InvalidPayload") }),
			putRoute({ withNetworkId: false, status: 502, body: errorBody("api.err.Doc") })
		]);
		const err = await unifi.clients.fixed.ip.set(MAC, "192.0.2.91").catch((e) => e);
		expect(err).toMatchObject({ code: "FIXED_IP_WRITE_FAILED", writeState: "unknown" });
		await unifi.slothlet.shutdown();
	});

	test.each([
		["a 2xx NoPermission envelope", 200, "api.err.NoPermission"],
		["a 400 LoginRequired", 400, "api.err.LoginRequired"],
		["a 2xx NoSiteContext envelope", 200, "api.err.NoSiteContext"]
	])("a refusal then %s on the plain form keeps the 'rejected both' wording and says nothing was applied", async (_label, status, msg) => {
		const { unifi, fetch } = await open([
			recordRoute(),
			putRoute({ withNetworkId: true, status: 400, body: errorBody("api.err.InvalidPayload") }),
			putRoute({ withNetworkId: false, status, body: errorBody(msg) })
		]);
		const err = await unifi.clients.fixed.ip.set(MAC, "192.0.2.91").catch((e) => e);
		expect(err).toMatchObject({ code: "FIXED_IP_WRITE_FAILED", writeState: "not-applied" });
		expect(err.message).toContain("both with and without network_id");
		expect(err.message).not.toContain("unknown");
		expect(putCalls(fetch)).toHaveLength(2);
		await unifi.slothlet.shutdown();
	});

	test("a refusal then a 404 on the plain form keeps the 'unknown' wording of #34", async () => {
		const { unifi, fetch } = await open([
			recordRoute(),
			putRoute({ withNetworkId: true, status: 400, body: errorBody("api.err.InvalidPayload") }),
			putRoute({ withNetworkId: false, status: 404, body: errorBody("api.err.Doc") })
		]);
		const err = await unifi.clients.fixed.ip.set(MAC, "192.0.2.91").catch((e) => e);
		expect(err).toMatchObject({ code: "FIXED_IP_WRITE_FAILED" });
		expect(err.message).toContain("whether it was applied is unknown");
		expect(err.writeState).toBe("not-applied");
		expect(putCalls(fetch)).toHaveLength(2);
		await unifi.slothlet.shutdown();
	});
});

describe("devices.ip.apply is pinned to the row", () => {
	const RULES = {
		sections: [
			{ id: "room", pattern: "\\bR(?<n>\\d{2})\\b", flags: "i", second: "n", ip: { third: 100, fourth: "second", fourthOffset: 40 } }
		],
		ip: { prefix: "198.51" }
	};
	const deviceRow = {
		_id: "b1a2b3c4d5e6f7a8b9c0d1aa",
		mac: MAC,
		ip: "192.0.2.49",
		name: "R05 doc",
		type: "uap",
		model: "U7PG2",
		adopted: true
	};

	async function openDevices(put) {
		const fetch = mockFetch([
			{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: [deviceRow] } },
			recordRoute(),
			{ path: /\/stat\/sta$/, body: { meta: { rc: "ok" }, data: [] } },
			...put,
			...legacyRoutes({ devices: false, userRecords: false, sta: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		return { unifi, fetch };
	}

	test("an applied entry is recorded on the row, and the fallback stays inside it", async () => {
		const { unifi, fetch } = await openDevices([
			putRoute({ withNetworkId: true, status: 400, body: errorBody("api.err.InvalidPayload") }),
			putRoute({ withNetworkId: false })
		]);
		const plan = await unifi.devices.ip.plan(RULES);
		const result = await unifi.devices.ip.apply(plan);
		expect(result.results[0]).toMatchObject({ status: "applied", payloadForm: "without-network-id" });
		expect(putCalls(fetch)).toHaveLength(2);
		const operation = (await unifi.capabilities()).operations["clients.fixed.ip.set"];
		expect(operation).toMatchObject({ status: "answered", row: ROW, reason: "pinned" });
		await unifi.slothlet.shutdown();
	});

	test("an apply after a set still reports the pinned row, not the cached one", async () => {
		const { unifi } = await openDevices([putRoute({ withNetworkId: true })]);
		await unifi.clients.fixed.ip.set(MAC, "192.0.2.91");
		await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES));
		const operation = (await unifi.capabilities()).operations["clients.fixed.ip.set"];
		expect(operation).toMatchObject({ status: "answered", row: ROW, reason: "pinned" });
		await unifi.slothlet.shutdown();
	});

	test("a 404 fails the entry after one PUT and never moves to another route", async () => {
		const { unifi, fetch } = await openDevices([
			putRoute({ withNetworkId: true, status: 404, body: errorBody("api.err.Doc") }),
			putRoute({ withNetworkId: false })
		]);
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES));
		expect(result.results[0]).toMatchObject({ status: "failed", error: { code: "API_ERROR", status: 404 } });
		expect(putCalls(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("a dry run sends no PUT and names the row in each request", async () => {
		const { unifi, fetch } = await openDevices([putRoute({ withNetworkId: true })]);
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES), { dryRun: true });
		expect(result.requests[0]).toMatchObject({ dryRun: true, row: { id: ROW, reason: "pinned" } });
		expect(putCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});
