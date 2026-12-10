/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/clients-fixed-ip-lanes.test.vitest.mjs
 *	@Date: 2026-12-09T17:43:40-08:00 (1796867020)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T17:44:18-08:00 (1796867058)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Tests for `clients.fixed.ip.set` and its `via` option: the result names the lane and the write; the official lane has
 * no client reservation write, so `via: "official"` is a CapabilityError. Hand-written rows and documentation addresses only.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const MAC = "00:00:5e:00:53:41";
const RECORD_ID = "u9a2b3c4d5e64f7a8b9c0d41";
const RECORD = { path: /\/rest\/user$/, body: { meta: { rc: "ok" }, data: [{ _id: RECORD_ID, mac: MAC, name: "doc-client" }] } };
const OK_PUT = { method: "PUT", path: /\/rest\/user\/[^/]+$/, body: { meta: { rc: "ok" }, data: [] } };
const writeCalls = (fetch) => fetch.calls.filter((call) => call.method !== "GET" && !/\/auth\/login$|\/api\/login$/.test(call.pathname));

async function open(extra = []) {
	const fetch = mockFetch([RECORD, OK_PUT, ...extra, ...legacyRoutes({ userRecords: false })]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	return { unifi, fetch };
}

describe("clients.fixed.ip.set lanes", () => {
	test("the default write is the legacy rest/user reservation, and the result says so", async () => {
		const { unifi, fetch } = await open();
		expect(await unifi.clients.fixed.ip.set(MAC, "192.0.2.71")).toMatchObject({ ok: true, write: "client-reservation", lane: "legacy" });
		expect(writeCalls(fetch)).toHaveLength(1);
		expect(await unifi.clients.fixed.ip.set(MAC, "192.0.2.72", { dryRun: true })).toMatchObject({
			dryRun: true,
			write: "client-reservation",
			lane: "legacy"
		});
		expect(writeCalls(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("via: legacy is the explicit override and writes the same reservation", async () => {
		const { unifi, fetch } = await open();
		expect(await unifi.clients.fixed.ip.set(MAC, "192.0.2.73", { via: "legacy" })).toMatchObject({ ok: true, lane: "legacy" });
		expect(writeCalls(fetch)).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("via: official is unsupported (the Integration API has no client reservation write): CapabilityError, nothing sent", async () => {
		const { unifi, fetch } = await open();
		await expect(unifi.clients.fixed.ip.set(MAC, "192.0.2.74", { via: "official" })).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE"
		});
		await expect(unifi.clients.fixed.ip.set(MAC, "192.0.2.74", { via: "official", dryRun: true })).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE"
		});
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("an unknown via is VALIDATION_VIA and sends nothing", async () => {
		const { unifi, fetch } = await open();
		await expect(unifi.clients.fixed.ip.set(MAC, "192.0.2.75", { via: "both" })).rejects.toMatchObject({ code: "VALIDATION_VIA" });
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("the unsupported-controller fallback: an official-only controller has neither lane, and says so for the default as well", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
		await expect(unifi.clients.fixed.ip.set(MAC, "192.0.2.76")).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		await expect(unifi.clients.fixed.ip.set(MAC, "192.0.2.76", { via: "legacy" })).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE"
		});
		expect(writeCalls(fetch)).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});
