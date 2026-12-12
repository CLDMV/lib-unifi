/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/devices/rules.mjs
 *	@Date: 2026-12-09T09:20:00-08:00 (1796836800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T18:30:11-08:00 (1797042611)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { Script, createContext } from "node:vm";
import { ValidationError } from "../errors.mjs";
import { parseIpv4, prefixOctets } from "../ipv4.mjs";
import { classifyDevice } from "./classify.mjs";
import { readDevice } from "./row.mjs";

/**
 * @fileoverview The naming rules: how a device's name is split into sections
 * and how a section becomes a target IP address. Both are SITE-SPECIFIC, so
 * they are input — the library ships no default rules and no default
 * convention; the caller passes a rules object, validated here.
 *
 * ```js
 * const rules = {
 *   sections: [
 *     {
 *       id: "camera",                                  // unique, names the rule in results
 *       pattern: "\\bPOD(?<pod>\\d{1,3})\\.(?<slot>\\d{1,2})\\b", // a JS regular expression source
 *       flags: "i",                                    // optional; any of i m s u
 *       first: "pod",                                  // optional: the capture (name or 1-based index) read as the first number
 *       second: "slot",                                // optional: the capture read as the second number
 *       aliases: { X: 100 },                           // optional: a capture string that stands for a number (case-insensitive)
 *       appliesTo: ["camera", "ap"],                   // optional: only try this rule for these device kinds
 *       ip: { third: "first", fourth: "second", fourthOffset: 40 } // optional: how a match becomes an address
 *     }
 *   ],
 *   ip: { prefix: "from-current" }                     // optional: "from-current" (default) or "a.b"
 * };
 * ```
 *
 * Rules are tried in order and the first that matches wins. A `first` /
 * `second` capture must read as an integer 0-255 (decimal digits, or an alias);
 * a rule whose capture does not is skipped, not an error — unifi-cli's
 * `parseInt` returned NaN there. `third` and `fourth` are `"first"`,
 * `"second"` or a literal 0-255; the target is `<prefix>.<third>.<fourth>`,
 * where the prefix is the first two octets of the device's current address
 * (`"from-current"`, what unifi-cli did) or an explicit `"a.b"`. `fourth` plus
 * `fourthOffset` must land on 1-254 (a /24 host octet);
 * unifi-cli's `targetIP` emitted a fourth octet of 350 without complaint.
 *
 * The pattern is compiled from caller data, so it runs under two guards.
 *
 * The scanner is a cheap first check at validation time. It checks exactly
 * this: the pattern is at most 200 characters; the flags are `i`, `m`, `s` or
 * `u` (no `g`/`y`); the pattern compiles; and it has no repeated group whose
 * body contains a quantifier, a nested group or a `|`. A repeated group is a
 * group followed by `*`, `+`, `{n,}`, `{n,m}` (m > 1) or `{n}` (n > 1); a group
 * followed by `?`, `{0,1}` or `{1}` runs at most once and is not a repeat, and a
 * small fixed count (`{n}`, n up to 5) over a body that has only bounded
 * quantifiers is allowed (`(\d{1,3}\.){3}`). Quantifiers inside character classes
 * and escaped characters are text; `\p{..}`, `\P{..}`, `\u{..}` and `\k<..>`
 * are one token only with the `u` flag (`\k<..>` also when the pattern declares a
 * named group), otherwise the backslash escapes one character. That rejects the
 * classic exponential shapes. It does NOT catch the rest: a chain of optional
 * atoms (`.?.?.?...`), ranged quantifiers with large bounds, or several
 * unbounded quantifiers in an unanchored pattern are all slow and all pass.
 *
 * The time limit is what bounds everything else. The matching of one name
 * against the applicable rules runs in ONE call into a reused `node:vm`
 * context with a timeout, so `options.timeoutMs` (default 50, an integer from
 * 10 to 1000) is the budget for the whole name, not for each rule, and the
 * fixed cost is about one watchdog per name. If the budget runs out the answer
 * is unknown: the search stops at the rule at which it stopped (the one running, or the next one if the budget ran out between rules), which is reported
 * as skipped with reason `pattern-timeout`; it is never thrown, never counted
 * as a match, and no later rule is tried (a later, looser rule answering would
 * make the result depend on machine load). The worst case for one pass over a
 * site is `timeoutMs` times the number of devices (50 ms and 500 devices is
 * 25 s of blocked event loop if every name hits the limit), in pieces of at most
 * `timeoutMs`. The name is at most 256 characters. Rules belong to the
 * operator, not to an untrusted party.
 */

const KINDS = new Set(["ap", "switch", "gateway", "camera", "nvr", "other", "unknown"]);
const RULE_KEYS = new Set(["id", "pattern", "flags", "first", "second", "aliases", "appliesTo", "ip"]);
const IP_KEYS = new Set(["third", "fourth", "fourthOffset"]);
const MAX_PATTERN = 200;
const MAX_NAME = 256;
const MAX_RULES = 50;
const DEFAULT_TIMEOUT_MS = 50;
const MIN_TIMEOUT_MS = 10;
const MAX_TIMEOUT_MS = 1000;

// One reused context: a null-prototype global carrying only the regex and the name for the call.
const MATCH_CONTEXT = createContext(Object.create(null));
// One call per name: the script walks the rule regexes from index `i`. `running` is the rule being executed (-1 between
// rules) and `last` the one most recently started, so a timeout can name a rule that really ran, and a timeout that
// lands after the final rule finished (`i` past the end) is told apart from one that cut a rule short.
const MATCH_SCRIPT = new Script(
	"(function () { for (; i < list.length; i++) { last = i; running = i; const m = list[i].exec(s); running = -1; if (m) return m; } return null; })()"
);

/**
 * Decides what a watchdog timeout means, from the scan state the script left in the context. Exported for tests only
 * (it is not part of the api).
 * - a rule was executing (`running >= 0`): that rule, timed out;
 * - the walk had passed the end (`i >= length`): every rule ran and none matched, so the answer is known, not timed out;
 * - the timer fired between rules: the last rule that started (`last`, when it started in this scan), else `start`;
 *   the timeout is reported at the rule where the search stopped.
 * @param {{ running: number, last: number, i: number }} state
 * @param {number} length how many regexes the scan walks
 * @param {number} start the index the scan began at
 * @returns {{ index: number, timedOut: boolean }}
 */
export function resolveTimeout({ running, last, i }, length, start) {
	if (running >= 0) return { index: running, timedOut: true };
	if (i >= length) return { index: length, timedOut: false };
	return { index: last >= start ? last : start, timedOut: true };
}

/**
 * Runs the regexes in order from `start` against `name` under one time limit.
 * @param {RegExp[]} regexes
 * @param {string} name
 * @param {number} start index of the first regex to try
 * @param {number} timeoutMs
 * @returns {{ found: RegExpExecArray|null, index: number, timedOut: boolean }} `index` is the regex that matched, or the one running (or last started) when the limit hit; when the limit hit only after the last regex had finished without a match, `timedOut` is false and `index` is `regexes.length`
 */
function timedScan(regexes, name, start, timeoutMs) {
	MATCH_CONTEXT.list = regexes;
	MATCH_CONTEXT.s = name;
	MATCH_CONTEXT.i = start;
	MATCH_CONTEXT.running = -1;
	MATCH_CONTEXT.last = -1;
	try {
		const found = MATCH_SCRIPT.runInContext(MATCH_CONTEXT, { timeout: timeoutMs });
		return { found, index: MATCH_CONTEXT.i, timedOut: false };
	} catch (error) {
		if (error?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT") {
			const { index, timedOut } = resolveTimeout(MATCH_CONTEXT, regexes.length, start);
			return { found: null, index, timedOut };
		}
		throw error;
	} finally {
		MATCH_CONTEXT.list = undefined;
		MATCH_CONTEXT.s = undefined;
		MATCH_CONTEXT.i = undefined;
		MATCH_CONTEXT.running = undefined;
		MATCH_CONTEXT.last = undefined;
	}
}

/**
 * Reads and validates `options.timeoutMs`.
 * @param {object|null|undefined} options
 * @returns {number}
 * @throws {ValidationError} `VALIDATION_TIMEOUT_INVALID`
 */
export function readTimeout(options) {
	if (!options || options.timeoutMs === undefined) return DEFAULT_TIMEOUT_MS;
	const value = options.timeoutMs;
	if (!Number.isInteger(value) || value < MIN_TIMEOUT_MS || value > MAX_TIMEOUT_MS) {
		throw new ValidationError(
			"VALIDATION_TIMEOUT_INVALID",
			`options.timeoutMs must be an integer from ${MIN_TIMEOUT_MS} to ${MAX_TIMEOUT_MS}`
		);
	}
	return value;
}

/**
 * Checks a pattern (already known to compile) for a risky repeated group: a group followed by a
 * repeating quantifier whose body contains a quantifier, a nested group or an alternation. A small
 * scanner, not a regular expression: it skips escapes and character classes, tracks one frame per
 * open group, and treats a `?` right after a quantifier as the lazy marker. A small fixed count
 * (`{n}`, n up to 5) over a body with only bounded quantifiers is allowed. It is a cheap first
 * check; the match time limit is the real defence.
 * @param {string} pattern
 * @param {string} flags
 * @returns {boolean} true when the pattern has a risky repeated group
 */
function hasRiskyRepeat(pattern, flags) {
	const first = scanRepeats(pattern, flags, false);
	// `\k<..>` is a backreference token only when the pattern declares a named group, which the first pass
	// records at the `(?<name>` branch (so a look-alike inside an escape or a character class does not count).
	return first.named ? scanRepeats(pattern, flags, true).risky : first.risky;
}

/**
 * One scanner pass. `named` tells whether a named group was seen; `risky` the result of the check.
 * @param {string} pattern
 * @param {string} flags
 * @param {boolean} namedGroups whether to treat `\k<..>` as one token
 * @returns {{ risky: boolean, named: boolean }}
 */
function scanRepeats(pattern, flags, namedGroups) {
	const unicode = flags.includes("u");
	let named = false;
	const fresh = () => ({ quant: false, unbounded: false, group: false, alt: false });
	const stack = [];
	let top = fresh();
	let closed = null; // the frame of a group whose `)` is the previous token
	let afterQuant = false;
	let i = 0;
	while (i < pattern.length) {
		const c = pattern[i];
		if (c === "\\") {
			const next = pattern[i + 1];
			const open = pattern[i + 2];
			if (unicode && (next === "p" || next === "P" || next === "u") && open === "{") i = pattern.indexOf("}", i) + 1 || pattern.length;
			else if ((unicode || namedGroups) && next === "k" && open === "<") i = pattern.indexOf(">", i) + 1 || pattern.length;
			else i += 2;
			closed = null;
			afterQuant = false;
		} else if (c === "[") {
			i += 1;
			while (i < pattern.length && pattern[i] !== "]") i += pattern[i] === "\\" ? 2 : 1;
			i += 1;
			closed = null;
			afterQuant = false;
		} else if (c === "(") {
			top.group = true;
			stack.push(top);
			top = fresh();
			i += 1;
			if (pattern[i] === "?") {
				i += 1;
				if (pattern[i] === ":" || pattern[i] === "=" || pattern[i] === "!") i += 1;
				else if (pattern[i] === "<" && (pattern[i + 1] === "=" || pattern[i + 1] === "!")) i += 2;
				else if (pattern[i] === "<") {
					named = true;
					i = pattern.indexOf(">", i) + 1 || pattern.length;
				}
			}
			closed = null;
			afterQuant = false;
		} else if (c === ")") {
			closed = top;
			top = stack.pop() ?? fresh();
			afterQuant = false;
			i += 1;
		} else if (c === "|") {
			top.alt = true;
			closed = null;
			afterQuant = false;
			i += 1;
		} else {
			let length = 0;
			let open = true;
			let repeats = c !== "?"; // `?`, `{0,1}` and `{1}` after a group run it at most once
			let smallFixed = false;
			let unbounded = c === "*" || c === "+";
			if (c === "*" || c === "+" || c === "?") length = 1;
			else if (c === "{") {
				const range = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(i));
				if (range) {
					length = range[0].length;
					open = range[2] !== undefined;
					unbounded = range[2] !== undefined && range[3] === "";
					const min = Number(range[1]);
					const max = range[2] === undefined ? min : range[3] === "" ? Infinity : Number(range[3]);
					repeats = max > 1;
					smallFixed = range[2] === undefined && min <= 5;
				}
			}
			if (length === 0) {
				closed = null;
				afterQuant = false;
				i += 1;
			} else if (afterQuant && c === "?") {
				afterQuant = false;
				i += 1;
			} else {
				if (closed && repeats) {
					const safeFixed = smallFixed && !closed.group && !closed.alt && !closed.unbounded;
					if ((closed.quant || closed.group || closed.alt) && !safeFixed) return { risky: true, named };
				}
				if (open) top.quant = true;
				if (unbounded) top.unbounded = true;
				closed = null;
				afterQuant = true;
				i += length;
			}
		}
	}
	return { risky: false, named };
}

