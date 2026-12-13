/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/evidence-network-pin.test.vitest.mjs
 *	@Date: 2026-12-13T00:00:00-08:00 (1797148800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-13T00:00:00-08:00 (1797148800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The evidence helper's Network-version pin (lib-unifi#68): ev() refuses an entry with no Network version — every
 * evidence entry must say which Network it was seen on, so a row cannot silently claim an answer from an unknown console.
 */

import { describe, expect, test } from "vitest";
import { ev } from "../src/lib/drivers/row.mjs";

describe("an evidence entry carries the Network version it was seen on (lib-unifi#68)", () => {
	test("ev throws when the Network version is missing", () => {
		expect(() => ev("answered", 200, "admin")).toThrow(/needs the Network version/);
		expect(() => ev("answered", 200, "admin", undefined)).toThrow(/needs the Network version/);
	});

	test("ev keeps the version when there is one", () => {
		expect(ev("answered", 200, "admin", "9.3.43")).toMatchObject({
			outcome: "answered",
			status: 200,
			role: "admin",
			network: "9.3.43",
			ref: "lib-unifi#1 recording"
		});
	});
});
