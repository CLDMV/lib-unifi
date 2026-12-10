/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/select.test.vitest.mjs
 *	@Date: 2026-12-09T23:32:45-08:00 (1796887965)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T23:35:35-08:00 (1796888135)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { compareVersions, inRange, parseVersion } from "../src/lib/version.mjs";
import { covers, orderRows } from "../src/lib/select.mjs";
import { ROWS_BY_ID, rowsForOp } from "../src/lib/rows/table.mjs";

/** A minimal hand-written row; only the fields selection reads. */
const row = (id, over = {}) => ({
	id,
	op: "x.list",
	lane: "legacy",
	family: "x",
	surface: "any",
	network: { min: null, max: null },
	os: null,
	ready: true,
	...over
});
const ctl = (over = {}) => ({ surface: "unifi-os", network: { version: null }, os: { version: null }, ...over });
const ids = (rows) => rows.map((r) => r.id);

describe("version parsing and comparison", () => {
	test("parses the leading dotted-numeric part and ignores a suffix", () => {
		expect(parseVersion("7.4")).toEqual([7, 4]);
		expect(parseVersion("10.0.162")).toEqual([10, 0, 162]);
		expect(parseVersion("9.3.45-beta.2")).toEqual([9, 3, 45]);
		expect(parseVersion("v8.2")).toEqual([8, 2]);
	});

	test("anything that has no leading number is unknown (null), never zero", () => {
		for (const bad of [null, undefined, "", " ", "abc", ".5", "-1", 7.4, {}, []]) expect(parseVersion(bad), String(bad)).toBe(null);
	});

	test('"7.10" is newer than "7.4" (dotted numbers, not floats)', () => {
		expect(compareVersions("7.10", "7.4")).toBeGreaterThan(0);
		expect(compareVersions("7.4", "7.10")).toBeLessThan(0);
		expect(parseFloat("7.10") < parseFloat("7.4")).toBe(true);
	});

	test("a pre-release suffix sorts just below the release it precedes", () => {
		expect(compareVersions("7.4.0-rc1", "7.4.0")).toBeLessThan(0);
		expect(compareVersions("7.4.0-rc1", "7.4")).toBeLessThan(0);
		expect(compareVersions("7.4.0", "7.4.0-rc1")).toBeGreaterThan(0);
		expect(compareVersions("7.4.0-rc1", "7.3.99")).toBeGreaterThan(0);
		expect(compareVersions("7.4.0-rc1", "7.4.0-rc2")).toBe(0);
		expect(inRange("7.4.0-rc1", { min: "7.4", max: null })).toBe(false);
		expect(inRange("7.4.0", { min: "7.4", max: null })).toBe(true);
		expect(inRange("7.4.0-rc1", { min: null, max: "7.4" })).toBe(true);
		expect(inRange("7.4.0-rc1", { min: "7.3", max: "7.4" })).toBe(true);
	});

	test("missing segments are zero", () => {
		expect(compareVersions("7.4", "7.4.0")).toBe(0);
		expect(compareVersions("10", "9.99.99")).toBeGreaterThan(0);
		expect(compareVersions("7.4.1", "7.4")).toBeGreaterThan(0);
	});

	test("compareVersions of an unparseable value is NaN, so a caller cannot sort on it silently", () => {
		expect(compareVersions("abc", "7.4")).toBeNaN();
	});

	test("inRange: min is inclusive, max is exclusive, null bounds are open", () => {
		const r = { min: "7.4", max: "10.0" };
		expect(inRange("7.4", r)).toBe(true);
		expect(inRange("7.3.9", r)).toBe(false);
		expect(inRange("9.99", r)).toBe(true);
		expect(inRange("10.0", r)).toBe(false);
		expect(inRange("10.0.1", r)).toBe(false);
		expect(inRange("0.1", { min: null, max: null })).toBe(true);
		expect(inRange("99", { min: "7.4", max: null })).toBe(true);
		expect(inRange("7.3", { min: null, max: "7.4" })).toBe(true);
	});

	test("inRange of an unknown version is true only for an unbounded range", () => {
		expect(inRange(null, { min: null, max: null })).toBe(true);
		expect(inRange(null, { min: "7.4", max: null })).toBe(false);
		expect(inRange(null, { min: null, max: "7.4" })).toBe(false);
		expect(inRange("garbage", { min: "7.4", max: null })).toBe(false);
	});
});