/** Raises the rules error with the offending path. */
function bad(path, message) {
	return new ValidationError("VALIDATION_RULES_INVALID", `naming rules: ${path} ${message}`);
}

const isOctet = (value) => Number.isInteger(value) && value >= 0 && value <= 255;

/** Reads one capture reference (a name or a 1-based index) and checks the pattern declares it. */
function checkRef(ref, path, groupCount, groupNames) {
	if (ref === undefined) return undefined;
	if (Number.isInteger(ref) && ref >= 1 && ref <= groupCount) return ref;
	if (typeof ref === "string" && groupNames.has(ref)) return ref;
	throw bad(path, "must name a capture group the pattern declares (a name, or a 1-based index)");
}

/** Validates the `ip` block of one rule. */
function normalizeIp(ip, path, hasFirst, hasSecond) {
	if (ip === undefined) return null;
	if (!ip || typeof ip !== "object" || Array.isArray(ip)) throw bad(path, "must be an object");
	for (const key of Object.keys(ip)) if (!IP_KEYS.has(key)) throw bad(`${path}.${key}`, "is not a known key");
	const part = (value, key) => {
		if (value === "first" && hasFirst) return value;
		if (value === "second" && hasSecond) return value;
		if (isOctet(value)) return value;
		throw bad(`${path}.${key}`, `must be "first" or "second" (the rule must declare that capture) or an integer 0-255`);
	};
	const fourthOffset = ip.fourthOffset ?? 0;
	if (!Number.isInteger(fourthOffset) || Math.abs(fourthOffset) > 255)
		throw bad(`${path}.fourthOffset`, "must be an integer between -255 and 255");
	return { third: part(ip.third, "third"), fourth: part(ip.fourth, "fourth"), fourthOffset };
}

