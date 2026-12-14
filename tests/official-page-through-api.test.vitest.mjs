/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/official-page-through-api.test.vitest.mjs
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
 * @fileoverview The page tagging, through the composed API (lib-unifi#63 step 7a, r2 L3): a start page on page 2 of an official list is
 * the walker's own refusal on a later page — the row had half a list and the call never counts it as "nothing fitted" — so it ends the
 * call as a terminal `TRANSPORT_PAGE_INCOMPLETE` with its 1-based page, one attempt, and no fall back to the other API. And an answer
 * that is not JSON from a request that is not the row's own (the lookup inside a write, the site-id lookup) says nothing about the row:
 * it is terminal there too, never wrong data. Hand-written rows, documentation MACs (RFC 7042) and documentation addresses (RFC 5737)
 * only.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { classify } from "../src/lib/classify.mjs";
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
const CLIENT2 = {
	id: "e1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b02",
	macAddress: mac(4),
	ipAddress: "192.0.2.104",
	name: "doc-wired-2",
	type: "WIRED"
};
const page = (data, offset, totalCount) => ({ offset, limit: 200, count: data.length, totalCount, data });
const START_PAGE = "<!DOCTYPE html><title>UniFi</title>";

const wire = (fetch, mark = 0) =>
	fetch.calls.slice(mark).map((call) => `${call.method} ${new URL(call.url).pathname.replace(/^\/proxy\/network\//, "")}`);
const legacyClientReads = (fetch, mark = 0) => wire(fetch, mark).filter((line) => /stat\/sta|v2\/api\/site/.test(line));

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

/** Both lanes' credentials; the official clients list serves a good page 1, `page2` on page 2, and (when given) `page3` on page 3. */
async function open(page2 = START_PAGE, page3 = null) {
	const fetch = mockFetch([
		{
			path: `${site}/clients`,
			match: ({ url }) => url.searchParams.get("offset") === "0",
			body: page([CLIENT], 0, page3 === null ? 2 : 3)
		},
		...(page3 === null
			? [
					{
						path: `${site}/clients`,
						match: ({ url }) => url.searchParams.get("offset") !== "0",
						status: 200,
						body: page2
					}
				]
			: [
					{
						path: `${site}/clients`,
						match: ({ url }) => url.searchParams.get("offset") === "1",
						status: 200,
						body: page2
					},
					{
						path: `${site}/clients`,
						match: ({ url }) => url.searchParams.get("offset") !== "0",
						status: 200,
						body: page3
					}
				]),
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

describe("a start page on page 2 of an official list ends the call (r2 L3)", () => {
	test("terminal not-JSON page error, one attempt, no legacy fallback", async () => {
		const { unifi, fetch, mark } = await open();
		const error = await unifi.clients.list({ enrich: false }).catch((caught) => caught);
		expect(error).toMatchObject({ name: "TransportError", code: "TRANSPORT_BODY_NOT_JSON", page: 2 });
		expect(error.attempts).toHaveLength(1);
		expect(error.attempts[0].outcome).toBe("terminal");
		expect(legacyClientReads(fetch, mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("the walker's own shape refusal on page 2 is terminal the same way", async () => {
		const { unifi, fetch, mark } = await open({});
		// Page 2 answers `{}`: the walker refuses the shape on a later page, which carries its 1-based page and ends the call — a
		// page-2 refusal is never the row's own first answer, so it is never wrong data.
		const error = await unifi.clients.list({ enrich: false }).catch((caught) => caught);
		expect(error).toMatchObject({ name: "TransportError", code: "TRANSPORT_PAGE_INCOMPLETE", page: 2 });
		expect(error.attempts).toHaveLength(1);
		expect(legacyClientReads(fetch, mark)).toEqual([]);
		await unifi.slothlet.shutdown();
	});

	test("a count mismatch on page 3 carries its page (lib-unifi#63 r3 L9)", async () => {
		// A later page's gap ends the call as before; the tag only says which page broke (the classification does not change — a
		// later page is terminal whatever it carries).
		const { unifi } = await open(page([CLIENT2], 1, 3), {
			offset: 2,
			limit: 200,
			count: 1,
			totalCount: 3,
			data: [CLIENT, CLIENT2]
		});
		const error = await unifi.clients.list({ enrich: false }).catch((caught) => caught);
		expect(error).toMatchObject({ name: "TransportError", code: "TRANSPORT_PAGE_INCOMPLETE", page: 3 });
		await unifi.slothlet.shutdown();
	});
});

describe("an answer that is not the row's own says nothing about the row (r2 L3)", () => {
	const row = { id: "x.list@legacy:any", lane: "legacy", kind: "read" };
	const notJson = (route) => {
		const error = new Error("transport");
		error.name = "TransportError";
		error.code = "TRANSPORT_BODY_NOT_JSON";
		error.status = 200;
		error.bodyKind = "html";
		if (route) error.route = route;
		return error;
	};

	test("a lookup's start page inside a write's read is terminal, never wrong data", () => {
		// The lookup's answer carries no route of this row's: the walk ends on it instead of trying the next route as if the row were
		// wrong.
		expect(classify({ error: notJson() }, { row })).toMatchObject({ outcome: "terminal" });
		expect(classify({ error: notJson("other.read@legacy:any") }, { row })).toMatchObject({ outcome: "terminal" });
	});

	test("the row's own start page is wrong data", () => {
		expect(classify({ error: notJson(row.id) }, { row })).toMatchObject({ outcome: "wrong-data" });
	});
});