describe("covers", () => {
	test("exact: a version inside the range covers, one outside does not", () => {
		const r = row("a", { network: { min: "8.2", max: null } });
		expect(covers(r, ctl({ network: { version: "8.2" } }))).toBe(true);
		expect(covers(r, ctl({ network: { version: "8.1.99" } }))).toBe(false);
	});

	test("an unbounded row covers an unknown version; a bounded one never does", () => {
		expect(covers(row("any"), ctl())).toBe(true);
		expect(covers(row("min", { network: { min: "7.4", max: null } }), ctl())).toBe(false);
		expect(covers(row("max", { network: { min: null, max: "7.4" } }), ctl())).toBe(false);
	});

	test("a row with an unknown range (network: null) never covers, even an unknown controller", () => {
		expect(covers(row("u", { network: null }), ctl())).toBe(false);
		expect(covers(row("u", { network: null }), ctl({ network: { version: "10.0" } }))).toBe(false);
	});

	test("surface: a row for one surface covers only that surface; any covers all; an unknown surface is covered only by any", () => {
		const os = row("os", { surface: "unifi-os" });
		const sa = row("sa", { surface: "standalone" });
		expect(covers(os, ctl({ surface: "unifi-os" }))).toBe(true);
		expect(covers(os, ctl({ surface: "standalone" }))).toBe(false);
		expect(covers(sa, ctl({ surface: "standalone" }))).toBe(true);
		expect(covers(os, ctl({ surface: null }))).toBe(false);
		expect(covers(row("any"), ctl({ surface: null }))).toBe(true);
	});

	test("an os range needs a known, matching os version; a null os range does not matter", () => {
		const r = row("o", { os: { min: "4.0", max: null } });
		expect(covers(r, ctl({ os: { version: "4.1" } }))).toBe(true);
		expect(covers(r, ctl({ os: { version: "3.9" } }))).toBe(false);
		expect(covers(r, ctl({ os: { version: null } }))).toBe(false);
		expect(covers(row("n"), ctl({ os: { version: null } }))).toBe(true);
	});

	test("a controller with no version block at all is an unknown controller, not an error", () => {
		expect(covers(row("any"), {})).toBe(true);
		expect(covers(row("any"), null)).toBe(true);
		expect(covers(row("min", { network: { min: "7.4", max: null } }), undefined)).toBe(false);
	});
});

