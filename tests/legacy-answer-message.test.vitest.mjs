/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/legacy-answer-message.test.vitest.mjs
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
 * @fileoverview The legacy non-2xx answer's message names the request and the status and quotes nothing (lib-unifi#63 step 7a r2 M2,
 * pinned r3 M4): a 502 whose body is a page is `TRANSPORT_BODY_UNPARSEABLE` with the page on the hidden map — the message ends at
 * "not JSON", and the page's words appear in neither the message nor the stack. #68's rule, the one the r1 rebase lost once: the raw
 * answer is evidence, never a message. Hand-written fixtures and documentation values only.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const HTML = "<html><body>oops CTRLTEXT example-pass-a</body></html>";

describe("a legacy non-2xx answer's message quotes nothing (lib-unifi#63 r3 M4)", () => {
	test("a 502 page on the networks list is unparseable with the page hidden", async () => {
		const fetch = mockFetch([{ path: /\/rest\/networkconf$/, status: 502, body: HTML }, ...legacyRoutes({ networkconf: false })]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const err = await unifi.networks.list().catch((caught) => caught);
		expect(err).toMatchObject({ name: "TransportError", code: "TRANSPORT_BODY_UNPARSEABLE", status: 502 });
		expect(err.message).toMatch(/answered 502 with a body that is not JSON$/);
		expect(err.message).not.toContain("CTRLTEXT");
		expect(err.stack).not.toContain("CTRLTEXT");
		// The page stays on the hidden map: the error still carries the answer it could not read.
		expect(err.body).toBe(HTML);
		await unifi.slothlet.shutdown();
	});
});
