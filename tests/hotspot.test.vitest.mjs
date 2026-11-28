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
