/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/radius/sync.mjs
 *	@Date: 2026-12-09T15:26:19-08:00 (1796858779)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T15:27:29-08:00 (1796858849)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { ValidationError } from "../errors.mjs";

/**
 * @fileoverview The RADIUS user sync: the pure part of `radius.users.sync.plan` and the validation
 * `radius.users.sync.apply` runs on a plan it is handed. Nothing here reads or writes the controller, and no
 * password is ever stored in anything this module returns: the caller's password stays in the desired list, and
 * `apply` takes that list again.
 *
 * A plan is
 * ```js
 * {
 *   version: 1,
 *   endpointVersion,           // the probed lane the rows were read from
 *   family,                    // the collection the rows were read from ("radius:v2", "radius:radiususer" or "radius:account"); apply is pinned to it
 *   prune: false,              // true only when the caller asked for deletes
 *   passwordsKnown: true,      // false when a matched row did not carry x_password, so a change could not be told
 *   entries: [{
 *     name, id,                // the user name and the controller's row id (null for a create)
 *     action,                  // "create" | "update" | "unchanged" | "delete" | "extra" | "skip"
 *     reason,                  // why (listed on `radius.users.sync.plan`)
 *     changes,                 // update only: which of "password" | "vlan" | "tunnelType" | "tunnelMediumType" change
 *     passwordChanged,         // true | false | "unknown"; null where no password is involved
 *     current,                 // { vlan, tunnelType, tunnelMediumType } the controller holds, or null
 *     desired                  // { vlan, tunnelType, tunnelMediumType } the entry wants (null for delete, extra, skip)
 *   }],
 *   summary: { create, update, unchanged, delete, extra, skip, total }
 * }
 * ```
 */

export const SYNC_PLAN_VERSION = 1;
export const DEFAULT_SYNC_BATCH_SIZE = 25;
export const MAX_SYNC_BATCH_SIZE = 100;
export const REDACTED = "[redacted]";

