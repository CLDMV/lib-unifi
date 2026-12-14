/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/id-lane-closed.test.vitest.mjs
 *	@Date: 2026-12-14T00:00:00-08:00 (1797235200)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-14T00:00:00-08:00 (1797235200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The id's own lane is closed (lib-unifi#63 r4 M1): when the id's form names a lane and that lane cannot take the call
 * — the legacy login refused, or the legacy credentials absent — the call is refused with `VALIDATION_ID_LANE` at once, and the id
 * memory and `laneOf` are not consulted. Before the form rule read the MAC, a MAC on such an instance rode the official detail route
 * and came back as the console's own 404. Hand-written fixtures and documentation values only.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { rowCache, walkLog, idLanes } from "../src/lib/session.mjs";
import { officialRoutes, legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const API_KEY_ONLY = { apiKey: "doc-api-key" };
const MAC = "00:00:5e:00:53:01";

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

describe("the id's own lane is closed (lib-unifi#63 r4 M1)", () => {
	test("an API key only: a MAC is refused with nothing sent, on the clients and the devices reads", async () => {
		// The MAC's form names the legacy lane, and there is no legacy login: the call is refused before anything is sent — it never
		// rides the official detail route, where the MAC means nothing.
		const fetch = mockFetch([...officialRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY_ONLY });
		await unifi.capabilities();
		const mark = fetch.calls.length;
		await expect(unifi.clients.get(MAC)).rejects.toMatchObject({ code: "VALIDATION_ID_LANE" });
		await expect(unifi.devices.get(MAC)).rejects.toMatchObject({ code: "VALIDATION_ID_LANE" });
		expect(fetch.calls.slice(mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a refused legacy login: a MAC is refused with nothing sent", async () => {
		// The legacy credentials are configured but the login is refused: the legacy lane is closed, so the MAC's call is refused at
		// once — not sent to the official route, and not answered by the walk's own unavailable error.
		const fetch = mockFetch([legacyRoutes({ login: "none" })].flat());
		const unifi = await createUnifi({
			baseUrl: CONTROLLER,
			fetch,
			credentials: { legacy: { username: "digby", password: "example-pass-wrong" } }
		});
		await unifi.capabilities();
		const mark = fetch.calls.length;
		await expect(unifi.devices.get(MAC)).rejects.toMatchObject({ code: "VALIDATION_ID_LANE" });
		expect(fetch.calls.slice(mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});