/** Validates one section rule. */
function normalizeSection(rule, index, seen) {
	const path = `sections[${index}]`;
	if (!rule || typeof rule !== "object" || Array.isArray(rule)) throw bad(path, "must be an object");
	for (const key of Object.keys(rule)) if (!RULE_KEYS.has(key)) throw bad(`${path}.${key}`, "is not a known key");
	if (typeof rule.id !== "string" || rule.id === "" || rule.id.length > 64)
		throw bad(`${path}.id`, "must be a non-empty string of at most 64 characters");
	if (seen.has(rule.id)) throw bad(`${path}.id`, `"${rule.id}" is used twice`);
	seen.add(rule.id);
	if (typeof rule.pattern !== "string" || rule.pattern === "") throw bad(`${path}.pattern`, "must be a non-empty string");
	if (rule.pattern.length > MAX_PATTERN) throw bad(`${path}.pattern`, `must be at most ${MAX_PATTERN} characters`);
	const flags = rule.flags ?? "";
	if (typeof flags !== "string" || !/^[imsu]*$/.test(flags) || new Set(flags).size !== flags.length)
		throw bad(`${path}.flags`, "may only contain i, m, s, u (each once)");
	let regex;
	try {
		regex = new RegExp(rule.pattern, flags);
	} catch (error) {
		throw bad(`${path}.pattern`, `is not a valid regular expression (${error.message})`);
	}
	if (hasRiskyRepeat(rule.pattern, flags)) {
		throw bad(`${path}.pattern`, "has a repeated group whose body has a quantifier, a nested group or an alternation (backtracking risk)");
	}
	// An empty alternative always matches, so the match array carries one slot per group, named or not.
	const probe = new RegExp(`${rule.pattern}|`, flags).exec("");
	const groupCount = probe.length - 1;
	const groupNames = new Set(Object.keys(probe.groups ?? {}));
	const first = checkRef(rule.first, `${path}.first`, groupCount, groupNames);
	const second = checkRef(rule.second, `${path}.second`, groupCount, groupNames);
	const aliases = new Map();
	if (rule.aliases !== undefined) {
		if (!rule.aliases || typeof rule.aliases !== "object" || Array.isArray(rule.aliases)) throw bad(`${path}.aliases`, "must be an object");
		for (const [word, value] of Object.entries(rule.aliases)) {
			if (!isOctet(value)) throw bad(`${path}.aliases.${word}`, "must be an integer 0-255");
			aliases.set(word.toUpperCase(), value);
		}
	}
	let appliesTo = null;
	if (rule.appliesTo !== undefined) {
		if (!Array.isArray(rule.appliesTo) || rule.appliesTo.length === 0 || !rule.appliesTo.every((kind) => KINDS.has(kind))) {
			throw bad(`${path}.appliesTo`, `must be a non-empty array of device kinds (${[...KINDS].join(", ")})`);
		}
		appliesTo = [...rule.appliesTo];
	}
	const ip = normalizeIp(rule.ip, `${path}.ip`, first !== undefined, second !== undefined);
	return { id: rule.id, regex, first, second, aliases, appliesTo, ip };
}

