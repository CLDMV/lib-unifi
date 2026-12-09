/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/audit-15-fixed-ip-network-id.test.vitest.mjs
 *	@Date: 2026-12-09T08:48:41-08:00 (1796834921)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T08:54:51-08:00 (1796835291)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { isUnifiError } from "../src/lib/errors.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const MAC = "00:00:5e:00:53:21";
const NETWORK_ID = "n1a2b3c4d5e64f7a8b9c0d1e2f3a4b5c";
const RECORD_ID = "u9a2b3c4d5e64f7a8b9c0d1e2f3a4b5c";
const OLD_PAYLOAD = { fixed_ip: "192.0.2.71", use_fixedip: true };
const NEW_PAYLOAD = { fixed_ip: "192.0.2.71", use_fixedip: true, network_id: NETWORK_ID };

/** A hand-written rest/user record, with or without a network_id. */
const recordRoute = (withNetworkId) => ({
	path: /\/rest\/user$/,
	body: {
		meta: { rc: "ok" },
		data: [{ _id: RECORD_ID, mac: MAC, name: "doc-client", ...(withNetworkId ? { network_id: NETWORK_ID } : {}) }]
	}
});

const bodyOf = (call) => JSON.parse(call.body);
const putCalls = (fetch) => fetch.calls.filter((call) => call.method === "PUT");
/** A PUT route answering the given body/status for requests whose payload carries (or lacks) network_id. */
const putRoute = ({ withNetworkId, status = 200, body = { meta: { rc: "ok" }, data: [] } }) => ({
	method: "PUT",
	path: /\/rest\/user\/[^/]+$/,
	status,
	body,
	match: ({ init }) => "network_id" in JSON.parse(init.body) === withNetworkId
});
const REJECT_400 = { status: 400, body: { meta: { rc: "error", msg: "api.err.InvalidPayload" }, data: [] } };
const REJECT_RC = { status: 200, body: { meta: { rc: "error", msg: "api.err.NetworkMismatch" }, data: [] } };

async function open(routes, wrap = (fetch) => fetch) {
	const fetch = mockFetch([...routes, ...legacyRoutes()]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: wrap(fetch), credentials: LEGACY_CREDS });
	return { unifi, fetch };
}

