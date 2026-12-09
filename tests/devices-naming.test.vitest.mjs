/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/devices-naming.test.vitest.mjs
 *	@Date: 2026-12-09T09:20:00-08:00 (1796836800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T09:20:00-08:00 (1796836800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";
import { matchSection } from "../src/lib/devices/rules.mjs";
import * as rulesLib from "../src/lib/devices/rules.mjs";

// A MADE-UP naming convention for the tests — the library ships none. Documentation
// addresses (RFC 5737) and MACs (RFC 7042) only.
const MAC = "00:00:5e:00:53:0a";
const RULES = {
	sections: [
		{
			id: "camera",
			pattern: "\\bPOD(?<pod>\\d{1,3})\\.(?<slot>\\d{1,2})\\b",
			flags: "i",
			first: "pod",
			second: "slot",
			appliesTo: ["camera", "ap"],
			ip: { third: "first", fourth: "second", fourthOffset: 40 }
		},
		{
			id: "recorder",
			pattern: "^REC(\\d{1,3}|X)\\b",
			flags: "i",
			first: 1,
			aliases: { X: 100 },
			appliesTo: ["nvr"],
			ip: { third: "first", fourth: 60 }
		},
		{ id: "bare", pattern: "\\bDESK(\\d{2})\\b", first: 1 }
	]
};

let unifi;
let fetch;
beforeAll(async () => {
	fetch = mockFetch(officialRoutes());
	unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
});
afterAll(async () => {
	// Pure leaves: nothing was sent to the controller.
	expect(fetch.calls).toHaveLength(0);
	await unifi.slothlet.shutdown();
});

const camera = (name, extra = {}) => ({
	_id: "b1a2b3c4d5e6f7a8b9c0d1e2",
	mac: MAC,
	ip: "198.51.100.55",
	model: "UVC-G4-Pro",
	name,
	...extra
});

describe("devices.rules.validate", () => {
	test("accepts the documented shape", async () => {
		expect(await unifi.devices.rules.validate(RULES)).toEqual({ ok: true, rules: 3 });
		expect(await unifi.devices.rules.validate({ sections: [{ id: "a", pattern: "x" }], ip: { prefix: "198.51" } })).toEqual({
			ok: true,
			rules: 1
		});
	});

	const ok = { id: "a", pattern: "A-(\\d+)", first: 1 };
	test.each([
		["no rules at all", undefined, /rules must be an object/],
		["an array", [], /rules must be an object/],
		["no sections", {}, /sections must be a non-empty array/],
		["an empty sections array", { sections: [] }, /sections must be a non-empty array/],
		["an unknown top-level key", { sections: [ok], defaults: true }, /defaults is not a known key/],
		["an unknown rule key", { sections: [{ ...ok, extra: 1 }] }, /sections\[0\]\.extra is not a known key/],
		["a duplicate id", { sections: [ok, ok] }, /sections\[1\]\.id "a" is used twice/],
		["an empty id", { sections: [{ ...ok, id: "" }] }, /sections\[0\]\.id/],
		["a bad regular expression", { sections: [{ ...ok, pattern: "(" }] }, /sections\[0\]\.pattern is not a valid regular expression/],
		["a too-long pattern", { sections: [{ ...ok, pattern: "a".repeat(201) }] }, /at most 200 characters/],
		["a nested quantifier", { sections: [{ id: "a", pattern: "(a+)+$" }] }, /backtracking risk/],
		["a global flag", { sections: [{ ...ok, flags: "g" }] }, /sections\[0\]\.flags/],
		["a repeated flag", { sections: [{ ...ok, flags: "ii" }] }, /sections\[0\]\.flags/],
		["a capture index the pattern lacks", { sections: [{ ...ok, first: 2 }] }, /sections\[0\]\.first must name a capture group/],
		["a capture name the pattern lacks", { sections: [{ ...ok, second: "nope" }] }, /sections\[0\]\.second must name a capture group/],
		["an alias outside 0-255", { sections: [{ ...ok, aliases: { X: 300 } }] }, /sections\[0\]\.aliases\.X/],
		["an unknown appliesTo kind", { sections: [{ ...ok, appliesTo: ["router"] }] }, /sections\[0\]\.appliesTo/],
		[
			"an ip block using a capture the rule lacks",
			{ sections: [{ ...ok, ip: { third: "first", fourth: "second" } }] },
			/sections\[0\]\.ip\.fourth/
		],
		["a literal octet above 255", { sections: [{ ...ok, ip: { third: 1, fourth: 300 } }] }, /sections\[0\]\.ip\.fourth/],
		["a fractional fourthOffset", { sections: [{ ...ok, ip: { third: 1, fourth: 2, fourthOffset: 1.5 } }] }, /fourthOffset/],
		["a prefix that is not two octets", { sections: [ok], ip: { prefix: "198" } }, /ip\.prefix/],
		["a prefix octet above 255", { sections: [ok], ip: { prefix: "198.999" } }, /ip\.prefix/]
	])("rejects %s", async (_label, rules, message) => {
		await expect(unifi.devices.rules.validate(rules)).rejects.toMatchObject({
			code: "VALIDATION_RULES_INVALID",
			message: expect.stringMatching(message)
		});
	});
});

describe("devices.section.parse", () => {
	test("splits a name by the first matching rule, with numbers, named groups and the rest", async () => {
		const section = await unifi.devices.section.parse("pod100.07 Lobby", RULES, { kind: "camera" });
		expect(section).toMatchObject({ rule: "camera", id: "pod100.07", first: 100, second: 7, rest: "Lobby", name: "pod100.07 Lobby" });
		expect(section.groups).toEqual({ pod: "100", slot: "07" });
	});

	test("rules are tried in order and no rule means null — there is no default convention", async () => {
		expect(await unifi.devices.section.parse("DESK12", RULES)).toMatchObject({ rule: "bare", first: 12, second: null });
		expect(await unifi.devices.section.parse("Lobby camera", RULES)).toBeNull();
		expect(await unifi.devices.section.parse("front door", RULES)).toBeNull();
	});

	test("appliesTo is honoured through options.kind and options.row", async () => {
		expect(await unifi.devices.section.parse("REC100", RULES, { kind: "nvr" })).toMatchObject({ rule: "recorder", first: 100 });
		expect(await unifi.devices.section.parse("REC100", RULES, { kind: "camera" })).toBeNull();
		expect(await unifi.devices.section.parse("REC100", RULES)).toBeNull();
		expect(await unifi.devices.section.parse("REC100", RULES, { row: { model: "UNVR" } })).toMatchObject({ rule: "recorder" });
		expect(await unifi.devices.section.parse("REC100", RULES, { row: { model: "UVC-G4-Pro" } })).toBeNull();
	});

	test("an alias stands for a number; a non-numeric capture with no alias skips the rule instead of yielding NaN", async () => {
		expect(await unifi.devices.section.parse("recx", RULES, { kind: "nvr" })).toMatchObject({ rule: "recorder", first: 100 });
		const loose = {
			sections: [
				{ id: "r", pattern: "^REC(\\w)", first: 1 },
				{ id: "fallback", pattern: "REC" }
			]
		};
		// unifi-cli's NVRSection did parseInt(firstChar) and warned on NaN; here the first rule is skipped and the next one answers.
		expect(await unifi.devices.section.parse("RECZ", loose)).toMatchObject({ rule: "fallback", first: null });
	});

	test("a capture above 255 skips the rule", async () => {
		const rules = { sections: [{ id: "n", pattern: "N(\\d{3})", first: 1 }] };
		expect(await unifi.devices.section.parse("N255", rules)).toMatchObject({ first: 255 });
		expect(await unifi.devices.section.parse("N256", rules)).toBeNull();
	});

	test("the pattern is compiled from data and never reaches RegExp unescaped through a rule's id or alias", async () => {
		// unifi-cli's section(name, type) built `new RegExp(`\\b${type}-…`)` from its argument unescaped.
		const rules = { sections: [{ id: ".*", pattern: "A-(\\d)", first: 1 }] };
		expect(await unifi.devices.section.parse("A-1", rules)).toMatchObject({ rule: ".*", first: 1 });
		expect(await unifi.devices.section.parse("B-1", rules)).toBeNull();
	});

	test("a name must be a string of at most 256 characters", async () => {
		await expect(unifi.devices.section.parse(42, RULES)).rejects.toMatchObject({ code: "VALIDATION_NAME_REQUIRED" });
		await expect(unifi.devices.section.parse("a".repeat(257), RULES)).rejects.toMatchObject({ code: "VALIDATION_NAME_TOO_LONG" });
		expect(await unifi.devices.section.parse("a".repeat(256), RULES)).toBeNull();
	});

	test("invalid rules fail before the name is read", async () => {
		await expect(unifi.devices.section.parse("POD100.07", { sections: "x" })).rejects.toMatchObject({ code: "VALIDATION_RULES_INVALID" });
	});

	test("options.row must be an object", async () => {
		await expect(unifi.devices.section.parse("x", RULES, { row: "usw" })).rejects.toMatchObject({ code: "VALIDATION_ROW_REQUIRED" });
	});
});

describe("devices.ip.target", () => {
	test("legacy row: prefix from the current address, third = first, fourth = second + the rule's offset", async () => {
		const result = await unifi.devices.ip.target(camera("POD100.07 Lobby"), RULES);
		expect(result).toMatchObject({ ip: "198.51.100.47", rule: "camera", reason: null });
		expect(result.section).toMatchObject({ first: 100, second: 7 });
	});

	test("official row: the same answer from ipAddress and a product name", async () => {
		const row = {
			id: "b1a2b3c4-d5e6-4f7a-8b9c-1a2b3c4d5e6f",
			macAddress: MAC,
			ipAddress: "198.51.100.55",
			model: "U7-Pro",
			name: "POD100.07"
		};
		expect(await unifi.devices.ip.target(row, RULES)).toMatchObject({ ip: "198.51.100.47" });
	});

	test("an explicit prefix needs no current address and wins over it", async () => {
		const rules = { ...RULES, ip: { prefix: "203.0" } };
		expect(await unifi.devices.ip.target(camera("POD113.07"), rules)).toMatchObject({ ip: "203.0.113.47" });
		expect(await unifi.devices.ip.target(camera("POD113.07", { ip: undefined }), rules)).toMatchObject({ ip: "203.0.113.47" });
	});

	test("options.offsets overrides a rule's fourthOffset by rule id", async () => {
		expect(await unifi.devices.ip.target(camera("POD100.07"), RULES, { offsets: { camera: 0 } })).toMatchObject({ ip: "198.51.100.7" });
		expect(await unifi.devices.ip.target(camera("POD100.07"), RULES, { offsets: { camera: 50 } })).toMatchObject({ ip: "198.51.100.57" });
	});

	test("a literal fourth octet and an alias: the recorder rule, only for an NVR", async () => {
		const nvr = (name) => ({ mac: MAC, ip: "198.51.100.9", model: "UNVR", name });
		expect(await unifi.devices.ip.target(nvr("REC100"), RULES)).toMatchObject({ ip: "198.51.100.60", rule: "recorder" });
		expect(await unifi.devices.ip.target(nvr("RECX"), RULES)).toMatchObject({ ip: "198.51.100.60" });
		// The same name on a camera gets no recorder rule.
		expect(await unifi.devices.ip.target(camera("REC100"), RULES)).toMatchObject({ ip: null, reason: "no-section" });
	});

	// unifi-cli fix: targetIP() returned `${o1}.${o2}.${first}.${second + offset}` unchecked, so a unit plus
	// an offset above 254 became an invalid fourth octet, and unit 0 became a network address.
	test("a host octet outside 1-254 is out-of-range, never a malformed address", async () => {
		expect(await unifi.devices.ip.target(camera("POD100.99"), RULES)).toMatchObject({ ip: "198.51.100.139" });
		expect(await unifi.devices.ip.target(camera("POD100.99"), RULES, { offsets: { camera: 156 } })).toMatchObject({
			ip: null,
			reason: "out-of-range"
		});
		expect(await unifi.devices.ip.target(camera("POD100.99"), RULES, { offsets: { camera: 155 } })).toMatchObject({
			ip: "198.51.100.254"
		});
		expect(await unifi.devices.ip.target(camera("POD100.00"), RULES, { offsets: { camera: 0 } })).toMatchObject({
			ip: null,
			reason: "out-of-range"
		});
		expect(await unifi.devices.ip.target(camera("POD100.05"), RULES, { offsets: { camera: -10 } })).toMatchObject({
			ip: null,
			reason: "out-of-range"
		});
	});

	test("a capture above 255 never reaches the address: the rule is skipped", async () => {
		const rules = { sections: [{ id: "n", pattern: "N(\\d{3})", first: 1, ip: { third: "first", fourth: 5 } }] };
		expect(await unifi.devices.ip.target(camera("N256"), rules)).toMatchObject({ ip: null, reason: "no-section" });
	});

	test("says why there is no address", async () => {
		expect(await unifi.devices.ip.target(camera(undefined), RULES)).toMatchObject({ ip: null, reason: "no-name" });
		expect(await unifi.devices.ip.target(camera("Lobby"), RULES)).toMatchObject({ ip: null, reason: "no-section", section: null });
		expect(await unifi.devices.ip.target(camera("DESK12"), RULES)).toMatchObject({ ip: null, reason: "rule-has-no-ip", rule: "bare" });
		expect(await unifi.devices.ip.target(camera("POD100.07", { ip: undefined }), RULES)).toMatchObject({
			ip: null,
			reason: "no-current-ip"
		});
		expect(await unifi.devices.ip.target(camera("POD100.07", { ip: "not-an-ip" }), RULES)).toMatchObject({
			ip: null,
			reason: "no-current-ip"
		});
	});

	test("the convention is input: different rules, different address, and none means an error", async () => {
		const other = {
			sections: [{ id: "x", pattern: "LOT(\\d)/(\\d{3})", first: 1, second: 2, ip: { third: "second", fourth: "first", fourthOffset: 10 } }]
		};
		expect(await unifi.devices.ip.target(camera("LOT4/100"), other)).toMatchObject({ ip: "198.51.100.14" });
		expect(await unifi.devices.ip.target(camera("POD100.07"), other)).toMatchObject({ ip: null, reason: "no-section" });
		await expect(unifi.devices.ip.target(camera("POD100.07"), {})).rejects.toMatchObject({ code: "VALIDATION_RULES_INVALID" });
	});

	test("bad arguments", async () => {
		await expect(unifi.devices.ip.target(null, RULES)).rejects.toMatchObject({ code: "VALIDATION_ROW_REQUIRED" });
		await expect(unifi.devices.ip.target(camera("POD100.07"), RULES, { offsets: { camera: 1.5 } })).rejects.toMatchObject({
			code: "VALIDATION_OFFSET_INVALID"
		});
	});
});

describe("devices.rules.validate — the repeated-group guard", () => {
	const reject = async (pattern) =>
		expect(unifi.devices.rules.validate({ sections: [{ id: "a", pattern }] })).rejects.toMatchObject({
			code: "VALIDATION_RULES_INVALID",
			message: expect.stringMatching(/repeated group/)
		});

	// A repeated group whose body has a quantifier, a nested group or an alternation can backtrack exponentially.
	test.each([
		["a quantifier directly before the close", "(a+)+$"],
		["a braced quantifier", "(a{1,9}){1,9}$"],
		["an optional space after a quantified atom", "(\\w+\\s?)+$"],
		["a non-capturing group with an optional space", "(?:\\w+ ?)*$"],
		["an optional separator", "(\\d+-?)+$"],
		["a nested group", "((a))+$"],
		["a nested group with a quantifier", "((a+))+$"],
		["an alternation", "(a|aa)+$"],
		["a named group with an optional dot", "(?<x>\\w+\\.?)+$"],
		["an open-ended brace", "(\\d{2,})*X"],
		["a lookahead inside a repeated group", "(?:a(?=b)c)+"],
		["a p-escape without the u flag is the letter p, so this is a repeated quantified group", "(\\p{1,})+$"],
		["a u-escape without the u flag is the letter u", "(\\u{2,})+$"],
		["a fixed count over a body with a quantifier", "(\\w+){10}"],
		["a fixed count over an alternation", "(a|b){2}"]
	])("rejects %s", async (_label, pattern) => {
		await reject(pattern);
	});

	test.each([
		["a plain group", "\\bPOD(\\d{1,3})\\.(\\d{2})\\b"],
		["a fixed-count repeated group", "(\\d{2})+X"],
		["a repeated group of literals", "(?:AB)+X"],
		["an alternation that is not repeated", "^(\\d{1,3}|X)-Z"],
		["a quantifier inside a class", "[(+*?]+Z"],
		["an escaped paren and quantifier", "\\(\\w+\\)+Z"],
		["a quantified atom outside any group", "\\w+\\s?Z"],
		["a group made optional with ?", "(a|b)?X"],
		["an optional numeric suffix", "CAM(?:-\\d+)?"],
		["an optional group of ranges", "X(\\d{1,3}-)?Y"],
		["a group followed by {0,1}", "X(a|b){0,1}Y"],
		["a group followed by {1}", "X(a|b){1}Y"],
		["four unbounded quantifiers", "^.*.*.*.*X"],
		["a lazy quantified atom", "a+?b*?c"]
	])("accepts %s", async (_label, pattern) => {
		await expect(unifi.devices.rules.validate({ sections: [{ id: "a", pattern }] })).resolves.toMatchObject({ ok: true });
	});

	test("a pattern that does not compile reports the syntax error", async () => {
		await expect(unifi.devices.rules.validate({ sections: [{ id: "a", pattern: "((a+)+" }] })).rejects.toMatchObject({
			message: expect.stringMatching(/not a valid regular expression/)
		});
	});
});

describe("devices.section.parse and devices.ip.target — review fixes", () => {
	// A named group called `input`, `index` or `groups` must be read from the groups, not the match object.
	test("a group named like a match property is read as a group", async () => {
		const rules = { sections: [{ id: "g", pattern: "(?<input>\\d+)X(?<index>\\d+)", first: "input", second: "index" }] };
		expect(await unifi.devices.section.parse("12X34", rules)).toMatchObject({ first: 12, second: 34 });
	});

	// An escaped paren is text, not a group: `\(?<x>` has no group named x.
	test("an escaped paren does not declare a group", async () => {
		await expect(unifi.devices.rules.validate({ sections: [{ id: "a", pattern: "\\(?<x>\\d", first: "x" }] })).rejects.toMatchObject({
			code: "VALIDATION_RULES_INVALID",
			message: expect.stringMatching(/sections\[0\]\.first must name a capture group/)
		});
	});

	// Own properties only, and null options are no options.
	test("a rule id like a built-in property does not read an inherited offset", async () => {
		const rules = { sections: [{ id: "constructor", pattern: "POD(\\d{3})", first: 1, ip: { third: "first", fourth: 9 } }] };
		expect(await unifi.devices.ip.target(camera("POD100"), rules, { offsets: { other: 5 } })).toMatchObject({ ip: "198.51.100.9" });
	});

	test("null options are no options, and offsets must be an object", async () => {
		expect(await unifi.devices.ip.target(camera("POD100.07"), RULES, null)).toMatchObject({ ip: "198.51.100.47" });
		expect(await unifi.devices.section.parse("POD100.07", RULES, null)).toBeNull();
		for (const offsets of ["40", 40, []]) {
			await expect(unifi.devices.ip.target(camera("POD100.07"), RULES, { offsets })).rejects.toMatchObject({
				code: "VALIDATION_OFFSET_INVALID"
			});
		}
	});

	// `rest` is the name without the match itself, not without the first copy of the matched text.
	test("rest removes the match at its position", async () => {
		const rules = { sections: [{ id: "tail", pattern: "(?<=:)(\\d)", first: 1 }] };
		expect(await unifi.devices.section.parse("5:5", rules)).toMatchObject({ first: 5, rest: "5:" });
	});
});

describe("devices.rules.validate — flags, escapes and accepted shapes", () => {
	test("a p-escape with the u flag is one token, so a repeated property class is fine", async () => {
		await expect(unifi.devices.rules.validate({ sections: [{ id: "a", pattern: "(\\p{L})+X", flags: "u" }] })).resolves.toMatchObject({
			ok: true
		});
	});

	// The count-based cap is gone (the match time limit covers polynomial blow-up), so these are accepted.
	test.each([
		["five dot-stars", "^.*.*.*.*.*"],
		["a building-and-floor rule", "^(?:Bldg|B)\\s*(\\d+)\\s*-\\s*(\\d+)"],
		["a prefixed number with optional parts", "^[A-Z]+-(\\d+)(?:\\.(\\d+))?(?:\\s+.*)?$"],
		["a dotted quad", "(\\d{1,3}\\.){3}\\d{1,3}"],
		["a small fixed count over bounded quantifiers", "(a?){3}X"]
	])("accepts %s", async (_label, pattern) => {
		await expect(unifi.devices.rules.validate({ sections: [{ id: "a", pattern }] })).resolves.toMatchObject({ ok: true });
	});

	test.each([
		["a fixed count over an unbounded body", "(\\w+\\.){3}"],
		["a fixed count above 5", "(a?){9}X"],
		["a fixed count over a nested group", "((a)b?){2}"]
	])("still rejects %s", async (_label, pattern) => {
		await expect(unifi.devices.rules.validate({ sections: [{ id: "a", pattern }] })).rejects.toMatchObject({
			message: expect.stringMatching(/repeated group/)
		});
	});

	// \k<...> is a backreference only with the u flag or a named group; otherwise it is an identity escape and
	// what follows is ordinary pattern text.
	test("a \\k escape with no u flag and no named group does not hide a repeated group", async () => {
		await expect(unifi.devices.rules.validate({ sections: [{ id: "a", pattern: "\\k<(a+)+b>" }] })).rejects.toMatchObject({
			code: "VALIDATION_RULES_INVALID",
			message: expect.stringMatching(/repeated group/)
		});
	});

	test("a real named backreference is skipped as one token", async () => {
		await expect(unifi.devices.rules.validate({ sections: [{ id: "a", pattern: "(?<n>a)\\k<n>+X" }] })).resolves.toMatchObject({
			ok: true
		});
	});

	test("bounded quantifiers and lazy markers are not counted", async () => {
		const pattern = "a{1,3}b{2}c?d??e+?f*?g+h+";
		await expect(unifi.devices.rules.validate({ sections: [{ id: "a", pattern }] })).resolves.toMatchObject({ ok: true });
	});
});

describe("offsets and options.row", () => {
	test("options.offsets is validated before anything else, so a bad one never passes silently", async () => {
		for (const row of [camera(undefined), camera("Lobby"), camera("POD100.07", { ip: undefined })]) {
			await expect(unifi.devices.ip.target(row, RULES, { offsets: "x" })).rejects.toMatchObject({ code: "VALIDATION_OFFSET_INVALID" });
		}
	});

	test("options.row must not be an array", async () => {
		await expect(unifi.devices.section.parse("x", RULES, { row: [] })).rejects.toMatchObject({ code: "VALIDATION_ROW_REQUIRED" });
	});
});

describe("the match time limit", () => {
	const name = (length) => "x".repeat(length);
	// Shapes the scanner does not (and cannot) reject; each is slow on a non-matching name.
	const SLOW = [
		["an optional-dot chain", `^${".?".repeat(26)}!`, name(60)],
		["an optional-word chain", `^${"\\w?".repeat(26)}!`, name(60)],
		["unanchored dot-stars", ".*.*.*.*X", "a".repeat(128)],
		["ranged quantifiers", `^${".{0,300}".repeat(7)}!`, name(40)]
	];
	const slowRules = (pattern) => ({ sections: [{ id: "slow", pattern, ip: { third: 100, fourth: 9 } }] });

	test.each(SLOW)(
		"%s: the rule is skipped as pattern-timeout, quickly",
		async (_label, pattern, input) => {
			const started = Date.now();
			const detail = await unifi.devices.section.parse(input, slowRules(pattern), { detail: true });
			expect(Date.now() - started).toBeLessThan(1500);
			expect(detail).toEqual({ section: null, skipped: [{ rule: "slow", reason: "pattern-timeout" }] });
		},
		20000
	);

	test.each(SLOW)(
		"%s: devices.ip.target reports pattern-timeout",
		async (_label, pattern, input) => {
			const started = Date.now();
			const result = await unifi.devices.ip.target(camera(input), slowRules(pattern));
			expect(Date.now() - started).toBeLessThan(1500);
			expect(result).toMatchObject({
				ip: null,
				reason: "pattern-timeout",
				section: null,
				skipped: [{ rule: "slow", reason: "pattern-timeout" }]
			});
		},
		20000
	);

	// A timeout makes the answer unknown: no later rule may answer, or the address would change with machine load.
	test("a timed-out rule stops the search: a later rule that would match gives no answer", async () => {
		const rules = { sections: [{ id: "slow", pattern: `^${".?".repeat(26)}!` }, ...RULES.sections] };
		const input = "POD100.07 " + name(40);
		const detail = await unifi.devices.section.parse(input, rules, { detail: true, kind: "camera" });
		expect(detail).toEqual({ section: null, skipped: [{ rule: "slow", reason: "pattern-timeout" }] });
		expect(await unifi.devices.section.parse(input, rules, { kind: "camera" })).toBeNull();
		const result = await unifi.devices.ip.target(camera(input), rules);
		expect(result).toMatchObject({
			ip: null,
			rule: "slow",
			section: null,
			reason: "pattern-timeout",
			skipped: [{ rule: "slow", reason: "pattern-timeout" }]
		});
		// The same rules answer from the later rule when the name lets the slow rule finish.
		expect(await unifi.devices.ip.target(camera("POD100.07"), rules, { timeoutMs: 1000 })).toMatchObject({
			ip: "198.51.100.47",
			rule: "camera",
			reason: null,
			skipped: []
		});
	}, 20000);

	// timeoutMs is one budget per name, not per rule: six rules that each fit the budget but not together run out inside the later ones.
	// The budget is per name, not per rule. Deterministic: six fake regexes that each busy-wait 60 ms and match nothing, with a 200 ms budget.
	// A per-rule limit never trips (60 < 200); a per-name budget runs out in the fourth rule.
	test("timeoutMs is the budget for the whole name, not for each rule", () => {
		const waiter = () => ({
			exec() {
				const end = performance.now() + 60;
				while (performance.now() < end) {
					// busy wait
				}
				return null;
			}
		});
		const compiled = {
			sections: Array.from({ length: 6 }, (_, i) => ({
				id: `r${i}`,
				regex: waiter(),
				first: undefined,
				second: undefined,
				aliases: new Map(),
				appliesTo: null,
				ip: null
			})),
			ipPrefix: null
		};
		const result = matchSection("some name", compiled, { timeoutMs: 200 });
		expect(result.section).toBeNull();
		expect(result.skipped).toHaveLength(1);
		expect(result.skipped[0].rule).not.toBe("r0");
		expect(result.skipped[0].reason).toBe("pattern-timeout");
	}, 10000);

	// The decision after a watchdog timeout, as a table (the states are races, so the table is the deterministic test).
	test.each([
		["a rule was executing: that rule, timed out", { running: 2, last: 2, i: 3 }, 5, 0, { index: 2, timedOut: true }],
		["the walk had passed the end: every rule ran, none matched", { running: -1, last: 4, i: 5 }, 5, 0, { index: 5, timedOut: false }],
		["between rules: the last rule that started", { running: -1, last: 2, i: 3 }, 5, 1, { index: 2, timedOut: true }],
		["no rule started in this call: where the scan began", { running: -1, last: -1, i: 1 }, 5, 1, { index: 1, timedOut: true }],
		[
			"the last rule started before this scan's start: where the scan began",
			{ running: -1, last: 0, i: 2 },
			5,
			2,
			{ index: 2, timedOut: true }
		]
	])("resolveTimeout: %s", (_label, state, length, start, expected) => {
		expect(rulesLib.resolveTimeout(state, length, start)).toEqual(expected);
	});

	// A pattern that cannot finish: the call only returns when the budget runs out, so the elapsed time (never shorter than
	// the budget, whatever the load) shows which budget the leaf passed on.
	test("the leaves pass timeoutMs through to the match", async () => {
		const rules = { sections: [{ id: "hang", pattern: `^${".?".repeat(60)}!`, ip: { third: 100, fourth: 9 } }] };
		let started = Date.now();
		const parsed = await unifi.devices.section.parse(name(60), rules, { detail: true, timeoutMs: 400 });
		expect(Date.now() - started).toBeGreaterThanOrEqual(350);
		expect(parsed.skipped).toEqual([{ rule: "hang", reason: "pattern-timeout" }]);
		started = Date.now();
		const targeted = await unifi.devices.ip.target(camera(name(60)), rules, { timeoutMs: 400 });
		expect(Date.now() - started).toBeGreaterThanOrEqual(350);
		expect(targeted).toMatchObject({ ip: null, reason: "pattern-timeout" });
	}, 30000);

	// A timeout that fires right after the last rule finished used to surface as a TypeError (the scan index was one past the end).
	// Only the shape is asserted, never the timing: near-budget rules, the final one cheap and never matching.
	test("a timeout near the end of the rule list never throws", async () => {
		const input = name(40);
		const iterations = 1000;
		for (let i = 0; i < iterations; i += 1) {
			const copies = 1 + (i % 5);
			const atoms = 18 + (i % 3);
			const timeoutMs = 10 + (i % 7);
			const sections = Array.from({ length: copies }, (_, k) => ({ id: `r${k}`, pattern: `^${".?".repeat(atoms)}!${i}-${k}` }));
			sections.push({ id: "last", pattern: `\\bnomatch${i}\\b` });
			const ids = new Set(sections.map((section) => section.id));
			const rules = { sections };
			if (i % 2 === 0) {
				const detail = await unifi.devices.section.parse(input, rules, { detail: true, timeoutMs });
				expect(detail.section).toBeNull();
				expect(detail.skipped.length).toBeLessThanOrEqual(1);
				for (const skipped of detail.skipped) {
					expect(ids.has(skipped.rule)).toBe(true);
					expect(skipped.reason).toBe("pattern-timeout");
				}
			} else {
				const result = await unifi.devices.ip.target(camera(input), rules, { timeoutMs });
				expect(result.ip).toBeNull();
				expect(["no-section", "pattern-timeout"]).toContain(result.reason);
				expect(result.skipped.length).toBeLessThanOrEqual(1);
				for (const skipped of result.skipped) expect(ids.has(skipped.rule)).toBe(true);
			}
		}
	}, 180000);

	test("without detail, parse still answers the section or null", async () => {
		expect(await unifi.devices.section.parse(name(60), slowRules(`^${".?".repeat(26)}!`))).toBeNull();
		expect(await unifi.devices.section.parse("POD100.07", RULES, { kind: "camera" })).toMatchObject({ rule: "camera" });
	}, 20000);

	test("a normal rule is not skipped, and skipped is empty", async () => {
		const detail = await unifi.devices.section.parse("POD100.07", RULES, { kind: "camera", detail: true });
		expect(detail.skipped).toEqual([]);
		expect(detail.section).toMatchObject({ rule: "camera" });
	});

	test("timeoutMs is an integer from 10 to 1000", async () => {
		for (const timeoutMs of [0, -1, 1, 9, 1.5, "50", 1001, Number.NaN, null]) {
			await expect(unifi.devices.section.parse("POD100.07", RULES, { timeoutMs })).rejects.toMatchObject({
				code: "VALIDATION_TIMEOUT_INVALID"
			});
			await expect(unifi.devices.ip.target(camera("POD100.07"), RULES, { timeoutMs })).rejects.toMatchObject({
				code: "VALIDATION_TIMEOUT_INVALID"
			});
		}
		expect(await unifi.devices.section.parse("POD100.07", RULES, { kind: "camera", timeoutMs: 1000 })).toMatchObject({ rule: "camera" });
		expect(await unifi.devices.ip.target(camera("POD100.07"), RULES, { timeoutMs: 10 })).toBeTruthy();
	});

	test("a larger limit lets a slower match finish", async () => {
		// ~100 ms of work at the default limit of 50 ms times out; with 1000 ms it completes as a plain no-match.
		const rules = { sections: [{ id: "slow", pattern: `^${".?".repeat(22)}!` }] };
		const result = await unifi.devices.section.parse(name(30), rules, { detail: true, timeoutMs: 1000 });
		expect(result).toEqual({ section: null, skipped: [] });
	}, 20000);
});

describe("scanner blind spots and long names", () => {
	test.each([
		["an escaped paren before the named-group look-alike", "\\(?<b>\\k<(a+)+b>"],
		["a character class holding the look-alike", "[(?<x]\\k<(a+)+b>"]
	])("a named-group look-alike inside text does not enable \\k: %s", async (_label, pattern) => {
		await expect(unifi.devices.rules.validate({ sections: [{ id: "a", pattern }] })).rejects.toMatchObject({
			code: "VALIDATION_RULES_INVALID",
			message: expect.stringMatching(/repeated group/)
		});
	});

	test("a real named group still lets \\k be a backreference token", async () => {
		await expect(unifi.devices.rules.validate({ sections: [{ id: "a", pattern: "(?<b>a)\\k<b>+X" }] })).resolves.toMatchObject({
			ok: true
		});
	});

	test("devices.ip.target answers name-too-long for an over-long row name; parse still throws", async () => {
		const long = "a".repeat(257);
		expect(await unifi.devices.ip.target(camera(long), RULES)).toMatchObject({
			ip: null,
			reason: "name-too-long",
			section: null,
			skipped: []
		});
		await expect(unifi.devices.section.parse(long, RULES)).rejects.toMatchObject({ code: "VALIDATION_NAME_TOO_LONG" });
	});
});
