/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/data-check.test.vitest.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T21:10:00-08:00 (1797138600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The data check (lib-unifi#63 step 7a): a row that states the shape of its answer is checked before anything else — no
 * list where it should be, or (on the id lists) no row in it with the field it can't do without, is wrong data, whatever the status said;
 * the mac lists check the structure only, a row without a valid mac being skipped as today. A 200 whose text is not JSON is the same
 * wrong data, with the answer on the error and a `bodyKind`, a read moving on and a write ending unknown. The official API's error
 * message no longer quotes a page. Hand-written rows and documentation values only; nothing here talks to a controller.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { classify } from "../src/lib/classify.mjs";
import { TransportError } from "../src/lib/errors.mjs";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER, OFFICIAL_ROOT, LEGACY_ROOT } from "./helpers/routes.mjs";

/** A fake row with the shape the classifier reads; `over` adds the `valid` spec under test. */
const row = (over = {}) => ({
	id: "x.list@legacy:fake",
	op: "x.list",
	lane: "legacy",
	kind: "read",
	path: "api/s/{site}/stat/x",
	...over
});
const LIST_IDS = { valid: { list: "data", row: { _id: "string" } } };
const LIST_MACS = { valid: { list: "data", row: { mac: "mac" } } };
const envelope = (data) => ({ meta: { rc: "ok" }, data });
const notJson = () =>
	Object.assign(new TransportError("TRANSPORT_BODY_NOT_JSON", "answered 200 with html instead of JSON"), { status: 200 });

async function withInstance(config, run) {
	const unifi = await createUnifi(config);
	try {
		return await run(unifi);
	} finally {
		await unifi.slothlet.shutdown();
	}
}

describe("the data check", () => {
	test("a list where no row has the field it can't do without is wrong data", () => {
		expect(classify({ body: envelope([{ name: "doc-admin" }]) }, { row: row(LIST_IDS) })).toMatchObject({
			outcome: "wrong-data",
			writeState: null,
			status: 200
		});
		expect(classify({ body: envelope([{ _id: "" }]) }, { row: row(LIST_IDS) })).toMatchObject({ outcome: "wrong-data" });
		expect(classify({ body: {} }, { row: row(LIST_IDS) })).toMatchObject({ outcome: "wrong-data" });
		expect(classify({ body: null }, { row: row(LIST_IDS) })).toMatchObject({ outcome: "wrong-data" });
	});

	test("some rows without it are right — the reader drops them, as it drops them today", () => {
		expect(classify({ body: envelope([{ _id: "a" }, { name: "no id" }]) }, { row: row(LIST_IDS) }).outcome).toBe("answered");
	});

	test("an empty list in the right place is right, and empty stays the classifier's word", () => {
		expect(classify({ body: envelope([]) }, { row: row(LIST_IDS) }).outcome).toBe("answered");
	});

	test("a bare array is the list too", () => {
		expect(classify({ body: [{ _id: "a" }] }, { row: row(LIST_IDS) }).outcome).toBe("answered");
		expect(classify({ body: [{ name: "no id" }] }, { row: row(LIST_IDS) }).outcome).toBe("wrong-data");
	});

	test("the mac lists check the structure, not the rows: a list of rows without a valid mac is right (the design's carve-out)", () => {
		expect(classify({ body: envelope([{ mac: "00:00:5e:00:53:01" }, { ip: "192.0.2.1" }]) }, { row: row(LIST_MACS) }).outcome).toBe(
			"answered"
		);
		expect(classify({ body: envelope([{ mac: "not a mac" }]) }, { row: row(LIST_MACS) }).outcome).toBe("answered");
		expect(classify({ body: envelope([{ _id: "a" }]) }, { row: row(LIST_MACS) }).outcome).toBe("answered");
		expect(classify({ body: envelope([]) }, { row: row(LIST_MACS) }).outcome).toBe("answered");
	});

	test("a row that states no shape is checked no further than today", () => {
		expect(classify({ body: envelope([{ name: "anything" }]) }, { row: row() }).outcome).toBe("answered");
		expect(classify({ body: {} }, { row: row() }).outcome).toBe("answered");
	});
});

describe("a 200 whose text is not JSON", () => {
	test("a read's is wrong data, and the walk moves on", () => {
		expect(classify({ error: notJson() }, { row: row(LIST_IDS) })).toMatchObject({
			outcome: "wrong-data",
			writeState: null,
			status: 200,
			errorCode: "TRANSPORT_BODY_NOT_JSON"
		});
	});

	test("a write ends there as unknown", () => {
		expect(classify({ error: notJson() }, { row: row({ ...LIST_IDS, kind: "create" }) })).toMatchObject({
			outcome: "terminal",
			writeState: "unknown",
			status: 200
		});
	});
});

describe("through the composed api", () => {
	test("every legacy clients row answering a page is wrong data, and the call is unavailable — not unparseable", async () => {
		const html = { status: 200, body: "<html>UniFi OS</html>" };
		const fetch = mockFetch([
			{
				method: "POST",
				path: "/api/auth/login",
				...legacyRoutes().find((route) => route.method === "POST" && route.path === "/api/auth/login")
			},
			...legacyRoutes({ login: "none", sta: false }),
			{ method: "GET", path: `${LEGACY_ROOT}/s/default/stat/sta`, ...html },
			{ method: "GET", path: "/proxy/network/v2/api/site/default/clients/active", ...html }
		]);
		const error = await withInstance(
			{ baseUrl: CONTROLLER, fetch, credentials: { legacy: { username: "digby", password: "doc-password" } } },
			(unifi) => unifi.clients.list().catch((err) => err)
		);
		expect(error).toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
		expect(error.attempts.map((attempt) => attempt.outcome)).toEqual(["wrong-data", "wrong-data"]);
		expect(error.attempts.map((attempt) => attempt.errorCode)).toEqual(["TRANSPORT_BODY_NOT_JSON", "TRANSPORT_BODY_NOT_JSON"]);
	});

	test("the official API's error message no longer quotes a page", async () => {
		// The 404 route sits BEFORE the fixture routes so it wins the match.
		const fetch = mockFetch([
			{ method: "GET", path: `${OFFICIAL_ROOT}/countries`, status: 404, body: "<html>502</html>" },
			...officialRoutes()
		]);
		const error = await withInstance({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-key" } }, (unifi) =>
			unifi.countries.list().catch((err) => err)
		);
		expect(error).toMatchObject({ code: "API_ERROR", status: 404 });
		expect(error.message).not.toContain("<html>");
	});
});