const ACTIONS = new Set(["create", "update", "unchanged", "delete", "extra", "skip"]);
const SKIP_REASONS = new Set(["duplicate-existing", "no-id", "name-case-differs", "name-invalid"]);
const CHANGE_KEYS = ["password", "vlan", "tunnelType", "tunnelMediumType"];
const USER_KEYS = new Set(["name", "password", "vlan", "tunnelType", "tunnelMediumType"]);
const DEFAULT_KEYS = new Set(["vlan", "tunnelType", "tunnelMediumType"]);
const PLAN_OPTION_KEYS = new Set(["defaults", "prune", "rewriteUnknownPasswords"]);
/** A controller user name (go-unifi account schema: `^[^"' ]+$`). */
const NAME = /^[^"' ]+$/;
/** The only controller error codes an apply result carries (`api.err.Invalid` and the like). */
const CONTROLLER_CODE = /^api\.err\.[A-Za-z0-9_.]{1,80}$/;

const badInput = (message) => new ValidationError("VALIDATION_SYNC_INPUT", `radius.users.sync: ${message}`);
const badOptions = (message) => new ValidationError("VALIDATION_SYNC_OPTIONS", `radius.users.sync.plan options: ${message}`);
const badPlan = (message) => new ValidationError("VALIDATION_PLAN_INVALID", `radius.users.sync.apply plan: ${message}`);

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const inRange = (value, low, high) => Number.isInteger(value) && value >= low && value <= high;

/**
 * Checks one attribute value; returns the problem as text (never the value of a password).
 * @param {string} key vlan | tunnelType | tunnelMediumType
 * @param {unknown} value
 * @returns {string|null}
 */
function attributeProblem(key, value) {
	if (key === "vlan" && !inRange(value, 2, 4009)) return "vlan must be an integer from 2 to 4009";
	if (key === "tunnelType" && !inRange(value, 1, 13)) return "tunnelType must be an integer from 1 to 13";
	if (key === "tunnelMediumType" && !inRange(value, 1, 15)) return "tunnelMediumType must be an integer from 1 to 15";
	return null;
}

/**
 * Resolves the attributes a user wants: its own value, else the default, else null (not managed).
 * @param {Record<string, unknown>} source the user row or the defaults
 * @param {Record<string, number|null>} [fallback]
 * @param {string} where for messages
 * @returns {{ vlan: number|null, tunnelType: number|null, tunnelMediumType: number|null }}
 */
function resolveAttributes(source, fallback, where) {
	const out = {};
	for (const key of ["vlan", "tunnelType", "tunnelMediumType"]) {
		// An explicit null (or any value the user gives) is the user's own answer; only an omitted key takes the default.
		const given = source[key] !== undefined ? source[key] : (fallback?.[key] ?? null);
		if (given !== null) {
			const problem = attributeProblem(key, given);
			if (problem) throw badInput(`${where}: ${problem}`);
		}
		out[key] = given;
	}
	if ((out.tunnelType === null) !== (out.tunnelMediumType === null)) {
		throw badInput(`${where}: tunnelType and tunnelMediumType are set together or not at all`);
	}
	if (out.vlan !== null && out.tunnelType === null) throw badInput(`${where}: a vlan needs tunnelType and tunnelMediumType`);
	return out;
}

/**
 * Checks the plan options.
 * @param {unknown} options
 * @returns {{ prune: boolean, rewriteUnknownPasswords: boolean, defaults: Record<string, number|null> }}
 * @throws {ValidationError} VALIDATION_SYNC_OPTIONS
 */
export function readSyncOptions(options) {
	const given = options ?? {};
	if (!isObject(given)) throw badOptions("must be an object");
	for (const key of Object.keys(given)) if (!PLAN_OPTION_KEYS.has(key)) throw badOptions(`${key} is not a known option`);
	const { prune, rewriteUnknownPasswords, defaults } = given;
	if (prune !== undefined && typeof prune !== "boolean") throw badOptions("prune must be a boolean");
	if (rewriteUnknownPasswords !== undefined && typeof rewriteUnknownPasswords !== "boolean") {
		throw badOptions("rewriteUnknownPasswords must be a boolean");
	}
	const resolved = { vlan: null, tunnelType: null, tunnelMediumType: null };
	if (defaults !== undefined) {
		if (!isObject(defaults)) throw badOptions("defaults must be an object");
		for (const key of Object.keys(defaults)) if (!DEFAULT_KEYS.has(key)) throw badOptions(`defaults.${key} is not a known default`);
		for (const key of DEFAULT_KEYS) {
			if (defaults[key] === undefined) continue;
			const problem = attributeProblem(key, defaults[key]);
			if (problem) throw badOptions(`defaults: ${problem}`);
			resolved[key] = defaults[key];
		}
	}
	return { prune: prune === true, rewriteUnknownPasswords: rewriteUnknownPasswords === true, defaults: resolved };
}

/**
 * Validates the desired list. Messages name the index and the field, never a value.
 * @param {unknown} list
 * @param {Record<string, number|null>} [defaults]
 * @param {{ attributes?: boolean }} [flags] `attributes: false` skips resolving vlan and tunnel values (apply takes those from the plan)
 * @returns {{ name: string, password: string, desired: { vlan: number|null, tunnelType: number|null, tunnelMediumType: number|null } }[]}
 * @throws {ValidationError} VALIDATION_SYNC_INPUT
 */
export function readDesired(list, defaults = {}, { attributes = true } = {}) {
	if (!Array.isArray(list)) throw badInput("the desired users must be an array");
	const seen = new Set();
	return list.map((item, index) => {
		const where = `users[${index}]`;
		if (!isObject(item)) throw badInput(`${where} must be an object`);
		for (const key of Object.keys(item)) if (!USER_KEYS.has(key)) throw badInput(`${where}.${key} is not a known field`);
		const { name, password } = item;
		if (typeof name !== "string" || !NAME.test(name)) throw badInput(`${where}.name must be a non-empty string without spaces or quotes`);
		if (typeof password !== "string" || password === "") throw badInput(`${where}.password must be a non-empty string`);
		const folded = name.toLowerCase();
		if (seen.has(folded)) throw badInput(`${where}.name repeats an earlier name (names are compared without regard to case)`);
		seen.add(folded);
		return { name, password, desired: attributes ? resolveAttributes(item, defaults, where) : null };
	});
}

const asNumber = (value) => {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value);
	return null;
};

