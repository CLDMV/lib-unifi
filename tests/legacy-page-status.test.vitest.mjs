/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/legacy-page-status.test.vitest.mjs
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
 * @fileoverview The status is read before the body is parsed (lib-unifi#63 step 7a, restored r2 H2): a 404 whose body is a page is a
 * 404, on the legacy lane as everywhere — #68's `TRANSPORT_BODY_UNPARSEABLE` code and hidden raw text stay, and the classifier reads
 * the status the way it reads an ApiError's, so the walk and the probe move on instead of stopping on an unreadable body. Hand-written
 * fixtures and documentation values only.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { classify } from "../src/lib/classify.mjs";
import { rowCache, walkLog, idLanes } from "../src/lib/session.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const envelope = (data) => ({ meta: { rc: "ok" }, data });
const HTML = "<html><body>oops CTRLTEXT example-pass-a</body></html>";
const STA_READ = "GET api/s/default/stat/sta";
const V2_READ = "GET v2/api/site/default/clients/active";

const wire = (fetch, mark = 0) =>
	fetch.calls.slice(mark).map((call) => `${call.method} ${new URL(call.url).pathname.replace(/^\/proxy\/network\//, "")}`);
const clientReads = (fetch, mark = 0) => wire(fetch, mark).filter((line) => line === STA_READ || line === V2_READ);

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

/** `sta` and `v2` are `{ status, body }`; the mock reads them at each request, as probe-clients-fallback's harness does. */
async function open({ sta = { body: envelope([]) }, v2 = { body: fixture("legacy/v2-clients-active").rows } } = {}) {
	const state = { sta, v2 };
	const route = (path, key) => ({
		path,
		get status() {
			return state[key].status ?? 200;
		},
		get body() {
			return state[key].body;
		}
	});
	const base = mockFetch([
		route(/\/stat\/sta$/, "sta"),
		route(/\/v2\/api\/site\/[^/]+\/clients\/active$/, "v2"),
		{ path: /\/stat\/device$/, body: envelope([]) },
		{ path: /\/rest\/user$/, body: envelope([]) },
		...legacyRoutes({ devices: false, userRecords: false, sta: false })
	]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: base, credentials: LEGACY_CREDS });
	return { unifi, fetch: base };
}

describe("a 404 whose body is a page is a 404 (lib-unifi#63 step 7a r2 H2)", () => {
	test("the probe moves on: the verdict names the collection the v2 row answered", async () => {
		const { unifi, fetch } = await open({ sta: { status: 404, body: HTML } });
		const caps = await unifi.capabilities();
		expect(caps.clients).toBe("legacy");
		expect(clientReads(fetch)).toEqual([STA_READ, V2_READ]);
		await unifi.slothlet.shutdown();
	});

	test("the walk moves on: the list reads the collection that answered", async () => {
		const { unifi, fetch } = await open({ sta: { status: 404, body: HTML } });
		await unifi.capabilities();
		const mark = fetch.calls.length;
		const list = await unifi.clients.list({ enrich: false });
		expect(list.map((c) => c.mac)).toEqual([mac(0x41), mac(0x42)]);
		expect(clientReads(fetch, mark)).toEqual([STA_READ, V2_READ]);
		await unifi.slothlet.shutdown();
	});
});

describe("the classifier reads an UNPARSEABLE's status like an ApiError's (r2 H2)", () => {
	const row = { id: "x.create@legacy:any", lane: "legacy", kind: "create" };
	const page = (status) => {
		const error = new Error("transport");
		error.name = "TransportError";
		error.code = "TRANSPORT_BODY_UNPARSEABLE";
		error.status = status;
		error.route = row.id;
		return error;
	};

	test("a 404 page on a create is refused, not unknown", () => {
		expect(classify({ error: page(404) }, { row })).toMatchObject({ outcome: "refused", writeState: "not-applied", status: 404 });
	});

	test("a 405 page on a create is refused, and a 500 page is terminal unknown", () => {
		expect(classify({ error: page(405) }, { row })).toMatchObject({ outcome: "refused", status: 405 });
		expect(classify({ error: page(500) }, { row })).toMatchObject({ outcome: "terminal", writeState: "unknown", status: 500 });
	});

	test("another request's unreadable body says nothing about the row", () => {
		const foreign = page(404);
		foreign.route = "other.read@legacy:any";
		// Nothing of this row was sent, so the write state is not-applied (r3 L2's pin): the foreign arm answers like the NOT_JSON and
		// page branches' foreign arms.
		expect(classify({ error: foreign }, { row })).toMatchObject({ outcome: "terminal", writeState: "not-applied" });
	});
});