describe("orderRows", () => {
	const A = row("a:new", { network: { min: "9.0", max: null }, lane: "official" });
	const B = row("b:mid", { network: { min: "7.4", max: null } });
	const C = row("c:any");
	const D = row("d:old", { network: { min: null, max: "7.4" } });
	const TABLE = [A, B, C, D];

	test("the most specific covering row goes first and the rest follow in table order", () => {
		// 7.5: A no, B (min bound) covers, C (any) covers, D no. B is the more specific.
		const r = orderRows(TABLE, ctl({ network: { version: "7.5" } }));
		expect(ids(r.walk)).toEqual(["b:mid", "a:new", "c:any", "d:old"]);
		expect(r.reason).toBe("range-match");
		expect(r.first.id).toBe("b:mid");
	});

	test("the first row is also kept in the walk exactly once (nothing is dropped, nothing doubled)", () => {
		const r = orderRows(TABLE, ctl({ network: { version: "10.1" } }));
		expect(ids(r.walk).sort()).toEqual(ids(TABLE).sort());
		expect(ids(r.walk)[0]).toBe("a:new");
	});

	test("overlapping ranges: a two-bounded range beats a one-bounded range, which beats an unbounded one", () => {
		const two = row("two", { network: { min: "7.0", max: "9.0" } });
		const one = row("one", { network: { min: "7.4", max: null } });
		const open = row("open");
		expect(orderRows([open, one, two], ctl({ network: { version: "8.0" } })).first.id).toBe("two");
		expect(orderRows([open, one, two], ctl({ network: { version: "9.5" } })).first.id).toBe("one");
		expect(orderRows([open, one, two], ctl({ network: { version: "6.0" } })).first.id).toBe("open");
	});

	test("between two two-bounded ranges the narrower (nested) one wins", () => {
		const wide = row("wide", { network: { min: "7.0", max: "10.0" } });
		const narrow = row("narrow", { network: { min: "8.0", max: "9.0" } });
		expect(orderRows([wide, narrow], ctl({ network: { version: "8.5" } })).first.id).toBe("narrow");
		expect(orderRows([narrow, wide], ctl({ network: { version: "8.5" } })).first.id).toBe("narrow");
	});

	test("a min-only range nested in another min-only range wins, in either table order", () => {
		const wide = row("wide", { network: { min: "7.0", max: null } });
		const narrow = row("narrow", { network: { min: "7.2", max: null } });
		expect(orderRows([wide, narrow], ctl({ network: { version: "8.0" } })).first.id).toBe("narrow");
		expect(orderRows([narrow, wide], ctl({ network: { version: "8.0" } })).first.id).toBe("narrow");
	});

	test("a max-only range nested in another max-only range wins, in either table order", () => {
		const wide = row("wide", { network: { min: null, max: "9.0" } });
		const narrow = row("narrow", { network: { min: null, max: "8.0" } });
		expect(orderRows([wide, narrow], ctl({ network: { version: "7.0" } })).first.id).toBe("narrow");
		expect(orderRows([narrow, wide], ctl({ network: { version: "7.0" } })).first.id).toBe("narrow");
	});

	test("a null min is minus infinity and a null max is plus infinity: a bounded range nests inside a half-bounded one", () => {
		const half = row("half", { network: { min: "7.0", max: null } });
		const full = row("full", { network: { min: "7.2", max: "9.0" } });
		expect(orderRows([half, full], ctl({ network: { version: "8.0" } })).first.id).toBe("full");
		const halfMax = row("halfMax", { network: { min: null, max: "9.0" } });
		expect(orderRows([halfMax, full], ctl({ network: { version: "8.0" } })).first.id).toBe("full");
	});

	test("ranges that do not nest fall back to more bounds, then to table order", () => {
		// (7.0, 8.5) and (>=8.0) overlap at 8.2 but neither lies inside the other: two bounds beat one.
		const two = row("two", { network: { min: "7.0", max: "8.5" } });
		const one = row("one", { network: { min: "8.0", max: null } });
		expect(orderRows([one, two], ctl({ network: { version: "8.2" } })).first.id).toBe("two");
		// A min-only and a max-only range have one bound each and nest in neither direction: table order decides.
		const lo = row("lo", { network: { min: "7.0", max: null } });
		const hi = row("hi", { network: { min: null, max: "9.0" } });
		expect(orderRows([lo, hi], ctl({ network: { version: "8.0" } })).first.id).toBe("lo");
		expect(orderRows([hi, lo], ctl({ network: { version: "8.0" } })).first.id).toBe("hi");
	});

	test("tie-break: identical ranges go by table order", () => {
		const a = row("a", { network: { min: "7.0", max: null } });
		const b = row("b", { network: { min: "7.0", max: null } });
		expect(orderRows([a, b], ctl({ network: { version: "8.0" } })).first.id).toBe("a");
		expect(orderRows([b, a], ctl({ network: { version: "8.0" } })).first.id).toBe("b");
		const x = row("x");
		const y = row("y");
		expect(orderRows([x, y], ctl()).first.id).toBe("x");
		expect(orderRows([y, x], ctl()).first.id).toBe("y");
	});

	test("out of range above: a version past every bounded row falls to the unbounded row, then to the rest", () => {
		const old = row("old", { network: { min: "7.0", max: "8.0" } });
		const open = row("open");
		const r = orderRows([old, open], ctl({ network: { version: "9.0" } }));
		expect(r.first.id).toBe("open");
		expect(r.reason).toBe("range-match");
		expect(ids(r.walk)).toEqual(["open", "old"]);
	});

	test("out of range below: a version under every floor with no unbounded row starts at the newest row", () => {
		const new1 = row("new1", { network: { min: "9.0", max: null } });
		const new2 = row("new2", { network: { min: "8.0", max: null } });
		const r = orderRows([new1, new2], ctl({ network: { version: "5.0" } }));
		expect(r.reason).toBe("newest");
		expect(ids(r.walk)).toEqual(["new1", "new2"]);
	});

	test("an unknown version starts at the newest row unless an unbounded row covers it", () => {
		const bounded = [row("new", { network: { min: "9.0", max: null } }), row("old", { network: { min: "7.0", max: "9.0" } })];
		const r1 = orderRows(bounded, ctl());
		expect(r1.reason).toBe("newest");
		expect(ids(r1.walk)).toEqual(["new", "old"]);
		const r2 = orderRows([...bounded, row("open")], ctl());
		expect(r2.reason).toBe("range-match");
		expect(r2.first.id).toBe("open");
		expect(ids(r2.walk)).toEqual(["open", "new", "old"]);
	});

	test("unknown surface: only any-surface rows cover; with none, the walk starts at the newest row", () => {
		const t = [row("os", { surface: "unifi-os" }), row("sa", { surface: "standalone" })];
		const r = orderRows(t, ctl({ surface: null }));
		expect(r.reason).toBe("newest");
		expect(ids(r.walk)).toEqual(["os", "sa"]);
		expect(orderRows([...t, row("any")], ctl({ surface: null })).first.id).toBe("any");
	});

	test("rows are skipped with a reason: not-ready, lane-unavailable, lane-confined", () => {
		const t = [
			row("ok"),
			row("held", { ready: false }),
			row("off", { lane: "official" }),
			row("fam", { family: "other" }),
			row("lane", { lane: "official", family: "x" })
		];
		const r = orderRows(t, ctl(), { lanes: { official: false, legacy: true }, confine: { family: "x" } });
		expect(ids(r.walk)).toEqual(["ok"]);
		expect(r.skipped).toEqual([
			{ id: "held", reason: "not-ready" },
			{ id: "off", reason: "lane-unavailable" },
			{ id: "fam", reason: "lane-confined" },
			{ id: "lane", reason: "lane-unavailable" }
		]);
		const r2 = orderRows(t, ctl(), { confine: { lane: "official" } });
		expect(ids(r2.walk)).toEqual(["off", "lane"]);
		expect(r2.skipped.filter((s) => s.reason === "lane-confined").map((s) => s.id)).toEqual(["ok", "fam"]);
	});

	test("every lane is usable and nothing is confined by default", () => {
		const r = orderRows([row("l"), row("o", { lane: "official" })], ctl());
		expect(ids(r.walk)).toEqual(["l", "o"]);
		expect(r.skipped).toEqual([]);
	});

	test("no candidate row: first is null, the walk is empty and the reason says why", () => {
		const r = orderRows([row("held", { ready: false })], ctl());
		expect(r.first).toBe(null);
		expect(r.walk).toEqual([]);
		expect(r.reason).toBe("none");
	});

	test("the input is never reordered or mutated", () => {
		const t = [...TABLE];
		const copy = [...t];
		orderRows(t, ctl({ network: { version: "7.5" } }));
		expect(t).toEqual(copy);
	});

	test("a two-bounded row (7.4 up to 10.0) beats an any-version row inside its range and loses to it at the exclusive max", () => {
		const v2 = row("v2", { network: { min: "7.4", max: "10.0" }, surface: "unifi-os" });
		const stat = row("stat");
		expect(orderRows([v2, stat], ctl({ network: { version: "9.3" } })).first.id).toBe("v2");
		const r = orderRows([v2, stat], ctl({ network: { version: "10.0" } }));
		expect(r.first.id).toBe("stat");
		expect(ids(r.walk)).toEqual(["stat", "v2"]);
	});
});