/** The attributes a controller row holds, as numbers (or null). */
export function currentOf(row) {
	return { vlan: asNumber(row.vlan), tunnelType: asNumber(row.tunnel_type), tunnelMediumType: asNumber(row.tunnel_medium_type) };
}

/** Whether the row says what its password is. */
const passwordOf = (row) => (typeof row.x_password === "string" ? row.x_password : null);

/**
 * How a desired password compares with a row: true (differs), false (same) or "unknown" (the row has none to read).
 * @param {object} row
 * @param {string} password
 * @returns {boolean|"unknown"}
 */
export function comparePassword(row, password) {
	const held = passwordOf(row);
	return held === null ? "unknown" : held !== password;
}

/** The attribute keys on which `desired` (where managed) differs from `current`. */
function attributeChanges(current, desired) {
	return ["vlan", "tunnelType", "tunnelMediumType"].filter((key) => desired[key] !== null && desired[key] !== current[key]);
}

/**
 * Computes the plan from the desired list and the controller's rows.
 * @param {{ desired: ReturnType<typeof readDesired>, rows: unknown[], options: ReturnType<typeof readSyncOptions>, endpointVersion: string|null, family?: string|null }} input
 * @returns {object} the plan (no password in it)
 */
export function buildSyncPlan({ desired, rows, options, endpointVersion, family = null }) {
	const usable = rows.filter(isObject).filter((row) => typeof row.name === "string");
	const exact = new Map();
	for (const row of usable) exact.set(row.name, [...(exact.get(row.name) ?? []), row]);
	const wantedFolded = new Set(desired.map((item) => item.name.toLowerCase()));
	const wantedExact = new Set(desired.map((item) => item.name));
	// A row whose name differs from a wanted name only by case is claimed whether or not the wanted name also matches exactly.
	const variants = new Map();
	for (const row of usable) {
		if (wantedExact.has(row.name) || !wantedFolded.has(row.name.toLowerCase())) continue;
		variants.set(row.name, [...(variants.get(row.name) ?? []), row]);
	}
	let passwordsKnown = true;

	const entries = desired.map(({ name, password, desired: wants }) => {
		const base = { name, id: null, action: "skip", reason: null, changes: [], passwordChanged: null, current: null, desired: wants };
		const matches = exact.get(name) ?? [];
		if (matches.length === 0) {
			const near = usable.some((row) => row.name.toLowerCase() === name.toLowerCase());
			if (near) return { ...base, reason: "name-case-differs" };
			return { ...base, action: "create", reason: "missing", passwordChanged: true };
		}
		if (matches.length > 1) return { ...base, reason: "duplicate-existing" };
		const [row] = matches;
		if (typeof row._id !== "string" || row._id === "") return { ...base, reason: "no-id" };
		const current = currentOf(row);
		const passwordChanged = comparePassword(row, password);
		if (passwordChanged === "unknown") passwordsKnown = false;
		const attributes = attributeChanges(current, wants);
		// An update always sends the password (no source says the lanes accept a body without it), so when the row
		// cannot say whether it differs, the plan says it will be written whenever the entry is written at all.
		const writesPassword =
			passwordChanged === true || (passwordChanged === "unknown" && (options.rewriteUnknownPasswords || attributes.length > 0));
		const changes = [...(writesPassword ? ["password"] : []), ...attributes];
		const entry = { ...base, id: row._id, current, passwordChanged, changes };
		return changes.length > 0 ? { ...entry, action: "update", reason: "changed" } : { ...entry, action: "unchanged", reason: "same" };
	});

	for (const [name, group] of variants) {
		const only = group.length === 1 && typeof group[0]._id === "string" && group[0]._id !== "" ? group[0] : null;
		entries.push({
			name,
			id: only ? only._id : null,
			action: "skip",
			reason: "name-case-differs",
			changes: [],
			passwordChanged: null,
			current: only ? currentOf(only) : null,
			desired: null
		});
	}

	const invalid = new Map();
	for (const row of usable) {
		if (wantedExact.has(row.name) || variants.has(row.name)) continue;
		if (!NAME.test(row.name)) {
			// A name the name rule refuses (a hand-made row): reported, never written or deleted, and never blocks the plan.
			invalid.set(row.name, [...(invalid.get(row.name) ?? []), row]);
			continue;
		}
		if ((exact.get(row.name) ?? []).length > 1) {
			// Two rows hold the name: reported once, never written or deleted.
			if (!entries.some((entry) => entry.name === row.name)) {
				entries.push({
					name: row.name,
					id: null,
					action: "skip",
					reason: "duplicate-existing",
					changes: [],
					passwordChanged: null,
					current: null,
					desired: null
				});
			}
			continue;
		}
		if (typeof row._id !== "string" || row._id === "") {
			entries.push({
				name: row.name,
				id: null,
				action: "skip",
				reason: "no-id",
				changes: [],
				passwordChanged: null,
				current: currentOf(row),
				desired: null
			});
			continue;
		}
		entries.push({
			name: row.name,
			id: row._id,
			action: options.prune ? "delete" : "extra",
			reason: "not-desired",
			changes: [],
			passwordChanged: null,
			current: currentOf(row),
			desired: null
		});
	}

	for (const [name, group] of invalid) {
		const only = group.length === 1 && typeof group[0]._id === "string" && group[0]._id !== "" ? group[0] : null;
		entries.push({
			name,
			id: only ? only._id : null,
			action: "skip",
			reason: "name-invalid",
			changes: [],
			passwordChanged: null,
			current: only ? currentOf(only) : null,
			desired: null
		});
	}

	const count = (action) => entries.filter((entry) => entry.action === action).length;
	return {
		version: SYNC_PLAN_VERSION,
		endpointVersion,
		family,
		prune: options.prune,
		passwordsKnown,
		entries,
		summary: {
			create: count("create"),
			update: count("update"),
			unchanged: count("unchanged"),
			delete: count("delete"),
			extra: count("extra"),
			skip: count("skip"),
			total: entries.length
		}
	};
}

