/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/official-only-walk.test.vitest.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:00:00-08:00 (1796889600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The official-only operations on the shared walk, first half (lib-unifi#33 stage 11, the last stage). The cases and the checks
 * are in `tests/helpers/official-only-cases.mjs`. Each operation has a single official row, so the walk adds no second route: what goes on
 * the wire is what the hand-written dispatch sent (method, path, body), a refusal of the only row surfaces as the controller's own ApiError
 * with one attempt (the walk rethrows a lone row's error, never `CAPABILITY_UNAVAILABLE`), an instance with no official surface is refused
 * with the leaf's own message before anything is sent, a write's dry run sends nothing and names the row, and the capabilities report counts
 * the operation as walked. The cases are split over two files so each test process stays small.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";
import { CASES, defineOfficialOnlyTests } from "./helpers/official-only-cases.mjs";

describe("the table covers exactly the operations that were not on the walk", () => {
	test("sixty operations, each once, none of them info", () => {
		const ops = CASES.map(([op]) => op);
		expect(new Set(ops).size).toBe(ops.length);
		expect(ops).toHaveLength(60);
		expect(ops).not.toContain("info");
	});
});

defineOfficialOnlyTests(CASES.slice(0, 30));

describe("the capabilities report", () => {
	test("every operation but the probe's own `info` read is on the walk", async () => {
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(officialRoutes()), credentials: { apiKey: "doc-api-key" } });
		try {
			const { operations } = await unifi.capabilities();
			const notWalked = Object.entries(operations)
				.filter(([, entry]) => entry.status === "not-migrated")
				.map(([op]) => op);
			expect(notWalked).toEqual(["info"]);
		} finally {
			await unifi.slothlet.shutdown();
		}
	});
});