describe("selection over the real table", () => {
	test("admins.list on Network 9.3 / UniFi OS starts at the v2 row; with no version the any-version rows cover, so table order picks stat-admin", () => {
		const known = orderRows(rowsForOp("admins.list"), ctl({ network: { version: "9.3" } }));
		expect(known.first.id).toBe("admins.list@legacy:v2-user");
		const unknown = orderRows(rowsForOp("admins.list"), ctl());
		expect(unknown.first.id).toBe("admins.list@legacy:stat-admin");
		expect(unknown.skipped.map((s) => s.id)).toEqual(["admins.list@legacy:console-users"]);
	});

	test("admins.list on 10.x / UniFi OS still starts at v2-user (ranges are never narrowed from a refusal), then walks stat-admin, sitemgr, rest-admin", () => {
		const r = orderRows(rowsForOp("admins.list"), ctl({ network: { version: "10.0.162" } }));
		expect(r.first.id).toBe("admins.list@legacy:v2-user");
		expect(r.reason).toBe("range-match");
		expect(ids(r.walk)).toEqual([
			"admins.list@legacy:v2-user",
			"admins.list@legacy:stat-admin",
			"admins.list@legacy:cmd-sitemgr",
			"admins.list@legacy:rest-admin"
		]);
	});

	test("radius.users.list picks the row by surface and the 7.4 floor", () => {
		const pick = (c) => orderRows(rowsForOp("radius.users.list"), c).first.id;
		expect(pick(ctl({ network: { version: "7.10" } }))).toBe("radius.users.list@legacy:v2-radius-users");
		expect(pick(ctl({ network: { version: "7.3" } }))).toBe("radius.users.list@legacy:rest-radiususer");
		expect(pick(ctl({ surface: "standalone", network: { version: "7.3" } }))).toBe("radius.users.list@legacy:rest-account");
		expect(pick(ctl({ surface: "standalone" }))).toBe("radius.users.list@legacy:rest-account");
	});

	test("dns.records.list on 10.x answers v2 first, official before it when the lane is usable", () => {
		const c = ctl({ network: { version: "10.0.162" } });
		expect(orderRows(rowsForOp("dns.records.list"), c).first.id).toBe("dns.records.list@official:dns-policies");
		const legacyOnly = orderRows(rowsForOp("dns.records.list"), c, { lanes: { official: false, legacy: true } });
		expect(ids(legacyOnly.walk)).toEqual(["dns.records.list@legacy:v2-static-dns", "dns.records.list@legacy:rest-static-dns"]);
	});

	test("every table row id is reachable from an unknown controller walk of its own op", () => {
		for (const op of new Set(Object.values(ROWS_BY_ID).map((r) => r.op))) {
			const all = rowsForOp(op);
			const r = orderRows(all, ctl());
			expect(r.walk.length + r.skipped.length, op).toBe(all.length);
		}
	});
});
