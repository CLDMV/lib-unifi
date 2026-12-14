/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/error-page-hidden.test.vitest.mjs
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
 * @fileoverview The not-JSON answer of a 2xx write rides the error on the hidden-fields map (lib-unifi#68's rule, restored lib-unifi#63
 * step 7a r2 H1): an own property, even a non-enumerable one, shows in a `util.inspect` with `showHidden`, and a console page that
 * echoes a password would leak through a logger that uses it. The map does not. The `bodyKind` is on the error for both kinds of
 * non-JSON text, on the legacy lane as much as the official one (r2 L4 — both lanes share the builder). Hand-written fixtures and
 * obviously fake passwords only.
 */

import { inspect } from "node:util";
import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const HTML = "<html><body>oops CTRLTEXT example-pass-a</body></html>";
const OTHER = "not json at all CTRLTEXT example-pass-a";

const writeAnswer = ({ status = 200, raw } = {}) => ({
	path: /\/(radius\/users|rest\/(radiususer|account))/,
	match: ({ init }) => ["POST", "PUT", "DELETE"].includes((init?.method ?? "GET").toUpperCase()),
	status,
	body: raw
});

async function open(extraRoutes = []) {
	const fetch = mockFetch([...extraRoutes, ...legacyRoutes({})]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	return { unifi };
}

describe("a 2xx answer that is not JSON stays off a showHidden inspect (lib-unifi#63 step 7a r2 H1)", () => {
	test("a page on a legacy create is on the hidden map, not an own property", async () => {
		const { unifi } = await open([writeAnswer({ raw: HTML })]);
		const err = await unifi.radius.users.create([{ name: "row-1", x_password: "example-pass-a" }]).catch((caught) => caught);
		expect(err.code).toBe("TRANSPORT_BODY_NOT_JSON");
		expect(err.body).toBe(HTML);
		const shown = inspect(err, { showHidden: true, depth: 6 });
		expect(shown).not.toContain("CTRLTEXT");
		expect(shown).not.toContain("example-pass-a");
		expect(shown).not.toContain("<html>");
		expect(inspect(err)).not.toContain("CTRLTEXT");
		expect(JSON.stringify(err)).not.toContain("CTRLTEXT");
		await unifi.slothlet.shutdown();
	});

	test("the bodyKind names the shape on the legacy lane too (r2 L4)", async () => {
		const { unifi } = await open([writeAnswer({ raw: HTML })]);
		const err = await unifi.radius.users.create([{ name: "row-1", x_password: "example-pass-a" }]).catch((caught) => caught);
		expect(err.bodyKind).toBe("html");
		await unifi.slothlet.shutdown();
	});

	test("a non-JSON text that is not a page is bodyKind other (r2 L4)", async () => {
		const { unifi } = await open([writeAnswer({ raw: OTHER })]);
		const err = await unifi.radius.users.create([{ name: "row-1", x_password: "example-pass-a" }]).catch((caught) => caught);
		expect(err.code).toBe("TRANSPORT_BODY_NOT_JSON");
		expect(err.bodyKind).toBe("other");
		expect(err.body).toBe(OTHER);
		expect(inspect(err, { showHidden: true, depth: 6 })).not.toContain("CTRLTEXT");
		await unifi.slothlet.shutdown();
	});
});