/** The collection each probed lane read its rows from, for a plan with no `family` of its own. */
const FAMILY_OF_LANE = Object.freeze(
	Object.assign(Object.create(null), { unifi_os_v2: "radius:v2", unifi_os_v1: "radius:radiususer", legacy: "radius:account" })
);

const attributesOk = (attributes) =>
	isObject(attributes) &&
	["vlan", "tunnelType", "tunnelMediumType"].every(
		(key) => attributes[key] === null || (attributes[key] !== undefined && attributeProblem(key, attributes[key]) === null)
	) &&
	(attributes.tunnelType === null) === (attributes.tunnelMediumType === null) &&
	(attributes.vlan === null || attributes.tunnelType !== null);

/**
 * Validates a plan handed to `radius.users.sync.apply` and returns a private copy of the entries to write. Each
 * property is read once, so a getter cannot make what is sent differ from what was checked.
 * @param {unknown} plan
 * @returns {{ endpointVersion: string|null, family: string|null, passwordsKnown: boolean, entries: object[] }}
 * @throws {ValidationError} VALIDATION_PLAN_INVALID
 */
export function validateSyncPlan(plan) {
	if (!isObject(plan)) throw badPlan("must be an object");
	const { version, prune, entries, endpointVersion, family, passwordsKnown } = plan;
	if (version !== SYNC_PLAN_VERSION) throw badPlan(`version must be ${SYNC_PLAN_VERSION}`);
	if (typeof prune !== "boolean") throw badPlan("prune must be a boolean");
	if (family !== undefined && family !== null && typeof family !== "string") throw badPlan("family must be a string");
	if (!Array.isArray(entries)) throw badPlan("entries must be an array");
	const names = new Set();
	const copies = entries.map((raw, index) => {
		const where = `entries[${index}]`;
		if (!isObject(raw)) throw badPlan(`${where} must be an object`);
		const { name, id, action, reason, changes, passwordChanged, current, desired } = raw;
		if (!ACTIONS.has(action)) throw badPlan(`${where}.action is not a known action`);
		if (typeof name !== "string") throw badPlan(`${where}.name must be a string`);
		if ((action === "create" || action === "update") && !NAME.test(name)) throw badPlan(`${where}.name must be a user name`);
		if (names.has(name)) throw badPlan(`${where} repeats the name ${JSON.stringify(name)}`);
		names.add(name);
		const copy = { name, action, id: typeof id === "string" && id !== "" ? id : null, reason: typeof reason === "string" ? reason : null };
		if (action === "skip" && !SKIP_REASONS.has(reason)) throw badPlan(`${where}.reason is not a reason for a skip entry`);
		if (action === "create") {
			if (!attributesOk(desired)) throw badPlan(`${where}.desired is not a valid set of attributes`);
			Object.assign(copy, { id: null, desired: { ...desired }, changes: [] });
		}
		if (action === "update") {
			if (copy.id === null) throw badPlan(`${where}.id is required for an update`);
			if (!attributesOk(desired)) throw badPlan(`${where}.desired is not a valid set of attributes`);
			if (!Array.isArray(changes) || changes.length === 0 || changes.some((key) => !CHANGE_KEYS.includes(key))) {
				throw badPlan(`${where}.changes must list what changes`);
			}
			if (![true, false, "unknown"].includes(passwordChanged)) throw badPlan(`${where}.passwordChanged must be true, false or "unknown"`);
			if (
				!isObject(current) ||
				["vlan", "tunnelType", "tunnelMediumType"].some((key) => current[key] !== null && !Number.isInteger(current[key]))
			) {
				throw badPlan(`${where}.current must hold vlan, tunnelType and tunnelMediumType (numbers or null)`);
			}
			// The diff is recomputed: what the entry says changes must be exactly what its current and desired values differ in.
			const attributes = attributeChanges(current, desired);
			const listed = changes.filter((key) => key !== "password");
			if (listed.length !== attributes.length || attributes.some((key) => !listed.includes(key))) {
				throw badPlan(`${where}.changes does not match the difference between current and desired`);
			}
			const hasPassword = changes.includes("password");
			if (passwordChanged === true && !hasPassword) throw badPlan(`${where}.changes must include password when it changed`);
			if (passwordChanged === false && hasPassword) throw badPlan(`${where}.changes lists password, which did not change`);
			if (passwordChanged === "unknown" && attributes.length > 0 && !hasPassword) {
				throw badPlan(`${where}.changes must include password, because the write carries it and its state is unknown`);
			}
			Object.assign(copy, { desired: { ...desired }, changes: [...changes], passwordChanged, current: { ...current } });
		}
		if (action === "delete") {
			if (copy.id === null) throw badPlan(`${where}.id is required for a delete`);
			if (prune !== true) throw badPlan(`${where} is a delete but the plan was not made with prune`);
		}
		return copy;
	});
	return {
		endpointVersion: typeof endpointVersion === "string" ? endpointVersion : null,
		// The collection apply is pinned to: the plan's own, else the one its lane has always meant (a plan made before `family` existed).
		family: typeof family === "string" ? family : (FAMILY_OF_LANE[endpointVersion] ?? null),
		passwordsKnown: passwordsKnown !== false,
		entries: copies
	};
}

