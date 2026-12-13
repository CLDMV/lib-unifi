/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/error-hidden-fields.test.vitest.mjs
 *	@Date: 2026-12-13T00:00:00-08:00 (1797139200)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-13T00:00:00-08:00 (1797139200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The fields an error carries off the enumerable surface — `ApiError.body`, `BatchError.answers` — are hidden from
 * `util.inspect` with `showHidden` too (lib-unifi#68 S6): they live in a private map behind prototype getters, which `showHidden` does
 * not walk. The values stay readable on the error itself. Hand-written rows; obviously fake passwords only.
 */

import { inspect } from "node:util";
import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const CONSOLE_ENVELOPE = { meta: { rc: "error", msg: "CTRLTEXT example-pass-a" }, data: [] };
const listRoute = (rows) => ({
	method: "GET",
	path: /\/(radius\/users|rest\/(radiususer|account))$/,
	body: { meta: { rc: "ok" }, data: rows }
});
const HTML = "<html><body>oops CTRLTEXT example-pass-a</body></html>";
const writeFail = ({ status = 400, raw } = {}) => ({
	path: /\/(radius\/users|rest\/(radiususer|account))/,
	match: ({ init }) => ["POST", "PUT", "DELETE"].includes((init?.method ?? "GET").toUpperCase()),
	status,
	...(raw !== undefined ? { body: raw } : { body: CONSOLE_ENVELOPE })
});
const rowRoute = (name, answer) => ({
	method: "POST",
	path: /\/rest\/account$/,
	match: ({ init }) => JSON.parse(init.body).name === name,
	...(answer.fail ? { status: answer.status, body: answer.body } : { status: 200, body: answer.body })
});
const rowAnswer = (n) => ({
	status: 200,
	body: { meta: { rc: "ok" }, data: [{ _id: `r1a2b3c4d5e6f7a8b9c0d1${String(n).padStart(2, "0")}`, name: `row-${n}` }] }
});

async function open({ rows = [], extraRoutes = [], lane = "v2" } = {}) {
	const legacyOptions = lane === "legacy" ? { login: "legacy", sysinfo: null, sites: false } : {};
	const fetch = mockFetch([...extraRoutes, listRoute(rows), ...legacyRoutes(legacyOptions)]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	return { unifi };
}

describe("an error's hidden fields stay hidden from showHidden (lib-unifi#68 S6)", () => {
	test("an ApiError's body is not in a showHidden inspect, and still reads", async () => {
		const { unifi } = await open({ extraRoutes: [writeFail()] });
		const err = await unifi.radius.users.create([{ name: "row-1", x_password: "example-pass-a" }]).catch((caught) => caught);
		expect(err.code).toBe("API_ERROR");
		expect(err.body).toEqual(CONSOLE_ENVELOPE);
		expect(inspect(err, { showHidden: true, depth: 6 })).not.toContain("CTRLTEXT");
		expect(inspect(err, { showHidden: true, depth: 6 })).not.toContain("example-pass-a");
		expect(inspect(err)).not.toContain("CTRLTEXT");
		expect(JSON.stringify(err)).not.toContain("CTRLTEXT");
		await unifi.slothlet.shutdown();
	});

	test("a TransportError's raw body is not in a showHidden inspect, and still reads", async () => {
		const { unifi } = await open({ extraRoutes: [writeFail({ raw: HTML })] });
		const err = await unifi.radius.users.create([{ name: "row-1", x_password: "example-pass-a" }]).catch((caught) => caught);
		expect(err.code).toBe("TRANSPORT_BODY_UNPARSEABLE");
		expect(err.body).toBe(HTML);
		expect(inspect(err, { showHidden: true, depth: 6 })).not.toContain("CTRLTEXT");
		expect(inspect(err, { showHidden: true, depth: 6 })).not.toContain("example-pass-a");
		expect(inspect(err)).not.toContain("CTRLTEXT");
		expect(JSON.stringify(err)).not.toContain("CTRLTEXT");
		await unifi.slothlet.shutdown();
	});

	test("a BatchError's answers are not in a showHidden inspect, and still read", async () => {
		const routes = [
			rowRoute("row-1", rowAnswer(1)),
			rowRoute("row-2", { fail: true, status: 400, body: CONSOLE_ENVELOPE }),
			rowRoute("row-3", rowAnswer(3))
		];
		const { unifi } = await open({ lane: "legacy", extraRoutes: routes });
		const err = await unifi.radius.users
			.create([
				{ name: "row-1", x_password: "example-pass-a" },
				{ name: "row-2", x_password: "example-pass-b" },
				{ name: "row-3", x_password: "example-pass-x" }
			])
			.catch((caught) => caught);
		expect(err.code).toBe("BATCH_PARTIAL");
		expect(err.answers).toHaveLength(2);
		expect(err.answers[0]).toEqual(rowAnswer(1));
		expect(err.answers[1]).toEqual({ status: 400, body: CONSOLE_ENVELOPE });
		const shown = inspect(err, { showHidden: true, depth: 6 });
		expect(shown).not.toContain("CTRLTEXT");
		expect(shown).not.toContain("example-pass-a");
		expect(inspect(err)).not.toContain("CTRLTEXT");
		expect(JSON.stringify(err)).not.toContain("CTRLTEXT");
		await unifi.slothlet.shutdown();
	});
});
