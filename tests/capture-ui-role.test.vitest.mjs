/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui-role.test.vitest.mjs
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
 * @fileoverview The capture tool's discovery role gate (DESIGN-70 R1, round 3 fix 4): `--discover` opens only when the Network
 * application's answer for the chosen site has exactly one row whose role field is exactly `readonly`, and no field in either answer
 * says otherwise (`is_super`, `isSuper`, `isOwner` true blocks; `is_admin` does not). `is_admin: true` with `readonly` opens;
 * `isOwner: true` does not. Pure functions; nothing here reaches a console.
 */

import { describe, expect, test } from "vitest";
import { evaluateRole, roleReport } from "./capture-ui/role.mjs";

const self = { username: "planted-login-user", role: "admin", is_super: false };
const networkSelf = { role: "readonly", site_role: "readonly" };

describe("when discovery opens", () => {
	test("one row, role exactly readonly, nothing that says otherwise — including is_admin", () => {
		expect(evaluateRole({ self, networkSelf: [networkSelf] }).opens).toBe(true);
		expect(evaluateRole({ self, networkSelf: [{ role: "readonly", is_admin: true }] }).opens).toBe(true);
	});

	test("no role field at all, and a row that is not an object, do not open", () => {
		expect(evaluateRole({ self, networkSelf: [{ name: "x" }] }).opens).toBe(false);
		expect(evaluateRole({ self, networkSelf: [null, networkSelf] }).opens).toBe(false);
	});

	test("a true admin flag in either answer blocks; the console's own role word does not (round 3 fix 4)", () => {
		expect(evaluateRole({ self: { ...self, is_super: true }, networkSelf: [networkSelf] }).opens).toBe(false);
		expect(evaluateRole({ self: { ...self, isSuper: true }, networkSelf: [networkSelf] }).opens).toBe(false);
		expect(evaluateRole({ self: { ...self, isOwner: true }, networkSelf: [networkSelf] }).opens).toBe(false);
		expect(evaluateRole({ self, networkSelf: [{ role: "readonly", is_super: true }] }).opens).toBe(false);
		// The console account of a View Only user is one of the console's admins; its role word does not say otherwise.
		expect(evaluateRole({ self: { ...self, role: "super-admin-planted" }, networkSelf: [networkSelf] }).opens).toBe(true);
	});

	test("the Network answer saying otherwise blocks: two rows, another value in a role field, a true admin flag", () => {
		expect(evaluateRole({ self, networkSelf: [networkSelf, networkSelf] }).opens).toBe(false);
		expect(evaluateRole({ self, networkSelf: [{ role: "readonly", site_role: "admin" }] }).opens).toBe(false);
		expect(evaluateRole({ self, networkSelf: [{ role: "readonly", is_super: true }] }).opens).toBe(false);
		expect(evaluateRole({ self, networkSelf: [{ role: "readonly", isOwner: true }] }).opens).toBe(false);
		expect(evaluateRole({ self, networkSelf: [{ role: "admin" }] }).opens).toBe(false);
		expect(evaluateRole({ self, networkSelf: [] }).opens).toBe(false);
		expect(evaluateRole({ self, networkSelf: null }).opens).toBe(false);
	});
});

describe("what a stopped run says", () => {
	test("each known role field is named, with a known word as it is and anything else as {word}", () => {
		const report = roleReport({
			self: { role: "admin", is_super: true, nickname: "planted-nickname" },
			networkSelf: [{ role: "admin", site_role: "planted-site-role", isOwner: true }]
		});
		expect(report).toContain("role: admin");
		expect(report).toContain("is_super: true");
		expect(report).toContain("isOwner: true");
		expect(report).toContain("site_role: {word}");
		// A field that is not a known role field is not in the report.
		expect(report).not.toContain("nickname");
	});

	test("a missing field is simply not named", () => {
		const report = roleReport({ self: {}, networkSelf: null });
		expect(report).toBe("");
	});
});
