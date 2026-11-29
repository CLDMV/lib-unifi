/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/hotspot.test.vitest.mjs
 *	@Date: 2026-11-28T08:20:00-08:00 (1795882800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T09:56:15-08:00 (1795888575)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { officialRoutes, mockFetch, CONTROLLER, OFFICIAL_ROOT, SITE_ID, VOUCHER_ID } from "./helpers/routes.mjs";

const sitePath = `${OFFICIAL_ROOT}/sites/${SITE_ID}`;
const API_KEY = { apiKey: "doc-api-key" };

describe("hotspot.vouchers.delete", () => {
	test("a falsy id is refused before anything is sent — no delete-all through a missing lookup", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		await unifi.capabilities();
		const before = fetch.calls.length;
		for (const id of ["", null, undefined]) {
			await expect(unifi.hotspot.vouchers.delete(id, { dryRun: true }), `delete(${JSON.stringify(id)})`).rejects.toMatchObject({
				code: "VALIDATION_ID_REQUIRED"
			});
		}
		// Zero calls beyond the probe: nothing was sent, not even in a dry run's
		// shadow (a dry run sends nothing anyway — the refusal happens first).
		expect(fetch.calls.length).toBe(before);
		await unifi.slothlet.shutdown();
	});

	test("a real id still deletes exactly that voucher", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		const result = await unifi.hotspot.vouchers.delete(VOUCHER_ID);
		expect(result).toMatchObject({ ok: true, capability: "official", response: { vouchersDeleted: 1 } });
		const del = fetch.calls.find((call) => call.method === "DELETE" && call.pathname === `${sitePath}/hotspot/vouchers/${VOUCHER_ID}`);
		expect(del).toBeTruthy();
		await unifi.slothlet.shutdown();
	});
});

describe("hotspot.vouchers.purge", () => {
	test("purge refuses anything that is not an explicit { confirm: true } (review M-D)", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		for (const args of [undefined, null, {}, { confirm: false }, "yes", 1, [], { confirm: 1 }, { confirm: true, stray: "x" }]) {
			await expect(unifi.hotspot.vouchers.purge(args), `args ${JSON.stringify(args) ?? "undefined"}`).rejects.toMatchObject({
				code: "VALIDATION_CONFIRM"
			});
		}
		// Nothing was sent for any of them.
		expect(fetch.calls.some((call) => call.method === "DELETE")).toBe(false);
		await unifi.slothlet.shutdown();
	});

	test("the explicit delete-all leaf sends the collection DELETE only on { confirm: true }", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		const result = await unifi.hotspot.vouchers.purge({ confirm: true });
		expect(result).toMatchObject({ ok: true, capability: "official", response: { vouchersDeleted: 2 } });
		const del = fetch.calls.find((call) => call.method === "DELETE" && call.pathname === `${sitePath}/hotspot/vouchers`);
		expect(del).toBeTruthy();
		await unifi.slothlet.shutdown();
	});

	test("the purge dry run describes the collection DELETE and sends nothing", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		const plan = await unifi.hotspot.vouchers.purge({ confirm: true, dryRun: true });
		expect(plan).toMatchObject({
			dryRun: true,
			capability: "official",
			request: { method: "DELETE", url: `${CONTROLLER}${sitePath}/hotspot/vouchers` }
		});
		expect(fetch.calls.filter((call) => call.method === "DELETE")).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("confirm through the prototype and a flipping dryRun getter cannot turn the purge real (review S-2)", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		const collectionDeletes = () =>
			fetch.calls.filter((call) => call.method === "DELETE" && call.pathname === `${sitePath}/hotspot/vouchers`).length;
		// `confirm` read through the prototype (Object.create) is not an own
		// { confirm: true } — refused.
		await expect(unifi.hotspot.vouchers.purge(Object.create({ confirm: true }))).rejects.toMatchObject({ code: "VALIDATION_CONFIRM" });
		expect(collectionDeletes()).toBe(0);
		// A dryRun getter that answers true on the first read and false after is
		// snapshotted once — the gate decided on the first read holds, and the
		// delete-all never goes out real.
		let reads = 0;
		const flip = {
			get dryRun() {
				return reads++ === 0;
			}
		};
		const plan = await unifi.hotspot.vouchers.purge(flip);
		expect(plan).toMatchObject({ dryRun: true, capability: "official" });
		expect(collectionDeletes()).toBe(0);
		await unifi.slothlet.shutdown();
	});
});