describe("clients.fixed.ip.set: network_id on the legacy write (#15)", () => {
	test("a record with a network_id: the write carries it and reports the form", async () => {
		const { unifi, fetch } = await open([recordRoute(true), putRoute({ withNetworkId: true })]);
		const result = await unifi.clients.fixed.ip.set(MAC, "192.0.2.71");
		expect(result).toMatchObject({ ok: true, mac: MAC, ip: "192.0.2.71", id: RECORD_ID, payloadForm: "with-network-id" });
		expect(result).not.toHaveProperty("rejected");
		expect(putCalls(fetch)).toHaveLength(1);
		expect(bodyOf(putCalls(fetch)[0])).toEqual(NEW_PAYLOAD);
		await unifi.slothlet.shutdown();
	});

	test("a record with no network_id: the old payload goes out", async () => {
		const { unifi, fetch } = await open([recordRoute(false)]);
		const result = await unifi.clients.fixed.ip.set(MAC, "192.0.2.71");
		expect(result).toMatchObject({ ok: true, payloadForm: "without-network-id" });
		expect(putCalls(fetch)).toHaveLength(1);
		expect(bodyOf(putCalls(fetch)[0])).toEqual(OLD_PAYLOAD);
		await unifi.slothlet.shutdown();
	});

	test.each([
		["an error status", REJECT_400, { status: 400, controllerCode: "api.err.InvalidPayload" }],
		["a 2xx meta.rc error", REJECT_RC, { status: 200, controllerCode: "api.err.NetworkMismatch" }]
	])("network_id rejected by %s: one retry with the old payload, and the result says so", async (_name, rejection, rejected) => {
		const { unifi, fetch } = await open([
			recordRoute(true),
			putRoute({ withNetworkId: true, ...rejection }),
			putRoute({ withNetworkId: false })
		]);
		const result = await unifi.clients.fixed.ip.set(MAC, "192.0.2.71");
		expect(result).toMatchObject({ ok: true, id: RECORD_ID, payloadForm: "without-network-id" });
		// The rejected first attempt rides along as data, so the fallback is visible in the result.
		expect(result.rejected).toMatchObject({ form: "with-network-id", code: "API_ERROR", ...rejected });
		expect(JSON.stringify(result.rejected)).not.toContain(NETWORK_ID);
		const puts = putCalls(fetch);
		expect(puts).toHaveLength(2);
		expect(bodyOf(puts[0])).toEqual(NEW_PAYLOAD);
		expect(bodyOf(puts[1])).toEqual(OLD_PAYLOAD);
		await unifi.slothlet.shutdown();
	});

	test("both attempts rejected: a typed error names both, as data, with no request bodies", async () => {
		const { unifi, fetch } = await open([
			recordRoute(true),
			putRoute({ withNetworkId: true, ...REJECT_400 }),
			putRoute({ withNetworkId: false, ...REJECT_RC })
		]);
		const err = await unifi.clients.fixed.ip.set(MAC, "192.0.2.71").catch((e) => e);
		expect(isUnifiError(err, "FIXED_IP_WRITE_FAILED")).toBe(true);
		expect(err.name).toBe("FixedIpWriteError");
		expect(err.attempts).toHaveLength(2);
		expect(err.attempts[0]).toMatchObject({
			form: "with-network-id",
			code: "API_ERROR",
			status: 400,
			controllerCode: "api.err.InvalidPayload"
		});
		expect(err.attempts[1]).toMatchObject({
			form: "without-network-id",
			code: "API_ERROR",
			status: 200,
			controllerCode: "api.err.NetworkMismatch"
		});
		expect(putCalls(fetch)).toHaveLength(2);
		const rendered = JSON.stringify({ attempts: err.attempts, message: err.message });
		expect(rendered).not.toContain(NETWORK_ID);
		expect(rendered).not.toContain("doc-password");
		await unifi.slothlet.shutdown();
	});

	test("a record with no network_id that the controller rejects throws the plain ApiError (no second form to try)", async () => {
		const { unifi, fetch } = await open([recordRoute(false), putRoute({ withNetworkId: false, ...REJECT_400 })]);
		await expect(unifi.clients.fixed.ip.set(MAC, "192.0.2.71")).rejects.toMatchObject({ code: "API_ERROR", status: 400 });
		expect(putCalls(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("a transport error on the network_id write is rethrown, never retried", async () => {
		const failPut = (fetch) => {
			const wrapped = async (url, init = {}) => {
				if ((init.method ?? "GET").toUpperCase() === "PUT") {
					fetch.calls.push({ method: "PUT", url: String(url), body: init.body });
					throw new Error("socket hang up");
				}
				return fetch(url, init);
			};
			return wrapped;
		};
		const { unifi, fetch } = await open([recordRoute(true), putRoute({ withNetworkId: false })], failPut);
		await expect(unifi.clients.fixed.ip.set(MAC, "192.0.2.71")).rejects.toMatchObject({ code: "TRANSPORT_REQUEST_FAILED" });
		expect(putCalls(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("a transport error on the fallback write is rethrown as it is, not folded into the typed error", async () => {
		const failFallbackPut =
			(fetch) =>
			async (url, init = {}) => {
				if ((init.method ?? "GET").toUpperCase() === "PUT" && !("network_id" in JSON.parse(init.body))) {
					fetch.calls.push({ method: "PUT", url: String(url), body: init.body });
					throw new Error("socket hang up");
				}
				return fetch(url, init);
			};
		const { unifi, fetch } = await open([recordRoute(true), putRoute({ withNetworkId: true, ...REJECT_400 })], failFallbackPut);
		const err = await unifi.clients.fixed.ip.set(MAC, "192.0.2.71").catch((e) => e);
		expect(err).toMatchObject({ name: "TransportError", code: "TRANSPORT_REQUEST_FAILED" });
		expect(putCalls(fetch)).toHaveLength(2);
		await unifi.slothlet.shutdown();
	});

	test("dryRun returns the payload it would send first, and sends nothing", async () => {
		const { unifi, fetch } = await open([recordRoute(true)]);
		const plan = await unifi.clients.fixed.ip.set(MAC, "192.0.2.71", { dryRun: true });
		expect(plan).toMatchObject({ dryRun: true, mac: MAC, ip: "192.0.2.71", id: RECORD_ID, payloadForm: "with-network-id" });
		expect(plan.request.body).toEqual(NEW_PAYLOAD);
		expect(putCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("dryRun with no network_id on the record answers the old payload", async () => {
		const { unifi, fetch } = await open([recordRoute(false)]);
		const plan = await unifi.clients.fixed.ip.set(MAC, "192.0.2.71", { dryRun: true });
		expect(plan).toMatchObject({ dryRun: true, payloadForm: "without-network-id" });
		expect(plan.request.body).toEqual(OLD_PAYLOAD);
		expect(putCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});