/**
 * Validates and compiles a rules object (see the file overview for the shape).
 * @param {object} rules
 * @returns {{ sections: object[], ipPrefix: number[]|null }} the compiled rules (an opaque value for `matchSection` / `targetIp`)
 * @throws {ValidationError} `VALIDATION_RULES_INVALID`, naming the offending path
 */
export function normalizeRules(rules) {
	if (!rules || typeof rules !== "object" || Array.isArray(rules)) throw bad("rules", "must be an object");
	for (const key of Object.keys(rules)) if (key !== "sections" && key !== "ip") throw bad(key, "is not a known key");
	if (!Array.isArray(rules.sections) || rules.sections.length === 0) throw bad("sections", "must be a non-empty array");
	if (rules.sections.length > MAX_RULES) throw bad("sections", `must have at most ${MAX_RULES} rules`);
	const seen = new Set();
	const sections = rules.sections.map((rule, index) => normalizeSection(rule, index, seen));
	let ipPrefix = null;
	if (rules.ip !== undefined) {
		if (!rules.ip || typeof rules.ip !== "object" || Array.isArray(rules.ip)) throw bad("ip", "must be an object");
		for (const key of Object.keys(rules.ip)) if (key !== "prefix") throw bad(`ip.${key}`, "is not a known key");
		const prefix = rules.ip.prefix ?? "from-current";
		if (prefix !== "from-current") {
			ipPrefix = prefixOctets(prefix, 2);
			if (ipPrefix === null) throw bad("ip.prefix", `must be "from-current" or two octets like "198.51"`);
		}
	}
	return { sections, ipPrefix };
}