/**
 * Reads the apply options.
 * @param {unknown} options
 * @returns {{ dryRun: boolean, batchSize: number, continueOnError: boolean }}
 * @throws {ValidationError} VALIDATION_PLAN_OPTIONS
 */
export function readSyncApplyOptions(options) {
	const given = options ?? {};
	if (!isObject(given)) throw new ValidationError("VALIDATION_PLAN_OPTIONS", "radius.users.sync.apply options must be an object");
	const { dryRun, batchSize = DEFAULT_SYNC_BATCH_SIZE, continueOnError } = given;
	if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_SYNC_BATCH_SIZE) {
		throw new ValidationError(
			"VALIDATION_PLAN_OPTIONS",
			`radius.users.sync.apply batchSize must be an integer from 1 to ${MAX_SYNC_BATCH_SIZE}`
		);
	}
	if (continueOnError !== undefined && typeof continueOnError !== "boolean") {
		throw new ValidationError("VALIDATION_PLAN_OPTIONS", "radius.users.sync.apply continueOnError must be a boolean");
	}
	return { dryRun: dryRun === true, batchSize, continueOnError: continueOnError === true };
}

/**
 * Pairs the plan's create and update entries with the passwords from the desired list.
 * @param {{ name: string, action: string }[]} entries validated plan entries
 * @param {unknown} list the desired list the caller passes to apply
 * @returns {Map<string, string>} name -> password
 * @throws {ValidationError} VALIDATION_SYNC_INPUT, or VALIDATION_PLAN_INVALID for a delete the list names
 */
