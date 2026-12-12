/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/rows/plans.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:00:00-08:00 (1796889600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The two route plans the closures answer by leaf name, generated from the row table instead of written out by hand
 * (lib-unifi#33 stage 11). A plan is what a dispatch that names no row falls back to: the legacy closure resolves it through the compat
 * view (`endpoint` is a key of `endpoints.network`), the official one reads the path template straight from it. A dispatch that names a row
 * reads the row itself; both reach the same request.
 *
 * - `deriveOfficialPlans(rows)` takes every official row: `relative` is the row's path, `topLevel` is an `official-root` prefix, and the
 *   `{id}` and `{portIdx}` slots in the path become `needsId` and `needsPort`.
 * - `deriveLegacyPlans(rows)` takes the operations in `LEGACY_PLAN_OPS`, the ones the leaf-name dispatch has always answered (the table
 *   holds more legacy operations than that, such as the static-DNS delete rows, which only a row dispatch reaches). The method and the id
 *   slot come from the row that carries the `endpoint` key, the `legacy` bucket first (the row the bucket dispatch reaches on a plain
 *   controller); for an operation none of whose rows carries one (`networks.get`, which reads the path `networks.update` writes) the key is
 *   the entry whose template is the operation's own first sendable row, and the method and id slot are that row's.
 *
 * Both return plain objects; the closures wrap them in null-prototype objects so a prototype name never resolves as a route.
 */

/** The legacy operations the leaf-name dispatch answers. The list is the one hand-written part: which operations a no-row call reaches. */
export const LEGACY_PLAN_OPS = Object.freeze([
	"networks.list",
	"networks.get",
	"networks.update",
	"clients.list",
	"clients.records",
	"clients.get",
	"clients.fixed.ip.set",
	"devices.list",
	"devices.get",
	"devices.statistics.list",
	"devices.config.update",
	"admins.list",
	"admins.get",
	"radius.users.list",
	"radius.users.create",
	"radius.users.update",
	"radius.users.delete",
	"dns.records.list",
	"dns.forward.create",
	"dns.forward.update",
	"sites.list",
	"switching.ports.list"
]);

/**
 * The query parameters an official route REQUIRES, by operation: the names of its slots, nothing else. The closure fills each from the
 * dispatch's argument of the same name, coerces it to a string once, validates it like an id slot and encodes it. A route not listed
 * here takes no query from the caller, and no route takes an open `query` argument (null-prototype: a prototype name is never a route).
 * @type {Readonly<Record<string, readonly string[]>>}
 */
export const OFFICIAL_QUERY_SLOTS = Object.freeze(
	Object.assign(Object.create(null), {
		"firewall.policies.ordering.get": Object.freeze(["sourceFirewallZoneId", "destinationFirewallZoneId"]),
		"firewall.policies.ordering.set": Object.freeze(["sourceFirewallZoneId", "destinationFirewallZoneId"])
	})
);

/**
 * The official plans, one per official row.
 * @param {ReadonlyArray<import("./table.mjs").Row>} rows
 * @returns {Record<string, { relative: string, method: string, topLevel?: true, needsId?: true, needsPort?: true }>}
 */
export function deriveOfficialPlans(rows) {
	const plans = {};
	for (const row of rows) {
		if (row.lane !== "official") continue;
		plans[row.op] = {
			relative: row.path,
			method: row.method,
			...(row.prefix === "official-root" ? { topLevel: true } : {}),
			...(row.path.includes("{id}") ? { needsId: true } : {}),
			...(row.path.includes("{portIdx}") ? { needsPort: true } : {})
		};
	}
	return plans;
}

/**
 * The row and the endpoint key a plan is taken from among some rows: the first compat entry of the network endpoint table in the `legacy`
 * bucket, else the first of any bucket.
 * @param {ReadonlyArray<import("./table.mjs").Row>} rows
 * @returns {{ row: import("./table.mjs").Row, key: string }|null}
 */
function endpointOf(rows) {
	const entries = rows.flatMap((row) => row.compat.filter((entry) => entry.type === "network").map((entry) => ({ row, ...entry })));
	const chosen = entries.find((entry) => entry.bucket === "legacy") ?? entries[0];
	return chosen ? { row: chosen.row, key: chosen.key } : null;
}

/**
 * The legacy plans, one per operation in `LEGACY_PLAN_OPS`.
 * @param {ReadonlyArray<import("./table.mjs").Row>} rows
 * @param {ReadonlyArray<string>} [ops]
 * @returns {Record<string, { endpoint: string, method: string, needsId?: "id" }>}
 * @throws {Error} when an operation has no sendable legacy row, or no endpoint key to name its route
 */
export function deriveLegacyPlans(rows, ops = LEGACY_PLAN_OPS) {
	const plans = {};
	for (const op of ops) {
		const legacy = rows.filter((row) => row.op === op && row.lane === "legacy");
		const primary = legacy.find((row) => row.ready && !row.derived && row.kind !== "read-command" && typeof row.path === "string");
		if (!primary) throw new Error(`no sendable legacy row for ${op}: the leaf-name dispatch has no route to answer`);
		// The endpoint key and the row it belongs to. A row with no compat entry reads a path another row owns (`networks.get` reads the
		// path `networks.update` writes): its own method and id slot stay, and the key is the one whose template is that path.
		const owned = endpointOf(legacy);
		const shared = owned ? null : endpointOf(rows.filter((row) => row.path === primary.path));
		const source = owned ? owned.row : primary;
		const endpoint = (owned ?? shared)?.key;
		if (!endpoint) throw new Error(`no endpoint key for ${op}: none of its legacy rows is in the compat view`);
		plans[op] = { endpoint, method: source.method, ...(source.path.includes("{id}") ? { needsId: "id" } : {}) };
	}
	return plans;
}
