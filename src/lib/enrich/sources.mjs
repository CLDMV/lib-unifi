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
 * session epoch, so a login, a re-login or `capabilities({ refresh: true })` drops them.
 */

import { context } from "@cldmv/slothlet/runtime";
import { walkRead } from "../crud.mjs";
import { currentEpochToken } from "../epoch.mjs";
import { normalizeMac } from "../normalize/client.mjs";
import { officialNetworkFromDetail } from "../normalize/network.mjs";
import { prepareNetworks } from "./rules.mjs";

/** Client detail reads in flight at once (the same limit as `topology.build`'s device details). */
export const DETAIL_CONCURRENCY = 4;
/** How long a lane's networks are trusted without a network write, a login or a refresh. */
export const NETWORKS_MAX_AGE_MS = 5 * 60 * 1000;
/** The most client MACs remembered; the oldest are dropped first. */
export const MAC_CACHE_CAP = 5000;

/** @type {Map<string, { networks: object[], epoch: string, at: number }>} */
const networkEntries = new Map();
/** @type {Map<string, { promise: Promise<object[]|null>, epoch: string, generation: number }>} */
const networkReads = new Map();
/** @type {Map<string, object>} */
const networkStatus = new Map();
/** @type {Map<string, { mac: string, epoch: string }>} */
const clientMacs = new Map();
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
 * Stores the networks a lane just answered, so a `clients.list` right after needs no network read.
 * @param {"official"|"legacy"} lane
 * @param {object[]} networks the normalised networks
 * @returns {Promise<void>}
 */
export async function rememberNetworks(lane, networks) {
	const epoch = await currentEpochToken();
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
	const epoch = await currentEpochToken();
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

/**
 * The MACs of official clients, from each client's detail (the overview rows carry none): cached ones first, the rest read
 * `DETAIL_CONCURRENCY` at a time. A detail that fails, has no valid MAC or answers for another id leaves that client out.
 * @param {string[]} ids official client ids
 * @returns {Promise<Map<string, string>>} id to normalised MAC
 */
export async function macsFor(ids) {
	const epoch = await currentEpochToken();
	const found = new Map();
	const todo = [];
	for (const id of new Set(ids)) {
		const hit = clientMacs.get(macKey(id));
		if (hit && hit.epoch === epoch) found.set(id, hit.mac);
		else todo.push(id);
	}
	if (todo.length === 0) return found;
	let failed = 0;
	let lastError = null;
	let next = 0;
	const worker = async () => {
		while (next < todo.length) {
			const id = todo[next++];
			try {
				const { data } = await walkRead("clients.get", { vars: { id }, confine: { lane: "official" } });
				const mac = data && data.id === id ? normalizeMac(data.macAddress) : null;
				if (mac === null) {
					failed += 1;
					continue;
				}
				found.set(id, mac);
				clientMacs.delete(macKey(id));
				clientMacs.set(macKey(id), { mac, epoch });
				if (clientMacs.size > MAC_CACHE_CAP) clientMacs.delete(clientMacs.keys().next().value);
			} catch (error) {
				failed += 1;
				lastError = failureOf(error);
			}
		}
	};
	await Promise.all(Array.from({ length: Math.min(DETAIL_CONCURRENCY, todo.length) }, worker));
	macReport = { lastRead: { requested: todo.length, failed, at: stamp() }, lastError };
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
