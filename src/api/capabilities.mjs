/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/capabilities.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T18:52:11-08:00 (1797130331)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { runProbe } from "../lib/probe.mjs";
import { buildOperations } from "../lib/operations.mjs";
import { epochToken } from "../lib/session.mjs";
import { composedSettings, laneOf } from "../lib/crud.mjs";
import { enrichReport } from "../lib/enrich/index.mjs";
import { hasLegacySession } from "../lib/legacy-session.mjs";

/**
 * @fileoverview The capability probe as a leaf: which of the two API paths
 * carries each capability, and the controller version. The result is cached
 * per instance — pass `{ refresh: true }` to probe again.
 *
 *   `await unifi.capabilities();`
 *   // {
 *   //   networks: "official" | "legacy" | "none",
 *   //   clients: "official" | "legacy" | "none",
 *   //   fixedIp: "legacy" | "none",
 *   //   ip: { device: "official" | "legacy" | "none", client: "official" | "legacy" | "none" }, // which API carries the address writes
 *   //   dns: { records: "official" | "legacy" | "none", forward: "official" | "legacy" | "none", family: "static-dns:v2" | "static-dns:rest" | null, forwardReason: "dns-unread" | "version-unread" | "version-too-old" | null }, // family: the legacy static-DNS collection that answered the probe; forwardReason: why forward is "none", null when a store was found
 *   //   version: "10.2.105" | null, applicationVersion: string | null,
 *   //   updateAvailable: boolean | null, site: <official site uuid> | null,
 *   //   legacyLogin: boolean, // whether the legacy login worked at probe time; the lane topology.build reads by default
 *   //   endpointVersion: "unifi_os_v2" | "unifi_os_v1" | "legacy" | null, // DEPRECATED, see below
 *   //   controller: { surface, network: { version, from }, os: { version, from }, model, ... },
 *   //   applications: { network, protect, access }, // each { state: "found" | "not-found" | "unknown", reason, from } — what runs on the console at baseUrl (lib-unifi#58); `from` names where a `found` came from (the version source, "bootstrap", or null for the uncredentialed round)
 *   //   previousVersion: { network: { version, from, raw } | null, os: { version, from } | null }, // what was read before `controller`'s versions
 *   //   operations: { "<operation>": { status, row, reason, after, planned, attempts, skipped, error, at }, ... },
 *   //   enrich: { enabled, leaves: { "<leaf>": ["<derived field>", ...] }, sources: { "networks@official", "networks@legacy", "clientMacs@official" } }
 *   // }
 *
 * `capabilities({ refresh: true })` reports what it read, so a version it could not read is null. `previousVersion` holds the versions
 * read before: `{ network: { version, from, raw } | null, os: { version, from } | null }`. It is the last different version when a
 * version was read, and the last one read when it was not. It is for information only, and starts over on a new connection. After a
 * refresh that lost the Network version, the next call probes once more; that retry only adds to the report, and fails silently. After updating the controller, call
 * `capabilities({ refresh: true })`: the library does not notice an update by itself.
 *
 * `endpointVersion` is deprecated: it is kept, computed exactly as before, for callers that read it, but no call picks its lane
 * from it any more (`legacyLogin` says whether the legacy login worked). A saved RADIUS sync plan still carries it, and is refused on an
 * instance with a different one. Read `controller` (the surface and the Network and OS versions, each with the field it came from) instead.
 * It goes away in the next major.
 *
 * `operations` has one entry per operation the library walks (the route table's rows tried newest first, a refusal moving to the next
 * row). Each entry says what the last call did: `status` is "answered", "unavailable" (every row refused, or none could be tried),
 * "error" (a terminal error stopped the walk), "untried" or "not-migrated" (the probe's own `info` read, the one operation that stays off the walk); `row` is the row id that answered and `reason` why it was tried when it
 * was ("cached", "family-affinity", "range-match", "newest", "fallback", "pinned"); `after` lists the rows that did not answer before it;
 * `attempts` is the last 20 requests sent (row, method, path template, status, controller code, timing; `attemptCount` is the total), never a host, a body or an id;
 * `skipped` lists the rows that were not tried and why ("not-ready", "lane-unavailable", "lane-confined", "derived", "pinned");
 * `planned` is the row the next call would try first and the order it would walk the rest, computed without sending anything.
 *
 * `enrich` says whether enrichment (the derived fields on `clients.list`, `networks.list`, `devices.list` and `topology.build`) is on for the
 * instance, which fields each leaf derives, and how enrichment's own extra reads went: `sources["networks@<lane>"]` is `{ status: "untried" |
 * "read" | "cached" | "failed", at, count, error }` and `sources["clientMacs@official"]` is `{ cached, lastRead: { requested, failed, at } | null,
 * lastError }`. An error is `{ code, status }`; no id, MAC, host or body is reported. The reads themselves also appear under the walked
 * operations they went through (`networks.list`, `networks.get`, `clients.get`). `capabilities()` itself never enriches and never reads for it.
 *
 * @param {{ refresh?: boolean }} [options]
 * @returns {Promise<object>} the capability report (see lib/probe.mjs for the rules), with a live `operations` block and the `enrich` block
 */
export async function capabilities(options = {}) {
	// The compose-time site and enrich setting, read once before anything awaits: an instance that shuts down while the report is being
	// built still gets the report it started, as it did when these came from the context.
	const { site, enrich } = composedSettings();
	const report = await runProbe(options);
	// An id-bearing operation is confined to the lane its ids came from; the plan says what the call would do, so it follows the same lane.
	const session = hasLegacySession(report);
	const idOps = {
		"networks.get": ["networks.list", report.networks, false],
		"networks.update": ["networks.list", report.networks, false],
		"clients.get": ["clients.list", report.clients, session],
		"devices.get": ["devices.list", report.devices, session]
	};
	const confined = {};
	for (const [op, [listOp, verdict, legacySession]] of Object.entries(idOps)) {
		confined[op] = { lane: (await laneOf(listOp, verdict, { legacySession, site })) ?? "none" };
	}
	// The forward writes take their lane from the probe verdict alone, so the plan does too.
	for (const op of ["dns.forward.create", "dns.forward.update"]) {
		confined[op] = { lane: report.dns?.forward === "official" || report.dns?.forward === "legacy" ? report.dns.forward : "none" };
	}
	const operations = await buildOperations(report, {
		siteKey: site,
		epoch: epochToken(),
		confine: (op) => confined[op] ?? null
	});
	// A copy all the way down: what a caller does to the report never reaches the cached probe the routing reads.
	return structuredClone({ ...report, operations, enrich: enrichReport(enrich) });
}
