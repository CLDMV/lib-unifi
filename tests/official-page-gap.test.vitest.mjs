/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/official-page-gap.test.vitest.mjs
 *	@Date: 2026-12-13T00:00:00-08:00 (1765622400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-13T00:00:00-08:00 (1765622400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview An official page whose shape held but cannot be trusted to be complete — a count that does not match its items, or an
 * empty page before `totalCount` — ends the call (lib-unifi#63 step 7a, r2 M1): it is not the design's `{}` / "no list where it should
 * be", so it is never wrong data, and the walk never falls back to the other API on it. The design's words: a gap ends the call and
 * never counts as "nothing fitted". Hand-written rows, documentation MACs (RFC 7042) and documentation addresses (RFC 5737) only.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { rowCache, walkLog, idLanes } from "../src/lib/session.mjs";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER, SITE_ID, OFFICIAL_ROOT } from "./helpers/routes.mjs";

const BOTH_CREDS = { apiKey: "doc-api-key", legacy: { username: "digby", password: "doc-password" } };
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const envelope = (data) => ({ meta: { rc: "ok" }, data });
const site = `${OFFICIAL_ROOT}/sites/${SITE_ID}`;
const CLIENT = {
	id: "e1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b01",
	macAddress: mac(3),
	ipAddress: "192.0.2.103",
	name: "doc-wired",
	type: "WIRED"
};

const wire = (fetch, mark = 0) =>
	fetch.calls.slice(mark).map((call) => `${call.method} ${new URL(call.url).pathname.replace(/^\/proxy\/network\//, "")}`);
const legacyClientReads = (fetch, mark = 0) => wire(fetch, mark).filter((line) => /stat\/sta|v2\/api\/site/.test(line));

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

/**
 * Both lanes' credentials, the official clients list serving one bad page 1, the legacy `stat/sta` serving real rows — so a fallback
 * would resolve, and only the design's rule keeps the call on the official error.
 */
async function open(page1) {
	const fetch = mockFetch([
		{ path: `${site}/clients`, body: page1 },
		{ path: /\/stat\/sta$/, body: envelope([{ _id: "c1a2b3c4d5e6f7a8b9c0d101", mac: mac(2), name: "doc-client", is_wired: true }]) },
		{ path: /\/stat\/device$/, body: envelope([]) },
		{ path: /\/rest\/user$/, body: envelope([]) },
		...officialRoutes({ devices: false, clients: false }),
		...legacyRoutes({ devices: false, userRecords: false, sta: false })
	]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
	await unifi.capabilities();
	const mark = fetch.calls.length;
	return { unifi, fetch, mark };
}

describe("an official page 1 that cannot be trusted to be complete ends the call (r2 M1)", () => {
	test("a count that does not match its items is not wrong data: the list ends with the page error", async () => {
		const { unifi, fetch, mark } = await open({ offset: 0, limit: 200, count: 5, totalCount: 5, data: [CLIENT] });
		await expect(unifi.clients.list({ enrich: false })).rejects.toMatchObject({ code: "TRANSPORT_PAGE_INCOMPLETE" });
		expect(legacyClientReads(fetch, mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("an empty page before totalCount is the same: no fallback, the page error surfaces", async () => {
		const { unifi, fetch, mark } = await open({ offset: 0, limit: 200, count: 0, totalCount: 3, data: [] });
		await expect(unifi.clients.list({ enrich: false })).rejects.toMatchObject({ code: "TRANSPORT_PAGE_INCOMPLETE" });
		expect(legacyClientReads(fetch, mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});
});
