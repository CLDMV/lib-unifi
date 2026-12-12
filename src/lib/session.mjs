/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/session.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T05:34:47-08:00 (1797082487)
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
 * The instance-level connection epoch. It bumps only when a probe sees a different controller than the one before it (see
 * `adoptController`): a refresh against the same controller leaves it alone, and so does a 401 re-login (a re-login is the same
 * connection). A restart() or a plain reload() gives a fresh copy of this module (so a fresh counter and an empty row cache); nothing
 * bumps the epoch for it. `reload({ keepInstanceID: true })` keeps this copy, with the connection. The row cache is keyed to the token built from it (`epochToken`): a cached route choice made for another controller is not
 * trusted.
 * @type {number}
 */
let epoch = 0;

/**
 * What the probes have read of the controller so far, one entry per thing read: `surface`, `network@<source>` and `os@<source>`, where
 * the source is the field the version came from (the official `/info`, each sysinfo field, the `stat/sites` row's fields, `/status`). A version is only compared with an earlier one from the
 * same source: when the official lane is down the Network version comes from sysinfo, which can differ from the official one on the same
 * controller, and that is not a change.
 * @type {Record<string, string>}
 */
let known = {};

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

/** @returns {number} the instance-level connection epoch */
export function getEpoch() {
	return epoch;
}

/**
 * Bumps the instance-level connection epoch: the controller changed.
 * @returns {number} the new epoch
 */
export function bumpEpoch() {
	epoch += 1;
	return epoch;
}

/**
 * What a probe read of the controller: the surface, the versions the report's `controller` block chose and, in `readings`, every Network and
 * UniFi OS version the probe could read under the source it came from (`versionReadings`). Anything the probe could not read is left out (unknown,
 * not different). Which lanes answered is not part of it: a lane that is briefly unreachable is the same controller. Credentials and
 * addresses are not part of it either; both are fixed at compose time, so a change of either is a new instance.
 * @param {{ controller?: { surface?: string|null }|null }} report
 * @param {Record<string, string>} [readings] `versionReadings` of the probe's inputs
 * @returns {Record<string, string>}
 */
export function controllerIdentity(report, readings = {}) {
	const c = report?.controller ?? {};
	const read = {
		"surface": c.surface,
		[`network@${c.network?.from ?? ""}`]: c.network?.version,
		[`os@${c.os?.from ?? ""}`]: c.os?.version
	};
	const chosen = Object.fromEntries(Object.entries(read).filter(([, value]) => typeof value === "string" && value !== ""));
	return { ...chosen, ...readings };
}

/**
 * The versions read on this connection, newest first, for `previousVersions`: for the Network and the UniFi OS version, the last one really
 * read and the different one read before it. Only a version that was read is ever stored.
 */
const noVersions = () => ({ network: [null, null], os: [null, null] });
let versions = noVersions();

/** @type {string|null} the surface those versions were read on */
let versionsSurface = null;

/**
 * Records the versions a probe read and gives the ones before them. The current version is always what the probe read, null included: the
 * previous one is reported beside it and nothing is decided from it. When this probe read a version, the previous one is the last
 * different version read before it; when it read none, it is the last version that was read. Another surface is another controller, so
 * the history starts over; a version that changed on the same surface is an update, so it does not.
 * @param {object} controller the `controller` block built from this probe's reads
 * @returns {{ network: object|null, os: object|null }} each `{ version, from }` (`raw` too for the Network version), or null
 */
export function previousVersions(controller) {
	const surface = controller?.surface ?? null;
	if (surface !== null) {
		if (versionsSurface !== null && versionsSurface !== surface) versions = noVersions();
		versionsSurface = surface;
	}
	const step = (key) => {
		const read = controller?.[key] ?? null;
		if ((read?.version ?? null) === null) return versions[key][0];
		const [last, before] = versions[key];
		versions[key] = last === null || last.version === read.version ? [{ ...read }, before] : [{ ...read }, last];
		return versions[key][1];
	};
	return { network: step("network"), os: step("os") };
}

/**
 * Records what a probe just read of the controller. A thing counts as changed only when this probe read it and an earlier probe read a
 * different value for the same thing (a version is compared with the earlier reading from the same source). One the probe could not read
 * is unknown, and one that was unknown and is now read is not a change either. The values read are merged into the last known ones. A
 * change bumps the epoch, which drops the row cache (its entries are keyed to the old token); otherwise everything is left alone.
 * @param {object} report the probe result
 * @param {Record<string, string>} [readings] `versionReadings` of the probe's inputs
 * @returns {boolean} true when the controller changed
 */
export function adoptController(report, readings = {}) {
	const seen = controllerIdentity(report, readings);
	const changed = Object.entries(seen).some(([key, value]) => key in known && known[key] !== value);
	known = { ...known, ...seen };
	if (changed) bumpEpoch();
	return changed;
}

/**
 * The token a cached route choice is keyed to: the connection epoch, which bumps only when a probe reads a different controller. A 401
 * re-login does not change it, and neither does a probe that could read less than the one before it.
 * @returns {string}
 */
export function epochToken() {
	return String(epoch);
}

/**
 * The per-instance row cache: for each site and operation, the one row that last answered, so the next call starts there. Entries hold the
 * row id and why it was chosen, never a payload form (a refusal of one form can be specific to one record) and never a body. They are
 * keyed to the connection token they were made under: an entry from another token (another controller) is not trusted, and the walk deletes it.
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
	/** Drops every entry. */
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
 * the lane its id came from however the list reads moved since (a transient refusal sending the next list to the other lane).
 * Per instance like the rest of this module, and not scoped to the connection token: an id does not change lanes because a session ended.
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
