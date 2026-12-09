/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/crud.mjs
 *	@Date: 2026-11-28T04:42:29-08:00 (1795869749)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T04:56:06-08:00 (1795870566)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { self, context } from "@cldmv/slothlet/runtime";
import { transportsFor } from "#registry";
import { CapabilityError, TransportError } from "./errors.mjs";
import { envelopeData } from "./transport/request.mjs";

/**
 * @fileoverview The shared collection operations behind the thin leaves, r5
 * form: every call goes through the instance's bound transport entry
 * (src/lib/auth-client.mjs, looked up in the module-private registry under
 * the per-instance context handle `context.unifi.handle`) and names a
 * ROUTE-TABLE LEAF — the closure owns the method, the path template and the
 * dry-run gate, and decides only the site-scope bit of the route
 * (`topLevel`); the capability gates themselves live HERE (review nit: the
 * closure does not decide the required scope). A leaf never passes a URL, a
 * method or a path template, and nothing the composed api exposes reaches a
 * credential.
 *
 * Every write takes `{ dryRun: true }` and answers
 * `{ dryRun: true, capability, request: { method, url, body } }` without
 * sending anything — the closure builds that plan, so it can never name an
 * origin or a route the route table does not carry. Reads page through the
 * official list envelope (`officialRead`'s walker) or answer the legacy
 * `data` array (`legacyRead`).
 *
 * Capability gates: an official-only leaf needs the probed official surface
 * (`capabilities().official === true`); a legacy-only leaf needs the probed
 * legacy session (`capabilities().endpointVersion !== null`). Dual-path leaves
 * resolve per capability in the leaf itself.
 */

/**
 * The probed capability report.
 * @returns {Promise<object>}
 */
async function caps() {
	return self.capabilities();
}

/**
 * The instance's bound transport entry — the credentials' home, one step
 * removed from the context. Looked up under the per-instance context handle
 * (`context.unifi.handle`, placed by the factory) — the handle is `===`
 * itself across reload(), reload({keepInstanceID:true}) and restart(), so no
 * id string is read or parsed. (At the slothlet 4.0 bump
 * `reload({ keepInstanceID: true })` becomes `reload({ instance: "keep" })` —
 * swap the mention here, in src/index.mjs, src/lib/registry.mjs and the
 * README.) The entry exposes ONLY the route-table
 * dispatches: `call(leafName, args)` with `args.table` picking "official" or
 * "legacy", and `page(leafName, args)` for the official paged collections
 * (review M-1).
 * @returns {{ call: Function, page: Function }}
 * @throws {TransportError} when no transports are registered for this instance
 */
export function transports() {
	let handle;
	try {
		handle = context.unifi?.handle;
	} catch {
		// Outside any slothlet context the ambient context is unresolvable —
		// the same fail-closed answer as a missing registration.
		handle = undefined;
	}
	const registered = handle ? transportsFor(handle) : null;
	if (!registered) {
		throw new TransportError(
			"TRANSPORT_NOT_REGISTERED",
			"no transports are registered for this instance — compose the library with createUnifi()"
		);
	}
	return registered;
}

/**
 * The official-surface gate: the probed report must say the official surface
 * is usable.
 * @param {string} capability leaf capability name, e.g. "firewall.policies"
 * @param {object} [report] a cached capability report (skips the probe)
 * @returns {Promise<object>} the capability report
 */
export async function officialGate(capability, report) {
	const report_ = report ?? (await caps());
	if (report_.official !== true) {
		throw new CapabilityError(
			"CAPABILITY_UNAVAILABLE",
			`the ${capability} surface is official-Integration-API only and the official path is unavailable (no API key, or the controller refused it)`,
			{
				capability,
				hint: report_.officialError
					? `the official probe failed: ${report_.officialError.message}`
					: "give createUnifi an apiKey the controller accepts"
			}
		);
	}
	return report_;
}

/**
 * A legacy surface gate: the probe must have logged in (endpointVersion set).
 * @param {string} capability
 * @param {object} [report]
 * @returns {Promise<object>} the capability report
 */
export async function requireLegacy(capability, report) {
	const report_ = report ?? (await caps());
	if (report_.endpointVersion === null) {
		throw new CapabilityError(
			"CAPABILITY_UNAVAILABLE",
			`the ${capability} surface is legacy-controller-API only and the legacy path is unavailable (no legacy credentials, or the login was refused)`,
			{
				capability,
				hint: report_.authError ? `the legacy login failed: ${report_.authError.message}` : "pass credentials.legacy to createUnifi"
			}
		);
	}
	return report_;
}

/**
 * The capability string a route-table leaf gates on — its leaf prefix
 * ("wlans.list" gates the "wlans" surface).
 * @param {string} leafName
 * @returns {string}
 */
function gateCapability(leafName) {
	return leafName.split(".").slice(0, -1).join(".");
}

/**
 * Pages through an official list route until every item has been fetched, with
 * the sanity checks that keep a partial page from being mistaken for a
 * complete listing (missing page fields, an empty page before totalCount, a
 * totalCount that drifts between pages, repeated ids). Ungated — the probe
 * and the error tests walk routes before any capability report exists; the
 * leaf-facing `officialRead` gates first.
 *
 * @param {string} leafName an OFFICIAL_PLANS list route, e.g. "clients.list"
 * @param {{ maxPages?: number, idOf?: (item: any) => string|null }} [options]
 *   `idOf` enables the repeated-id check; pass null to skip it.
 * @returns {Promise<any[]>} every item across the pages
 * @throws {ApiError} on any non-2xx page
 * @throws {TransportError} when a page is not a trustworthy listing
 */