export function passwordsFor(entries, list) {
	// The same checks the plan's input got: shape, names, passwords, no duplicates, no case collisions.
	const checked = readDesired(list, {}, { attributes: false });
	const byName = new Map(checked.map((item) => [item.name, item.password]));
	const out = new Map();
	for (const entry of entries) {
		if (entry.action !== "create" && entry.action !== "update") continue;
		if (!byName.has(entry.name)) throw badInput(`the desired users have no entry for ${JSON.stringify(entry.name)}, which the plan writes`);
		out.set(entry.name, byName.get(entry.name));
	}
	for (const entry of entries) {
		if (entry.action === "delete" && checked.some((item) => item.name.toLowerCase() === entry.name.toLowerCase())) {
			throw badPlan(`entry ${JSON.stringify(entry.name)} is a delete but the desired users name it`);
		}
	}
	return out;
}

/**
 * What an apply result reports about a failed write: plain fields only. The controller's own text (a message, a
 * body excerpt, the `cause`) is never carried, because an error from a write that carries passwords can quote them
 * in any form (cut off, escaped, encoded); the message is fixed text built from the error's class and code.
 * @param {unknown} error
 * @param {string[]} [passwords] every password of the run: a field that holds one is dropped
 * @returns {{ name: string, code: string|null, status?: number, controllerCode: string|null, message: string }}
 */
export function safeError(error, passwords = []) {
	// A field that holds a password (anywhere for 4+ characters, as a whole dot-separated segment for shorter ones) is dropped.
	const holds = (text) =>
		passwords.some((password) => (password.length >= 4 ? text.includes(password) : text.split(".").includes(password)));
	const keep = (text) => (holds(text) ? null : text);
	const rawName = typeof error?.name === "string" && /^[A-Za-z]{1,40}$/.test(error.name) ? error.name : "Error";
	const name = keep(rawName) ?? "Error";
	const rawCode = typeof error?.code === "string" && /^[A-Z][A-Z0-9_]{0,60}$/.test(error.code) ? error.code : null;
	const code = rawCode === null ? null : keep(rawCode);
	const status = Number.isInteger(error?.status) ? error.status : undefined;
	const controllerCode =
		typeof error?.controllerCode === "string" && CONTROLLER_CODE.test(error.controllerCode) ? keep(error.controllerCode) : null;
	return {
		name,
		code,
		...(status === undefined ? {} : { status }),
		controllerCode,
		message: `${name}${code ? ` ${code}` : ""}${status === undefined ? "" : ` (status ${status})`}`
	};
}

/**
 * Deep-copies a request description with every `x_password` replaced.
 * @param {unknown} value
 * @returns {unknown}
 */
export function redactRequest(value) {
	if (Array.isArray(value)) return value.map(redactRequest);
	if (!isObject(value)) return value;
	return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === "x_password" ? REDACTED : redactRequest(item)]));
}
