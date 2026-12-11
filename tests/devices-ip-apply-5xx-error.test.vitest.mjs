/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/devices-ip-apply-5xx-error.test.vitest.mjs
 *	@Date: 2026-12-10T09:00:00-08:00 (1796922000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-10T09:00:00-08:00 (1796922000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview `devices.ip.apply` reports a write that answers 5xx as `error`, not `failed` or `unknown` (CLDMV/lib-unifi#41, follow-up to #34): a 5xx does not say
 * whether the controller saved the change. It holds on the first request and on the fallback after a 400, in both write modes, and a 4xx stays `failed`.
 * The run halts on an `error` entry unless `continueOnError` is true, like a `failed` one. Hand-written rows, documentation MACs (RFC 7042) and
 * documentation addresses (RFC 5737) only.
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
const NETWORK_ID = "n1a2b3c4d5e64f7a8b9c0d1e2f3a4b5c";
const NETWORK = { type: "static", netmask: "255.255.255.0", gateway: T(1), dns1: T(2), bonding_enabled: false };

const idOf = (n) => `b1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`;
const device = (n) => ({
	_id: idOf(n),
	mac: mac(n),
	ip: T(200 + n),
	name: `R0${n} doc ap`,
	type: "uap",
	model: "U7PG2",
	adopted: true,
	config_network: { ...NETWORK, ip: T(200 + n) }
});
const record = (n, extra = {}) => ({ _id: idOf(n), mac: mac(n), name: `doc-client-${n}`, ...extra });

const ok = { meta: { rc: "ok" }, data: [] };
const errorBody = { meta: { rc: "error", msg: "api.err.Doc" }, data: [] };
const putCalls = (fetch) => fetch.calls.filter((call) => call.method === "PUT");
const bodyOf = (call) => JSON.parse(call.body);
const resultOf = (result, n) => result.results.find((entry) => entry.mac === mac(n));

/** Every 5xx that arrives with a numeric HTTP status. */
const CODES = [500, 501, 502, 503, 504, 599];

const MODES = {
	"client-reservation": { options: {}, path: /\/rest\/user\/[^/]+$/ },
	"device-config": { options: { write: "device-config" }, path: /\/rest\/device\/[^/]+$/ }
};

/** A PUT route for the entry `n` that answers `status`; `form` (true: the network_id payload, false: the plain one) narrows it to one payload form. */
const putFor = (mode, n, status, form) => ({
	method: "PUT",
	path: MODES[mode].path,
	status,
	body: status === 200 ? ok : errorBody,
	match: ({ url, init }) => url.pathname.endsWith(idOf(n)) && (form === undefined || "network_id" in JSON.parse(init.body) === form)
});
const OK_PUT = (mode) => ({ method: "PUT", path: MODES[mode].path, body: ok });

/** Two adopted APs (R01, R02), each with a static, complete config_network and a rest/user record. */
async function open({ put, records = [record(1), record(2)], wrap = (fetch) => fetch }) {
	const fetch = mockFetch([
		{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: [device(1), device(2)] } },
		{ path: /\/rest\/user$/, body: { meta: { rc: "ok" }, data: records } },
		{ path: /\/stat\/sta$/, body: { meta: { rc: "ok" }, data: [] } },
		...put,
		...legacyRoutes({ devices: false, userRecords: false, sta: false })
	]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: wrap(fetch), credentials: LEGACY_CREDS });
	return { unifi, fetch };
}

describe.each(Object.keys(MODES))("devices.ip.apply (%s): a 5xx on the write is an error", (mode) => {
	const apply = (unifi, extra = {}) =>
		unifi.devices.ip.plan(RULES).then((plan) => unifi.devices.ip.apply(plan, { ...MODES[mode].options, batchSize: 1, ...extra }));

	test.each(CODES)(
		"a %i on the first entry: error with the error, and the run halts (the second entry is not attempted)",
		async (status) => {
			const { unifi, fetch } = await open({ put: [putFor(mode, 1, status), OK_PUT(mode)] });
			const result = await apply(unifi);
			expect(result).toMatchObject({ ok: false, applied: 0, failed: 0, unknown: 0, error: 1, notAttempted: 1 });
			expect(resultOf(result, 1)).toMatchObject({ status: "error", error: { code: "API_ERROR", status } });
			expect(resultOf(result, 2)).toMatchObject({ status: "not-attempted", reason: "halted" });
			expect(putCalls(fetch)).toHaveLength(1);
			await unifi.slothlet.shutdown();
		}
	);

	test.each(CODES)("a %i with continueOnError: the entry is an error and the next one is still written", async (status) => {
		const { unifi, fetch } = await open({ put: [putFor(mode, 1, status), OK_PUT(mode)] });
		const result = await apply(unifi, { continueOnError: true });
		expect(result).toMatchObject({ ok: false, applied: 1, failed: 0, unknown: 0, error: 1, notAttempted: 0 });
		expect(resultOf(result, 1)).toMatchObject({ status: "error", error: { status } });
		expect(resultOf(result, 2)).toMatchObject({ status: "applied" });
		expect(putCalls(fetch)).toHaveLength(2);
		await unifi.slothlet.shutdown();
	});

	test("the 5xx entry is never retried and the request is the one dev sent", async () => {
		const { unifi, fetch } = await open({ put: [putFor(mode, 1, 500), OK_PUT(mode)] });
		await apply(unifi, { continueOnError: true });
		const puts = putCalls(fetch).filter((call) => call.pathname.endsWith(idOf(1)));
		expect(puts).toHaveLength(1);
		expect(bodyOf(puts[0])).toEqual(
			mode === "device-config" ? { config_network: { ...NETWORK, ip: T(41) } } : { fixed_ip: T(41), use_fixedip: true }
		);
		await unifi.slothlet.shutdown();
	});

	test.each([403, 422])("a %i stays failed, and the run halts", async (status) => {
		const { unifi } = await open({ put: [putFor(mode, 1, status), OK_PUT(mode)] });
		const result = await apply(unifi);
		expect(result).toMatchObject({ ok: false, applied: 0, failed: 1, unknown: 0, error: 0, notAttempted: 1 });
		expect(resultOf(result, 1)).toMatchObject({ status: "failed", error: { code: "API_ERROR", status } });
		await unifi.slothlet.shutdown();
	});

	test("a 4xx with continueOnError stays failed and the next entry is written", async () => {
		const { unifi } = await open({ put: [putFor(mode, 1, 422), OK_PUT(mode)] });
		const result = await apply(unifi, { continueOnError: true });
		expect(result).toMatchObject({ applied: 1, failed: 1, unknown: 0, error: 0 });
		await unifi.slothlet.shutdown();
	});

	test("a network error stays unknown (unchanged)", async () => {
		const failPut =
			(fetch) =>
			async (url, init = {}) => {
				if ((init.method ?? "GET").toUpperCase() === "PUT" && String(url).endsWith(idOf(1))) {
					fetch.calls.push({ method: "PUT", url: String(url), pathname: new URL(url).pathname, body: init.body });
					throw new Error("socket hang up");
				}
				return fetch(url, init);
			};
		const { unifi } = await open({ put: [OK_PUT(mode)], wrap: failPut });
		const result = await apply(unifi, { continueOnError: true });
		expect(result).toMatchObject({ applied: 1, failed: 0, unknown: 1, error: 0 });
		expect(resultOf(result, 1)).toMatchObject({ status: "unknown", error: { code: "TRANSPORT_REQUEST_FAILED" } });
		expect(resultOf(result, 2)).toMatchObject({ status: "applied" });
		await unifi.slothlet.shutdown();
	});

	test("a dry run sends no write, whatever the controller would answer", async () => {
		const { unifi, fetch } = await open({ put: [putFor(mode, 1, 500), OK_PUT(mode)] });
		const result = await apply(unifi, { dryRun: true });
		expect(result).toMatchObject({ dryRun: true });
		expect(putCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});

describe("devices.ip.apply (client-reservation): a 5xx on the fallback after a 400 is an error", () => {
	const withNetwork = [record(1, { network_id: NETWORK_ID }), record(2)];
	const apply = (unifi, extra = {}) =>
		unifi.devices.ip.plan(RULES).then((plan) => unifi.devices.ip.apply(plan, { batchSize: 1, ...extra }));
	const refuse = { ...putFor("client-reservation", 1, 400, true) };

	test.each(CODES)("a 400, then a %i on the plain form: error, both attempts named, two PUTs, and the run halts", async (status) => {
		const { unifi, fetch } = await open({
			records: withNetwork,
			put: [refuse, putFor("client-reservation", 1, status, false), OK_PUT("client-reservation")]
		});
		const result = await apply(unifi);
		expect(result).toMatchObject({ ok: false, applied: 0, failed: 0, unknown: 0, error: 1, notAttempted: 1 });
		const entry = resultOf(result, 1);
		expect(entry).toMatchObject({ status: "error", error: { code: "FIXED_IP_WRITE_FAILED" } });
		expect(entry.error.attempts.map((attempt) => attempt.status)).toEqual([400, status]);
		expect(resultOf(result, 2)).toMatchObject({ status: "not-attempted", reason: "halted" });
		const puts = putCalls(fetch);
		expect(puts).toHaveLength(2);
		expect("network_id" in bodyOf(puts[0])).toBe(true);
		expect("network_id" in bodyOf(puts[1])).toBe(false);
		await unifi.slothlet.shutdown();
	});

	test("a 400, then a 500 on the plain form, with continueOnError: error, and the next entry is written", async () => {
		const { unifi } = await open({
			records: withNetwork,
			put: [refuse, putFor("client-reservation", 1, 500, false), OK_PUT("client-reservation")]
		});
		const result = await apply(unifi, { continueOnError: true });
		expect(result).toMatchObject({ applied: 1, failed: 0, unknown: 0, error: 1, notAttempted: 0 });
		expect(resultOf(result, 1)).toMatchObject({ status: "error", error: { code: "FIXED_IP_WRITE_FAILED" } });
		await unifi.slothlet.shutdown();
	});

	test("a 400, then a 400 on the plain form stays failed", async () => {
		const { unifi } = await open({
			records: withNetwork,
			put: [refuse, putFor("client-reservation", 1, 400, false), OK_PUT("client-reservation")]
		});
		const result = await apply(unifi, { continueOnError: true });
		expect(result).toMatchObject({ applied: 1, failed: 1, unknown: 0, error: 0 });
		expect(resultOf(result, 1)).toMatchObject({ status: "failed", error: { code: "FIXED_IP_WRITE_FAILED" } });
		await unifi.slothlet.shutdown();
	});

	test("a 400, then a 422 on the plain form stays failed", async () => {
		const { unifi } = await open({
			records: withNetwork,
			put: [refuse, putFor("client-reservation", 1, 422, false), OK_PUT("client-reservation")]
		});
		const result = await apply(unifi, { continueOnError: true });
		expect(resultOf(result, 1)).toMatchObject({ status: "failed" });
		await unifi.slothlet.shutdown();
	});
});