export async function officialPages(leafName, options = {}) {
	const { maxPages = 50, idOf = (item) => item?.id } = options;
	const pageRoute = transports().page;
	const items = [];
	const seen = new Set();
	let total = -1;

	for (let page = 0; page < maxPages; page++) {
		const offset = items.length;
		const body = await pageRoute(leafName, { offset });
		if (
			!body ||
			typeof body !== "object" ||
			!Array.isArray(body.data) ||
			typeof body.totalCount !== "number" ||
			typeof body.count !== "number"
		) {
			throw new TransportError("TRANSPORT_PAGE_INCOMPLETE", `list page at offset ${offset} of ${leafName} has no data/totalCount/count`);
		}
		if (total >= 0 && body.totalCount !== total) {
			throw new TransportError("TRANSPORT_PAGE_DRIFT", `totalCount changed from ${total} to ${body.totalCount} while paging ${leafName}`);
		}
		total = body.totalCount;
		if (body.count !== body.data.length) {
			throw new TransportError(
				"TRANSPORT_PAGE_INCOMPLETE",
				`page at offset ${offset} of ${leafName} reports count ${body.count} for ${body.data.length} items`
			);
		}
		if (body.data.length === 0 && offset < total) {
			throw new TransportError("TRANSPORT_PAGE_INCOMPLETE", `empty page at offset ${offset} of ${total} while paging ${leafName}`);
		}
		for (const item of body.data) {
			if (idOf) {
				const id = idOf(item);
				if (id === undefined || id === null || id === "") {
					throw new TransportError("TRANSPORT_PAGE_INCOMPLETE", `page at offset ${offset} of ${leafName} contains an item without an id`);
				}
				if (seen.has(id)) {
					throw new TransportError("TRANSPORT_PAGE_REPEAT", `page at offset ${offset} of ${leafName} repeats id ${id}`);
				}
				seen.add(id);
			}
			items.push(item);
		}
		if (items.length >= total) return items;
	}
	throw new TransportError("TRANSPORT_PAGE_DRIFT", `listing ${leafName} did not complete within ${maxPages} pages`);
}

/**
 * Lists an official collection through its route-table name, gated on the
 * probed official surface (the leaves' entry point).
 * @param {string} leafName e.g. "clients.list"
 * @param {{ maxPages?: number, idOf?: (item: any) => string|null }} [options]
 * @returns {Promise<any[]>}
 */
export async function officialRead(leafName, options = {}) {
	await officialGate(gateCapability(leafName));
	return officialPages(leafName, options);
}

/**
 * Reads one site-scoped official resource through its route-table name,
 * gated on the probed official surface.
 * @param {string} leafName e.g. "firewall.policies.get"
 * @param {{ id?: string|number, portIdx?: string|number }} [vars] the route's id slots
 * @returns {Promise<any>} the resource as the API answers it
 */
export async function officialGet(leafName, vars = {}) {
	await officialGate(gateCapability(leafName));
	return transports().call(leafName, { ...vars, table: "official" });
}

/**
 * Runs one official route-table write (POST/PUT/PATCH/DELETE), honoring
 * `dryRun` — the dry-run plan is the closure's own answer and sends nothing.
 * `dryRun` is snapshotted ONCE off the caller's options (review S-2): a
 * getter that flips between reads cannot answer dry to the gate and real to
 * the send.
 *
 * @param {string} leafName an OFFICIAL_PLANS write route, e.g. "firewall.policies.create"
 * @param {{ id?: string|number, portIdx?: string|number, body?: object|null }} [vars]
 * @param {{ dryRun?: boolean }} [options]
 * @returns {Promise<object|any>} the dry-run plan, or `{ ok: true, capability: "official", response }`
 */
export async function officialWrite(leafName, vars = {}, options = {}) {
	await officialGate(gateCapability(leafName));
	const dryRun = options?.dryRun === true;
	const plan = await transports().call(leafName, { ...vars, table: "official", dryRun });
	if (dryRun) return plan;
	return { ok: true, capability: "official", response: plan };
}

/**
 * Reads a legacy collection through its route-table name and unwraps the
 * envelope.
 * @param {string} leafName a LEGACY_PLANS route, e.g. "radius.users.list"
 * @param {{ id?: string, siteKey?: string, relogin?: boolean }} [vars]
 * @returns {Promise<any[]>} the data rows
 */
export async function legacyRead(leafName, vars = {}) {
	await requireLegacy(leafName.split(".").slice(0, -1).join(".") || leafName);
	const body = await transports().call(leafName, { ...vars, table: "legacy" });
	return envelopeData(body);
}

/**
 * Runs one legacy route-table write (POST/PUT/DELETE), honoring `dryRun` —
 * snapshotted once off the caller's options (review S-2, same getter-flip
 * class as officialWrite).
 *
 * @param {string} leafName a LEGACY_PLANS write route, e.g. "radius.users.create"
 * @param {{ id?: string, data?: object|any[]|null, siteKey?: string, relogin?: boolean }} [vars]
 * @param {{ dryRun?: boolean }} [options]
 * @returns {Promise<object|any>} the dry-run plan, or
 *   `{ ok: true, capability: "legacy", response }` — a write that returns
 *   succeeded: a non-2xx answer, or a 2xx whose `meta.rc` is `"error"`, throws
 *   an ApiError instead, so `ok` is always true on a returned write
 */
export async function legacyWrite(leafName, vars = {}, options = {}) {
	await requireLegacy(leafName.split(".").slice(0, -1).join(".") || leafName);
	const dryRun = options?.dryRun === true;
	const response = await transports().call(leafName, { ...vars, table: "legacy", dryRun });
	if (dryRun) return response;
	return { ok: true, capability: "legacy", response };
}
