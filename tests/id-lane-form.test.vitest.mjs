/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/id-lane-form.test.vitest.mjs
 *	@Date: 2026-12-13T00:00:00-08:00 (1797148800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-13T20:46:13-08:00 (1797223573)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The id's form picks the API (lib-unifi#63 r3, design Q22 (a)): a controller id (`_id`, a MAC) goes to the legacy lane
 * whenever the legacy login succeeded and the legacy probe did not certainly close it, and an official id goes to the official
 * lane when the official surface exists and the official probe did not certainly close it — whatever the other lane's verdict says.
 * The official API's state is irrelevant to a legacy-form id, and the other way round. The pre-r3 behaviour refused both: an official
 * 5xx at probe names the official lane (the 5xx is not a certain absence), and a call whose list answered from the legacy lane
 * remembered it, so `devices.get` with a legacy `_id` and `networks.get` with an official id were refused with `VALIDATION_ID_LANE`
 * before anything was sent. Hand-written fixtures and documentation values only.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { rowCache, walkLog, idLanes } from "../src/lib/session.mjs";
import { laneForId } from "../src/lib/crud.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";
import { officialRoutes, legacyRoutes, mockFetch, CONTROLLER, OFFICIAL_ROOT, SITE_ID, LEGACY_ROOT } from "./helpers/routes.mjs";

const BOTH_CREDS = { apiKey: "doc-api-key", legacy: { username: "digby", password: "doc-password" } };
const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const SITE = `${OFFICIAL_ROOT}/sites/${SITE_ID}`;
const PROBLEM = { statusCode: 404, statusName: "NOT_FOUND", code: "api.not-found", message: "gone" };
const PROBLEM_LEGACY = { meta: { rc: "error", msg: "api.err.NotFound" }, data: [] };
const OFFICIAL_NETWORK = "11111111-2222-4333-8444-555555555555";
const LEGACY_DEVICE = "b1a2b3c4d5e6f7a8b9c0d1e2";

const officialCalls = (fetch, from = 0) => fetch.calls.slice(from).filter((call) => call.pathname.startsWith(OFFICIAL_ROOT));

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

describe("the id's form picks the API (lib-unifi#63 r3)", () => {
	test("an official 5xx at probe leaves a legacy _id on the legacy lane: devices.get resolves and sends no official request", async () => {
		// The official devices probe answers a 5xx: not a certain absence, so the verdict names the official lane — but the id's form
		// is a controller id, and the legacy login succeeded, so the read goes to the legacy lane (design Q22 (a)). The
		// official API's state is irrelevant to a legacy-form id.
		const fetch = mockFetch([{ path: `${SITE}/devices`, status: 500, body: PROBLEM }, ...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		const mark = fetch.calls.length;
		const device = await unifi.devices.get(LEGACY_DEVICE);
		expect(device).toBeTruthy();
		// The `_id` was resolved to its MAC through the legacy list, and the detail read went to stat/device — nothing official.
		expect(officialCalls(fetch, mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("an official id goes to the official lane even after a list answered from the legacy one, when the official probe was left open", async () => {
		// The official networks probe answers a 5xx at probe (the verdict names the official lane); at call time the official list
		// refuses, so the list answers from the legacy row and the instance remembers that lane. An official id is still an official
		// id: the official lane was left open, so the get takes it and surfaces the official answer instead of being refused.
		let probed = false;
		const fetch = mockFetch([
			{ path: `${SITE}/networks`, status: 500, body: PROBLEM, match: () => !probed && (probed = true) },
			{ path: `${SITE}/networks`, status: 404, body: PROBLEM },
			...officialRoutes(),
			...legacyRoutes()
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		await unifi.networks.list();
		const mark = fetch.calls.length;
		const network = await unifi.networks.get(OFFICIAL_NETWORK);
		expect(network).toBeTruthy();
		// The get went to the official detail route — not refused with VALIDATION_ID_LANE, and not sent to the legacy lane.
		const detail = officialCalls(fetch, mark).filter((call) => call.pathname.endsWith(`/networks/${OFFICIAL_NETWORK}`));
		expect(detail).toHaveLength(1);
		await unifi.slothlet.shutdown();
	});

	test("a MAC goes to the legacy lane on a both-lanes instance: the detail read goes to stat/device, and no official call goes out", async () => {
		// A MAC is a controller id (Q22 (a)): its form names the legacy lane, so the detail read is addressed to stat/device even
		// though the official probe answered — the official API's state is irrelevant to a legacy-form id. Before the form rule the
		// MAC fell to laneOf and rode the official detail route. The detail answers the requested MAC, so the read is the requested
		// device's row, not whatever stat/device serves first.
		const fetch = mockFetch([
			{
				path: /\/stat\/device\/[^/]+$/,
				body: { meta: { rc: "ok" }, data: [{ ...fixture("legacy/devices").data[0], mac: "00:00:5e:00:53:01" }] }
			},
			...officialRoutes(),
			...legacyRoutes()
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		const mark = fetch.calls.length;
		await unifi.devices.get("00:00:5e:00:53:01");
		expect(fetch.calls.slice(mark).filter((call) => call.pathname.includes("/stat/device/00:00:5e:00:53:01"))).toHaveLength(1);
		expect(officialCalls(fetch, mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a strict collection whose probe closed both lanes: a legacy _id is refused, and nothing is sent (r4 L2 STRICTNONE)", async () => {
		// The probe certainly closed both networks lanes (404 on the official page and on rest/networkconf): the verdict is none, so
		// the legacy _id's own lane is certainly closed — the call is refused at once, and the walk's own unavailable error does not
		// answer either.
		const fetch = mockFetch([
			{ path: `${SITE}/networks`, status: 404, body: PROBLEM },
			{ path: `${LEGACY_ROOT}/s/default/rest/networkconf`, status: 404, body: PROBLEM_LEGACY },
			...officialRoutes(),
			...legacyRoutes({ networkconf: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		const report = await unifi.capabilities();
		expect(report.networks).toBe("none");
		const mark = fetch.calls.length;
		await expect(unifi.networks.get(LEGACY_DEVICE)).rejects.toMatchObject({ code: "VALIDATION_ID_LANE" });
		expect(fetch.calls.slice(mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("an official surface that does not exist: a uuid is refused, and nothing is sent (r4 L2 OFFSESSION)", async () => {
		// Legacy credentials only: the official surface is absent, so the uuid's own lane is closed — the call is refused at once,
		// never sent to the legacy route (a uuid means nothing there). The devices read is the gate's own shape: its list op is not
		// strict, so the official arm's own clauses decide — the session option is false here, and the probe's "none" verdict closes
		// the lane as well (no public path can name a lane while the surface is absent; the gate's kill row is the direct one below).
		const fetch = mockFetch([...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		const mark = fetch.calls.length;
		await expect(unifi.devices.get(OFFICIAL_NETWORK)).rejects.toMatchObject({ code: "VALIDATION_ID_LANE" });
		expect(fetch.calls.slice(mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("the official arm's session gate: a lane-naming verdict still needs the official session (r4 L2 OFFSESSION, direct)", async () => {
		// The session clause cannot be staged through the composed API — a collection verdict of "official" is only assigned after the
		// probe set the official surface's answer (probe.mjs reads it inside its hasApiKey block), so the verdict always implies the
		// session. The gate is read directly, inside the instance's own context (a bare call to the internal has no transports of its
		// own): with the session option false, the uuid's own lane is closed even though the verdict names it — refused at once,
		// nothing consulted; with the session true, the verdict's lane is taken.
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch([...legacyRoutes()]), credentials: LEGACY_CREDS });
		await unifi.capabilities();
		try {
			const ctx = await unifi.slothlet.context.get();
			await unifi.slothlet.context.run({ unifi: { ...ctx.unifi } }, async () => {
				await expect(laneForId("devices.list", "official", OFFICIAL_NETWORK, { officialSession: false })).rejects.toMatchObject({
					code: "VALIDATION_ID_LANE"
				});
				expect(await laneForId("devices.list", "official", OFFICIAL_NETWORK, { officialSession: true })).toBe("official");
			});
		} finally {
			await unifi.slothlet.shutdown();
		}
	});

	test("a non-strict collection whose probe closed both lanes: a uuid is refused, and nothing is sent (r4 L2 OFFNONSTRICT)", async () => {
		// Both devices lanes certainly closed at the probe (404 on stat/device and on the official page): the verdict is none, so the
		// uuid's own lane is certainly closed — refused at once with nothing sent. The devices read is the gate's own shape: its list
		// op is not strict, so the non-strict "none" clause is the only thing that closes the official lane here.
		const fetch = mockFetch([
			{ path: `${SITE}/devices`, status: 404, body: PROBLEM },
			{ path: `${LEGACY_ROOT}/s/default/stat/device`, status: 404, body: PROBLEM_LEGACY },
			...officialRoutes(),
			...legacyRoutes({ devices: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		const report = await unifi.capabilities();
		expect(report.devices).toBe("none");
		const mark = fetch.calls.length;
		await expect(unifi.devices.get(OFFICIAL_NETWORK)).rejects.toMatchObject({ code: "VALIDATION_ID_LANE" });
		expect(fetch.calls.slice(mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});
