/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/enrich/sources.mjs
 *	@Date: 2026-12-10T06:27:35-08:00 (1796912855)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T06:27:35-08:00 (1796912855)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The only place enrichment sends a request (CLDMV/lib-unifi#31, #42): the lane's networks, for placing a client on a
 * network by its address, and the official client detail, for the MAC the overview rows do not carry.
 *
 * Every read goes through `walkRead` confined to the lane of the rows it serves, so the walk's classifier, row cache, epoch and id guard
 * apply unchanged. Each failure, a terminal one included, is caught here: the main read already answered, and a side read must not turn
 * a good answer into a failure. A failure leaves the field empty and is recorded in `snapshot()` (counts, statuses and error codes only:
 * no id, MAC, host or body).
 *
 * Both caches are per library instance (slothlet loads one copy of this module per instance, like `session.mjs`) and keyed to the
 * connection token (`epochToken()`), the one the row cache uses: a 401 re-login or a refresh against the same controller keeps them, and
 * they drop only when a probe reads a different controller. The networks also expire after five minutes and drop on a network write.
 */

import { context } from "@cldmv/slothlet/runtime";
import { walkRead } from "../crud.mjs";
import { epochToken } from "../session.mjs";
import { normalizeMac } from "../normalize/client.mjs";
import { officialNetworkFromDetail } from "../normalize/network.mjs";
import { prepareNetworks } from "./rules.mjs";

/** Client detail reads in flight at once (the same limit as `topology.build`'s device details). */
export const DETAIL_CONCURRENCY = 4;
/** How long a lane's networks are trusted. A network write or a different controller drops them sooner; a login or a same-controller refresh does not. */
export const NETWORKS_MAX_AGE_MS = 5 * 60 * 1000;
/** The most client MACs remembered; the oldest are dropped first. */
export const MAC_CACHE_CAP = 5000;
/** How long a client found to have no MAC on record (a 404, an answer without a MAC, one for another id) is not asked again: it may have reconnected. A MAC stays for the connection. */
export const MAC_ABSENT_MS = 5 * 60 * 1000;
/** How long a detail read that failed for a reason that may pass (a 5xx, a timeout, a transport error) is not asked again. */
export const MAC_RETRY_MS = 60 * 1000;
/** Consecutive failures that are not 404s after which a call stops starting detail reads. */
export const MAC_BREAKER = 4;

/** @type {Map<string, { networks: object[], epoch: string, at: number }>} */
const networkEntries = new Map();
/** @type {Map<string, { promise: Promise<object[]|null>, epoch: string, generation: number }>} */
const networkReads = new Map();
/** @type {Map<string, object>} */
const networkStatus = new Map();
/** @type {Map<string, { mac: string, epoch: string }>} */
const clientMacs = new Map();
/** Detail reads that learned nothing: `until` is the time (ms) the read may be tried again. */
/** @type {Map<string, { epoch: string, until: number }>} */
const macMisses = new Map();
/** Detail reads in flight, shared by concurrent calls. */
/** @type {Map<string, { promise: Promise<{ mac: string|null }>, epoch: string }>} */
const macReads = new Map();
let macReport = { lastRead: null, lastError: null };
/** Bumped by every network write: a read that started before one does not store its answer. */
let generation = 0;

const laneKey = (lane) => `${context.unifi.site}|${lane}`;
const macKey = (id) => `${context.unifi.site}|${id}`;
const stamp = () => new Date().toISOString();

/** The recordable part of an error: its code and HTTP status, nothing else. */
function failureOf(error) {
	return { code: typeof error?.code === "string" ? error.code : null, status: Number.isInteger(error?.status) ? error.status : null };
}

function statusOf(lane) {
	if (!networkStatus.has(lane)) networkStatus.set(lane, { status: "untried", at: null, count: 0, error: null });
	return networkStatus.get(lane);
}

/**
 * The network-write count now: take it before a read and hand it to `rememberNetworks`.
 * @returns {number}
 */
export function networksGeneration() {
	return generation;
}

/**
 * Stores the networks a lane just answered, so a `clients.list` right after needs no network read.
 * @param {"official"|"legacy"} lane
 * @param {object[]} networks the normalised networks
 * @param {number} [startedAt] `networksGeneration()` from before the read; the store is skipped when a network write moved it since
 * @returns {Promise<void>}
 */
export async function rememberNetworks(lane, networks, startedAt = generation) {
	const epoch = epochToken();
	// A network write that landed while the read was out makes what it read stale.
	if (startedAt !== generation) return;
	networkEntries.set(laneKey(lane), { networks: prepareNetworks(networks), epoch, at: Date.now() });
	networkStatus.set(lane, { status: "read", at: stamp(), count: networks.length, error: null });
}

/** Reads one lane's networks the way `networks.list` reads them. */
async function readLaneNetworks(lane) {
	if (lane === "legacy") return (await walkRead("networks.list", { confine: { lane: "legacy" } })).data;
	const overview = await walkRead("networks.list", { confine: { lane: "official" } });
	const networks = [];
	for (const entry of overview.data) {
		const detail = await walkRead("networks.get", { vars: { id: entry.id }, confine: { lane: "official" } });
		const normalized = officialNetworkFromDetail(detail.data);
		if (normalized) networks.push(normalized);
	}
	return networks;
}

/**
 * The lane's networks, prepared for placement: from the cache while it is fresh, else read (one read shared by concurrent callers).
 * @param {"official"|"legacy"} lane
 * @returns {Promise<object[]|null>} null when the read failed (nothing is cached for a failure)
 */
export async function networksFor(lane) {
	const key = laneKey(lane);
	const epoch = epochToken();
	const hit = networkEntries.get(key);
	if (hit && hit.epoch === epoch && Date.now() - hit.at < NETWORKS_MAX_AGE_MS) {
		statusOf(lane).status = "cached";
		return hit.networks;
	}
	const running = networkReads.get(key);
	if (running && running.epoch === epoch && running.generation === generation) return running.promise;
	const started = generation;
	const promise = (async () => {
		try {
			const networks = await readLaneNetworks(lane);
			const prepared = prepareNetworks(networks);
			if (started === generation) {
				networkEntries.set(key, { networks: prepared, epoch, at: Date.now() });
				networkStatus.set(lane, { status: "read", at: stamp(), count: networks.length, error: null });
			}
			return prepared;
		} catch (error) {
			networkStatus.set(lane, { status: "failed", at: stamp(), count: 0, error: failureOf(error) });
			return null;
		} finally {
			if (networkReads.get(key)?.promise === promise) networkReads.delete(key);
		}
	})();
	networkReads.set(key, { promise, epoch, generation: started });
	return promise;
}

/** Drops every lane's cached networks: a network was created, updated or deleted through this instance. */
export function dropNetworks() {
	generation += 1;
	networkEntries.clear();
	networkReads.clear();
}

/** Whether a failed read is a plain "not found" (404): the walk may report it as the error itself or as the one answer of an exhausted walk. */
function isNotFound(error) {
	if (error?.status === 404) return true;
	const attempts = Array.isArray(error?.attempts) ? error.attempts : [];
	return attempts.length > 0 && attempts.every((attempt) => attempt?.status === 404);
}

/** Reads one client's detail. Never throws: the outcome says what was learned. */
async function readMac(id) {
	try {
		const { data } = await walkRead("clients.get", { vars: { id }, confine: { lane: "official" } });
		const mac = data && data.id === id ? normalizeMac(data.macAddress) : null;
		return mac === null ? { mac: null, permanent: true } : { mac };
	} catch (error) {
		return { mac: null, permanent: isNotFound(error), notFound: isNotFound(error), error: failureOf(error) };
	}
}

/**
 * The MACs of official clients, from each client's detail (the overview rows carry none): cached ones first, the rest read
 * `DETAIL_CONCURRENCY` at a time, concurrent calls sharing one read per client.
 *
 * What a read learns is remembered, per connection: a MAC for as long as the connection lasts, or that there is none (an answer without one, for another id, or a 404) for `MAC_ABSENT_MS`. A failure
 * that may pass (a 5xx, a timeout, a transport error) is remembered for `MAC_RETRY_MS`. After `MAC_BREAKER` failures in a row that are not
 * 404s, the call starts no more reads: the clients left are `skipped` in the report and nothing is remembered about them.
 * @param {string[]} ids official client ids
 * @returns {Promise<Map<string, string>>} id to normalised MAC
 */
export async function macsFor(ids) {
	const epoch = epochToken();
	const now = Date.now();
	const found = new Map();
	const waits = [];
	const mine = [];
	// Classified and registered without an await in between, so a concurrent call sees these reads as in flight.
	for (const id of new Set(ids)) {
		const key = macKey(id);
		const hit = clientMacs.get(key);
		if (hit && hit.epoch === epoch) {
			found.set(id, hit.mac);
			continue;
		}
		const miss = macMisses.get(key);
		if (miss && miss.epoch === epoch && now < miss.until) continue;
		const running = macReads.get(key);
		if (running && running.epoch === epoch) {
			waits.push([id, running.promise]);
			continue;
		}
		let settle;
		const promise = new Promise((resolve) => (settle = resolve));
		macReads.set(key, { promise, epoch });
		mine.push({ id, key, settle });
	}
	let failed = 0;
	let skipped = 0;
	let streak = 0;
	let lastError = null;
	let next = 0;
	const done = (entry, outcome) => {
		if (macReads.get(entry.key)?.epoch === epoch) macReads.delete(entry.key);
		entry.settle(outcome);
	};
	const worker = async () => {
		while (next < mine.length) {
			const entry = mine[next++];
			if (streak >= MAC_BREAKER) {
				skipped += 1;
				done(entry, { mac: null });
				continue;
			}
			const outcome = await readMac(entry.id);
			if (outcome.mac !== null) {
				streak = 0;
				found.set(entry.id, outcome.mac);
				clientMacs.delete(entry.key);
				clientMacs.set(entry.key, { mac: outcome.mac, epoch });
				if (clientMacs.size > MAC_CACHE_CAP) clientMacs.delete(clientMacs.keys().next().value);
			} else {
				failed += 1;
				macMisses.set(entry.key, { epoch, until: Date.now() + (outcome.permanent ? MAC_ABSENT_MS : MAC_RETRY_MS) });
				if (macMisses.size > MAC_CACHE_CAP) macMisses.delete(macMisses.keys().next().value);
				if (outcome.error) {
					lastError = outcome.error;
					if (!outcome.notFound) streak += 1;
				}
			}
			done(entry, outcome);
		}
	};
	await Promise.all(Array.from({ length: Math.min(DETAIL_CONCURRENCY, mine.length) }, worker));
	for (const [id, promise] of waits) {
		const outcome = await promise;
		if (outcome.mac) found.set(id, outcome.mac);
	}
	if (mine.length > 0) macReport = { lastRead: { requested: mine.length, failed, skipped, at: stamp() }, lastError };
	return found;
}

/**
 * A copy of what enrichment has read and how it went, for `capabilities().enrich.sources`.
 * @returns {object}
 */
export function snapshot() {
	return structuredClone({
		"networks@official": statusOf("official"),
		"networks@legacy": statusOf("legacy"),
		"clientMacs@official": { cached: clientMacs.size, lastRead: macReport.lastRead, lastError: macReport.lastError }
	});
}