/** One capture of a match: a named group (own `groups` entry only, never a match property such as `input`) or a 1-based index. */
function capture(found, ref) {
	return typeof ref === "string" ? found.groups?.[ref] : found[ref];
}

/** Reads one capture as a number: a decimal 0-255 or an alias; null when it is neither. */
function readNumber(raw, aliases) {
	if (typeof raw !== "string") return null;
	const alias = aliases.get(raw.trim().toUpperCase());
	if (alias !== undefined) return alias;
	return prefixOctets(raw, 1)?.[0] ?? null;
}

/**
 * Splits a name by the first matching rule.
 *
 * All the applicable rules run in one `vm` call under one budget (`options.timeoutMs`). If the budget runs
 * out, the answer is unknown: the search stops at the rule at which it stopped (the one running, or the next one if the budget ran out between rules), `section` is null and `skipped`
 * names that rule. No later rule is tried, so the answer never depends on how fast the machine is.
 * @param {string} name
 * @param {{ sections: object[] }} compiled the result of `normalizeRules`
 * @param {{ kind?: string, timeoutMs?: number }|null} [options] the device kind, to honour each rule's `appliesTo`; the per-name time budget
 * @returns {{ section: { rule: string, id: string, first: number|null, second: number|null, groups: object, rest: string, name: string }|null, skipped: { rule: string, reason: "pattern-timeout" }[] }} the first matching rule's section (or null), and the rule whose match hit the time limit, if any
 * @throws {ValidationError} when the name is not a string of at most 256 characters, or `options.timeoutMs` is invalid
 */
