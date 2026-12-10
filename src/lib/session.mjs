/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/session.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:31:07-08:00 (1796891467)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Per-instance state: the cached capability probe. (The legacy
 * session state — cookies, CSRF token, the origin the login succeeded on —
 * lives in the per-instance auth closure, src/lib/auth-client.mjs, together
 * with the credentials it serves. The old process-global transport-error
 * collector is gone (review N3): it was shared across instances and read by
 * nothing — errors surface as typed errors instead.)
 *
 * This module is imported by leaves through a relative path, so slothlet loads
 * one copy of it per library instance (helpers are per instance) — two
 * `createUnifi` instances in one process never share state, and
 * `api.slothlet.reload()` gives an instance fresh state.
 *
 * Nothing here may read `self`/`context` at module-init time: the module body
 * runs during composition, where no call context is active. Accessors only.
 */

/**
 * The instance-level session epoch. It bumps on a refresh (`capabilities({ refresh: true })`); a restart or reload gives a fresh copy of this
 * module (so a fresh counter and an empty row cache) and nothing bumps the epoch for it. It combines with the legacy closure's own login
 * epoch (which bumps on every login, including a 401 re-login) into the token the row cache is keyed to: a cached route choice made before
 * either change is not trusted after it.
 * @type {number}
 */
let epoch = 0;

/** @type {object|null} cached capability probe result */
let probeCache = null;

/** @returns {object|null} the cached capability probe, or null */
export function getProbeCache() {
	return probeCache;
}

/** Cache the capability probe result. */
export function setProbeCache(probe) {
	probeCache = probe;
}

/** Drop the cached capability probe (forces a re-probe on the next call). */
export function clearProbeCache() {
	probeCache = null;
}

/** @returns {number} the instance-level session epoch */
export function getEpoch() {
	return epoch;
}

/**
 * Bumps the instance-level session epoch: a refresh or a restart happened.
 * @returns {number} the new epoch
 */
export function bumpEpoch() {
	epoch += 1;
	return epoch;
}

/**
 * The token a cached route choice is keyed to: the instance epoch plus the legacy closure's login epoch (null when the instance has no
 * legacy credentials). Two tokens are equal only when neither half changed.
 * @param {number|null|undefined} [loginEpoch] `session.meta().epoch` of the legacy closure
 * @returns {string}
 */
export function epochToken(loginEpoch) {
	return `${epoch}:${loginEpoch ?? "-"}`;
}

/**
 * The per-instance row cache: for each site and operation, the one row that last answered, so the next call starts there. Entries hold the
 * row id and why it was chosen, never a payload form (a refusal of one form can be specific to one record) and never a body. They are
 * keyed to the epoch token they were made under: an entry from another token is not trusted, and the walk deletes it.
 *
 * `get(site, op, token?)` gives the entry, or null; with a token it also gives null for an entry made under another one (nothing is
 * deleted by a read). `entries(site, token?)` lists `[op, entry]` pairs. Per instance, like the rest of this module.
 *
 * @typedef {{ rowId: string, epoch: string, reason: string, attempts: object[], at: string }} RowCacheEntry
 */
const rowCaches = new Map();

export const rowCache = Object.freeze({
	/** @returns {RowCacheEntry|null} */
	get(site, op, token) {
		const entry = rowCaches.get(site)?.get(op) ?? null;
		return entry && (token === undefined || entry.epoch === token) ? entry : null;
	},
	/** @param {RowCacheEntry} entry */
	set(site, op, entry) {
		if (!rowCaches.has(site)) rowCaches.set(site, new Map());
		rowCaches.get(site).set(op, entry);
	},
	delete(site, op) {
		const ops = rowCaches.get(site);
		if (!ops) return;
		ops.delete(op);
		if (ops.size === 0) rowCaches.delete(site);
	},
	/** @returns {[string, RowCacheEntry][]} */
	entries(site, token) {
		return [...(rowCaches.get(site)?.entries() ?? [])].filter(([, entry]) => token === undefined || entry.epoch === token);
	},
	/** Drops every entry (a re-login, refresh or restart would make them stale anyway). */
	clear() {
		rowCaches.clear();
	}
});

/**
 * The last walk of each operation on each site, for the capabilities report: which row answered and why, every attempt, the skipped rows,
 * or the error that ended it. Never a body, a host, a cookie or a substituted id: the walk builds the records from its own attempt data.
 * Per instance, like the row cache; a dry run records nothing. Entries are replaced by the next walk of the same operation.
 *
 * @typedef {{ status: "answered"|"unavailable"|"error", row: string|null, reason: string|null, after: string[], attempts: object[], skipped: object[], error: { code: string|null, status: number|null, message: string }|null, at: string }} WalkRecord
 */
const walkLogs = new Map();

export const walkLog = Object.freeze({
	/** @param {WalkRecord} record */
	set(site, op, record) {
		if (!walkLogs.has(site)) walkLogs.set(site, new Map());
		walkLogs.get(site).set(op, record);
	},
	/** @returns {WalkRecord|null} */
	get(site, op) {
		return walkLogs.get(site)?.get(op) ?? null;
	},
	/** Drops every record. */
	clear() {
		walkLogs.clear();
	}
});

/**
 * Which lane returned each id, per site and collection: recorded from every answered list read, so an id-bearing operation can go back to
 * the lane its id came from however the list reads moved since (a transient refusal sending the next list to the other lane, a re-login).
 * Per instance like the rest of this module, and not scoped to the session epoch: an id does not change lanes because a session ended.
 * Bounded: past `MAX_IDS` per site the oldest entries go.
 */
const MAX_IDS = 5000;
const idLaneMaps = new Map();

export const idLanes = Object.freeze({
	/** @param {string} site @param {string} collection e.g. "networks" @param {string} id @param {"official"|"legacy"} lane */
	set(site, collection, id, lane) {
		if (!idLaneMaps.has(site)) idLaneMaps.set(site, new Map());
		const ids = idLaneMaps.get(site);
		const key = `${collection}:${id}`;
		ids.delete(key);
		ids.set(key, lane);
		while (ids.size > MAX_IDS) ids.delete(ids.keys().next().value);
	},
	/** @returns {"official"|"legacy"|null} */
	get(site, collection, id) {
		return idLaneMaps.get(site)?.get(`${collection}:${id}`) ?? null;
	},
	/** Drops every entry. */
	clear() {
		idLaneMaps.clear();
	}
});
