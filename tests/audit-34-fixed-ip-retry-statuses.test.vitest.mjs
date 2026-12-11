/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/audit-34-fixed-ip-retry-statuses.test.vitest.mjs
 *	@Date: 2026-12-09T22:00:00-08:00 (1796882400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T22:00:00-08:00 (1796882400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

// #34: the fixed-IP write falls back to the old payload only when the controller clearly refused the body (a 400,
// or a 2xx whose envelope says error). After any answer where the first write may have landed, no second PUT goes out.
const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const MAC = "00:00:5e:00:53:31";
const NETWORK_ID = "n1a2b3c4d5e64f7a8b9c0d1e2f3a4b5c";
const RECORD_ID = "u9a2b3c4d5e64f7a8b9c0d1e2f3a4b5c";
const OLD_PAYLOAD = { fixed_ip: "192.0.2.81", use_fixedip: true };
const NEW_PAYLOAD = { ...OLD_PAYLOAD, network_id: NETWORK_ID };

const record = { _id: RECORD_ID, mac: MAC, name: "doc-client", network_id: NETWORK_ID };
const recordRoute = { path: /\/rest\/user$/, body: { meta: { rc: "ok" }, data: [record] } };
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

async function open(routes, wrap = (fetch) => fetch, extra = {}) {
	const fetch = mockFetch([...routes, ...legacyRoutes()]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: wrap(fetch), credentials: LEGACY_CREDS, ...extra });
	return { unifi, fetch };
}

describe("fixed-IP write: which first answers fall back (#34)", () => {
	test("400: a second PUT without network_id, and the rejected first attempt rides along", async () => {
		const { unifi, fetch } = await open([
			recordRoute,
			putRoute({ withNetworkId: true, status: 400, body: errorBody("api.err.InvalidPayload") }),
			putRoute({ withNetworkId: false })
		]);
		const result = await unifi.clients.fixed.ip.set(MAC, "192.0.2.81");
		expect(result).toMatchObject({ ok: true, payloadForm: "without-network-id", rejected: { form: "with-network-id", status: 400 } });
		const puts = putCalls(fetch);
		expect(puts).toHaveLength(2);
		expect(bodyOf(puts[0])).toEqual(NEW_PAYLOAD);
		expect(bodyOf(puts[1])).toEqual(OLD_PAYLOAD);
		await unifi.slothlet.shutdown();
	});

	test("a 2xx whose envelope says error is a clear refusal of the body: the fallback still goes out", async () => {
		const { unifi, fetch } = await open([
			recordRoute,
			putRoute({ withNetworkId: true, status: 200, body: errorBody("api.err.NetworkMismatch") }),
			putRoute({ withNetworkId: false })
		]);
		const result = await unifi.clients.fixed.ip.set(MAC, "192.0.2.81");
		expect(result).toMatchObject({ ok: true, payloadForm: "without-network-id", rejected: { status: 200 } });
		expect(putCalls(fetch)).toHaveLength(2);
		await unifi.slothlet.shutdown();
	});

	// 404 and 405 name the route (or the record), which is the same for both payloads: a second PUT cannot do better,
	// so the first answer is surfaced as it is.
	test.each([403, 404, 405, 409, 422, 429, 500, 502, 503])(
		"%i: exactly one PUT, and the controller's error is surfaced unchanged",
		async (status) => {
			const { unifi, fetch } = await open([
				recordRoute,
				putRoute({ withNetworkId: true, status, body: errorBody("api.err.Doc") }),
				putRoute({ withNetworkId: false })
			]);
			const err = await unifi.clients.fixed.ip.set(MAC, "192.0.2.81").catch((e) => e);
			expect(err).toMatchObject({ name: "ApiError", code: "API_ERROR", status, controllerCode: "api.err.Doc" });
			const puts = putCalls(fetch);
			expect(puts).toHaveLength(1);
			expect(bodyOf(puts[0])).toEqual(NEW_PAYLOAD);
			await unifi.slothlet.shutdown();
		}
	);

	// A 401 is the transport's own session handling: it logs in again and replays the same request. The old payload
	// never goes out, and the error is surfaced as it is when the replay is refused too.
	test("401: the transport replays the same body after a re-login; the old payload is never sent", async () => {
		const { unifi, fetch } = await open([
			recordRoute,
			putRoute({ withNetworkId: true, status: 401, body: errorBody("api.err.LoginRequired") }),
			putRoute({ withNetworkId: false })
		]);
		await expect(unifi.clients.fixed.ip.set(MAC, "192.0.2.81")).rejects.toMatchObject({ code: "API_ERROR", status: 401 });
		const puts = putCalls(fetch);
		expect(puts).toHaveLength(2);
		expect(puts.map(bodyOf).every((body) => "network_id" in body)).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("a network error on the first PUT: exactly one PUT, the transport error surfaced", async () => {
		const failPut =
			(fetch) =>
			async (url, init = {}) => {
				if ((init.method ?? "GET").toUpperCase() === "PUT") {
					fetch.calls.push({ method: "PUT", url: String(url), body: init.body });
					throw new Error("socket hang up");
				}
				return fetch(url, init);
			};
		const { unifi, fetch } = await open([recordRoute, putRoute({ withNetworkId: false })], failPut);
		await expect(unifi.clients.fixed.ip.set(MAC, "192.0.2.81")).rejects.toMatchObject({ code: "TRANSPORT_REQUEST_FAILED" });
		expect(putCalls(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("a timeout on the first PUT: exactly one PUT, the transport error surfaced", async () => {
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
		const { unifi, fetch } = await open([recordRoute, putRoute({ withNetworkId: false })], hangPut, { timeoutMs: 50 });
		await expect(unifi.clients.fixed.ip.set(MAC, "192.0.2.81")).rejects.toMatchObject({ code: "TRANSPORT_REQUEST_FAILED" });
		expect(putCalls(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("a 400 first, then a 500 on the fallback: both attempts are named in the typed error, two PUTs", async () => {
		const { unifi, fetch } = await open([
			recordRoute,
			putRoute({ withNetworkId: true, status: 400, body: errorBody("api.err.InvalidPayload") }),
			putRoute({ withNetworkId: false, status: 500, body: errorBody("api.err.Doc") })
		]);
		const err = await unifi.clients.fixed.ip.set(MAC, "192.0.2.81").catch((e) => e);
		expect(err).toMatchObject({ code: "FIXED_IP_WRITE_FAILED" });
		expect(err.attempts.map((a) => a.status)).toEqual([400, 500]);
		expect(putCalls(fetch)).toHaveLength(2);
		expect(err.message).toContain("so whether it was applied is unknown");
		expect(err.message).toContain("re-read the client record before trying again");
		expect(err.message).toContain("(400)");
		expect(err.message).toContain("answered 500");
		expect(err.message).not.toContain("both with and without network_id");
		await unifi.slothlet.shutdown();
	});

	test("a 400 first, then a 400 on the fallback: the plain 'rejected both' wording stays", async () => {
		const { unifi, fetch } = await open([
			recordRoute,
			putRoute({ withNetworkId: true, status: 400, body: errorBody("api.err.InvalidPayload") }),
			putRoute({ withNetworkId: false, status: 400, body: errorBody("api.err.InvalidPayload") })
		]);
		const err = await unifi.clients.fixed.ip.set(MAC, "192.0.2.81").catch((e) => e);
		expect(err).toMatchObject({ code: "FIXED_IP_WRITE_FAILED" });
		expect(err.message).toContain("rejected the fixed-IP write");
		expect(err.message).toContain("both with and without network_id");
		expect(err.message).not.toContain("unknown");
		expect(putCalls(fetch)).toHaveLength(2);
		await unifi.slothlet.shutdown();
	});
});

describe("devices.ip.apply carries the same rule (#34)", () => {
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
			recordRoute,
			{ path: /\/stat\/sta$/, body: { meta: { rc: "ok" }, data: [] } },
			...put,
			...legacyRoutes({ devices: false, userRecords: false, sta: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		return { unifi, fetch };
	}

	test("a 500 on the first write: one PUT, the entry errors with the controller's own error and no fallback", async () => {
		const { unifi, fetch } = await openDevices([
			putRoute({ withNetworkId: true, status: 500, body: errorBody("api.err.Doc") }),
			putRoute({ withNetworkId: false })
		]);
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES));
		expect(result.results[0]).toMatchObject({ status: "error", error: { code: "API_ERROR", status: 500 } });
		expect(result.results[0]).not.toHaveProperty("rejected");
		expect(putCalls(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("a 400 on the first write: the fallback goes out and the entry is applied", async () => {
		const { unifi, fetch } = await openDevices([
			putRoute({ withNetworkId: true, status: 400, body: errorBody("api.err.InvalidPayload") }),
			putRoute({ withNetworkId: false })
		]);
		const result = await unifi.devices.ip.apply(await unifi.devices.ip.plan(RULES));
		expect(result.results[0]).toMatchObject({ status: "applied", payloadForm: "without-network-id", rejected: { status: 400 } });
		expect(putCalls(fetch)).toHaveLength(2);
		await unifi.slothlet.shutdown();
	});
});