export function matchSection(name, compiled, options) {
	const kind = options?.kind;
	const timeoutMs = readTimeout(options);
	if (typeof name !== "string") throw new ValidationError("VALIDATION_NAME_REQUIRED", "a device name must be a string");
	if (name.length > MAX_NAME) throw new ValidationError("VALIDATION_NAME_TOO_LONG", `a device name is at most ${MAX_NAME} characters`);
	const applicable = compiled.sections.filter((rule) => !rule.appliesTo || rule.appliesTo.includes(kind));
	const regexes = applicable.map((rule) => rule.regex);
	const deadline = performance.now() + timeoutMs;
	let start = 0;
	while (start < applicable.length) {
		const remaining = Math.floor(deadline - performance.now());
		if (remaining < 1) return { section: null, skipped: [{ rule: applicable[start].id, reason: "pattern-timeout" }] };
		const { found, index, timedOut } = timedScan(regexes, name, start, remaining);
		// Defensive: `resolveTimeout` keeps a timed-out index inside the list, the clamp only guards a future change.
		if (timedOut)
			return { section: null, skipped: [{ rule: applicable[Math.min(index, applicable.length - 1)].id, reason: "pattern-timeout" }] };
		if (!found) break;
		const rule = applicable[index];
		let first = null;
		let second = null;
		if (rule.first !== undefined) first = readNumber(capture(found, rule.first), rule.aliases);
		if (rule.second !== undefined) second = readNumber(capture(found, rule.second), rule.aliases);
		// A capture that is not a number skips the rule, and the scan goes on with the next one.
		if ((rule.first !== undefined && first === null) || (rule.second !== undefined && second === null)) {
			start = index + 1;
			continue;
		}
		return {
			section: {
				rule: rule.id,
				id: found[0],
				first,
				second,
				groups: { ...found.groups },
				rest: (name.slice(0, found.index) + name.slice(found.index + found[0].length)).trim(),
				name
			},
			skipped: []
		};
	}
	return { section: null, skipped: [] };
}

/**
 * Computes a device's target IP address from its name.
 * @param {object} row a device row (either lane)
 * @param {{ sections: object[], ipPrefix: number[]|null }} compiled the result of `normalizeRules`
 * @param {{ offsets?: Record<string, number>, timeoutMs?: number }|null} [options] per-rule `fourthOffset` overrides, by rule id (unifi-cli's `--offset`); the per-name time budget
 * @returns {{ ip: string|null, rule: string|null, section: object|null, reason: string|null, skipped: { rule: string, reason: "pattern-timeout" }[] }} `reason` is set when `ip` is null: `no-name`, `name-too-long`, `no-section`, `pattern-timeout` (a rule hit the time limit, so the answer is unknown; `rule` and `skipped` name it), `rule-has-no-ip`, `no-current-ip` or `out-of-range`; `skipped` names the rule whose match hit the time limit
 */
export function targetIp(row, compiled, options) {
	const offsets = options?.offsets;
	if (offsets !== undefined && (offsets === null || typeof offsets !== "object" || Array.isArray(offsets))) {
		throw new ValidationError("VALIDATION_OFFSET_INVALID", "options.offsets must be an object keyed by rule id");
	}
	const timeoutMs = readTimeout(options);
	const device = readDevice(row);
	let skipped = [];
	const none = (reason, section = null) => ({ ip: null, rule: section?.rule ?? skipped[0]?.rule ?? null, section, reason, skipped });
	if (!device.name) return none("no-name");
	if (device.name.length > MAX_NAME) return none("name-too-long");
	const kind = classifyDevice(row).kind;
	const matched = matchSection(device.name, compiled, { kind, timeoutMs });
	skipped = matched.skipped;
	const section = matched.section;
	if (!section) return none(skipped.length > 0 ? "pattern-timeout" : "no-section");
	const rule = compiled.sections.find((entry) => entry.id === section.rule);
	if (!rule.ip) return none("rule-has-no-ip", section);
	let prefix = compiled.ipPrefix;
	if (!prefix) {
		// The current ip comes from the row as the controller gave it; one that is not an IPv4 address leaves no prefix to read.
		const current = parseIpv4(device.ip);
		if (!current) return none("no-current-ip", section);
		prefix = current.text.split(".").slice(0, 2).map(Number);
	}
	const pick = (value) => (value === "first" ? section.first : value === "second" ? section.second : value);
	const offset = offsets && Object.hasOwn(offsets, rule.id) ? offsets[rule.id] : rule.ip.fourthOffset;
	if (!Number.isInteger(offset))
		throw new ValidationError("VALIDATION_OFFSET_INVALID", `the offset for rule "${rule.id}" must be an integer`);
	const third = pick(rule.ip.third);
	const fourth = pick(rule.ip.fourth) + offset;
	if (!Number.isInteger(fourth) || fourth < 1 || fourth > 254) return none("out-of-range", section);
	return { ip: `${prefix[0]}.${prefix[1]}.${third}.${fourth}`, rule: rule.id, section, reason: null, skipped };
}
