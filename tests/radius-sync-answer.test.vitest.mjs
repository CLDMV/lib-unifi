/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/radius-sync-answer.test.vitest.mjs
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
 * @fileoverview `radius.users.sync.apply` reports the console's answer whenever one arrived, even an unreadable one (lib-unifi#68's
 * rule): a 2xx page on a create is `TRANSPORT_BODY_NOT_JSON` since lib-unifi#63 step 7a, and the entry carries `answer` with its
 * status and body just as a non-2xx page (`TRANSPORT_BODY_UNPARSEABLE`) always did (r2 M3). Hand-written rows and obviously fake
 * passwords only.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const HTML = "<html><body>oops CTRLTEXT example-pass-a</body></html>";

const createAnswer = ({ status = 200, raw } = {}) => ({
	method: "POST",
	path: /\/radius\/users\/batch_add$/,
	status,
	body: raw
});
const listRoute = {
	method: "GET",
	path: /\/radius\/users$/,
	body: { meta: { rc: "ok" }, data: [] }
};

async function open(extraRoutes = []) {
	const fetch = mockFetch([...extraRoutes, listRoute, ...legacyRoutes({})]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	return { unifi };
}

const wanted = (name) => ({ name, password: `example-pass-${name.split("-")[1]}`, vlan: 20, tunnelType: 13, tunnelMediumType: 6 });

describe("sync.apply reports the answer that arrived (lib-unifi#63 step 7a r2 M3)", () => {
	test("a 200 page on a create is an answer, not silence", async () => {
		const { unifi } = await open([createAnswer({ raw: HTML })]);
		const plan = await unifi.radius.users.sync.plan([wanted("user-new")]);
		const result = await unifi.radius.users.sync.apply(plan, [wanted("user-new")]);
		const entry = result.results.find((row) => row.name === "user-new");
		expect(entry).toBeTruthy();
		expect(entry.status).toBe("unknown");
		expect(entry.answer).toEqual({ status: 200, body: HTML });
		await unifi.slothlet.shutdown();
	});
});
