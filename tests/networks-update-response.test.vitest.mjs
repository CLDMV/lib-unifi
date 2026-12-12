/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/networks-update-response.test.vitest.mjs
 *	@Date: 2026-12-12T16:00:00-08:00 (1797117600)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-12T16:00:00-08:00 (1797117600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview `networks.update` reports the console's own answer in `response` on the official API too, as the legacy path already does
 * (lib-unifi#67). Hand-written fixtures; no page text beyond the field names.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

describe("networks.update's official answer", () => {
	test("the write reports `response`, the console's own answer", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
		const result = await unifi.networks.update("11111111-2222-4333-8444-555555555555", {
			dns: ["192.0.2.166"],
			domain: "Lan.Example.com."
		});
		expect(result).toMatchObject({ ok: true, capability: "official", id: "11111111-2222-4333-8444-555555555555" });
		// The console's own answer, as the legacy path already reports it (the helper serves the fixture without its `_source` note).
		const answer = { ...fixture("official/network-default") };
		delete answer._source;
		expect(result.response).toEqual(answer);
		await unifi.slothlet.shutdown();
	});
});
