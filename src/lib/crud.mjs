/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/crud.mjs
 *	@Date: 2026-11-28T04:42:29-08:00 (1795869749)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T20:06:35-08:00 (1797134795)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { context, instanceID } from "@cldmv/slothlet/runtime";
import { transportsFor } from "#registry";
import { CapabilityError, TransportError, ValidationError } from "./errors.mjs";
import { ANSWER_STATUS_BOX } from "./answer-status.mjs";
import { envelopeData } from "./transport/request.mjs";
import { ROWS } from "./rows/table.mjs";
import { handlerFor } from "./rows/handlers.mjs";
import { epochToken, idLanes, rowCache, walkLog } from "./session.mjs";
import { lanesForOp, verdictGatesLanes } from "./lanes.mjs";
import { formsOf, walk } from "./walk.mjs";
import { listAtOf } from "./classify.mjs";
import { runProbe } from "./probe.mjs";
import { ID_KEY as OFFICIAL_ID_KEY, OFFICIAL_ID, officialPageShape } from "./drivers/official.mjs";
import { CONTROLLER_ID, ID_KEY as CONTROLLER_ID_KEY } from "./drivers/controller.mjs";
import { normalizeMac } from "./normalize/client.mjs";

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
 * official list envelope (`officialPages`) or answer the legacy `data`
 * array, through the walk (`walkRead`, `walkLegacyRows`).
 *
 * Capability gates: an official-only leaf needs the probed official surface
 * (`capabilities().official === true`); a legacy-only leaf needs the probed
 * legacy session (`capabilities().legacyLogin === true`). Dual-path leaves
 * resolve per capability in the leaf itself.
 *
 * What the two APIs do differently is not decided here: the id shapes and the
 * id fields, the official paged envelope and the controller's error envelope
 * live in the per-API drivers (`drivers/official.mjs`, `drivers/controller.mjs`,
 * lib-unifi#63 step 5), and this file asks them for the shapes it guards on.
 * The gates themselves (this file's official and legacy gate helpers) and the
 * walk machinery are shared and stay.
 */

/**
 * The probed capability report.
 * @returns {Promise<object>}
 */
async function caps() {
	// The probed report itself, not the public `capabilities()` leaf: that one also builds the `operations` block (a dry walk of every
	// operation) and every gated call would pay for it.
	return runProbe();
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
	let running;
	try {
		handle = context.unifi?.handle;
		// The id slothlet reports for the running call: `<instance id>` plus, inside a `context.run`, a `__run_…` suffix.
		running = String(instanceID).split("__run_")[0];
	} catch {
		// Outside any slothlet context the ambient context is unresolvable —
		// the same fail-closed answer as a missing registration.
		handle = undefined;
	}
	// The handle comes from the context, which a caller can change; the instance id comes from slothlet. The entry answers only the
	// instance it was bound under, so a swapped-in handle from another instance finds nothing.
	const registered = handle ? transportsFor(handle, running) : null;
	if (!registered) {
		throw new TransportError(
			"TRANSPORT_NOT_REGISTERED",
			"no transports are registered for this instance — compose the library with createUnifi()"
		);
	}
	return registered;
}

/**
 * The site and the other settings this instance was composed with (`site`, `baseUrl`, `officialBase`, `enrich`). One instance serves
 * one site: every leaf and transport reads these, never the call context, so mutating `context.unifi` or running a `context.run`
 * override after compose moves no request. A frozen, non-secret object.
 * @returns {Readonly<{ site: string, baseUrl: string, officialBase: string, enrich: boolean }>}
 * @throws {TransportError} when no transports are registered for this instance, and the shutdown refusal after the instance was shut down
 */
export function composedSettings() {
	return transports().composed();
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
	if (report_.official !== true) throw officialOnly(capability, report_);
	return report_;
}

/**
 * The refusal of an official-only operation when the official lane is unusable (what `officialGate` said).
 * @param {string} capability leaf capability name, e.g. "dns.records"
 * @param {object} report
 * @returns {CapabilityError}
 */
export function officialOnly(capability, report) {
	return new CapabilityError(
		"CAPABILITY_UNAVAILABLE",
		`the ${capability} surface is official-Integration-API only and the official path is unavailable (no API key, or the controller refused it)`,
		{
			capability,
			hint: report?.officialError
				? `the official probe failed: ${report.officialError.message}`
				: "give createUnifi an apiKey the controller accepts"
		}
	);
}

/**
 * A legacy surface gate: the probe must have logged in (`legacyLogin`).
 * @param {string} capability
 * @param {object} [report]
 * @returns {Promise<object>} the capability report
 */
export async function requireLegacy(capability, report) {
	const report_ = report ?? (await caps());
	if (report_?.legacyLogin !== true) {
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
 * leaf-facing walk gates first.
 *
 * @param {string} leafName an OFFICIAL_PLANS list route, e.g. "clients.list"
 * @param {{ maxPages?: number, idOf?: (item: any) => string|null, row?: string }} [options]
 *   `idOf` enables the repeated-id check; pass null to skip it. `row` names a row of the leaf (the walk's own dispatch): the first page's
 *   refusal is then tagged with the row, a later page's error carries its 1-based `page` and no `route`.
 * @returns {Promise<any[]>} every item across the pages
 * @throws {ApiError} on any non-2xx page
 * @throws {TransportError} when a page is not a trustworthy listing
 */
export async function officialPages(leafName, options = {}) {
	const { maxPages = 50, idOf = (item) => item?.id, row } = options;
	const pageRoute = transports().page;
	const items = [];
	const seen = new Set();
	let total = -1;

	for (let page = 0; page < maxPages; page++) {
		const offset = items.length;
		const body = await pageRoute(leafName, { offset, ...(row ? { row, pageNumber: page + 1 } : {}) });
		// Only the shape refusal — no data/totalCount/count, the design's `{}` / "no list where it should be" — carries the row's tag
		// on page 1 (lib-unifi#63 step 7a S7-3, narrowed r2 M1): page 1 of the row's own dispatch carries `route`, and the classifier
		// tells the row's own first page apart by it and calls it wrong data, so the walk tries the next route. A page whose shape
		// held but cannot be trusted to be complete — a gap, a count mismatch, an empty page before `totalCount`, an item without an
		// id — and a drift or repeat are terminal either way: the design ends the call, and the call never counts a half-trusted
		// listing as "nothing fitted", so a page-1 gap is not tagged (tagging it with the route would make it wrong data). A later
		// page tags every error it raises with its 1-based `page` (r3 L9): the classification does not change — a later page is
		// terminal whatever it carries — the tag says which page broke.
		const tag = (error) => {
			if (row && page === 0) error.route = row;
			else if (page > 0) error.page = page + 1;
			return error;
		};
		const laterTag = (error) => (page > 0 ? tag(error) : error);
		if (!officialPageShape(body)) {
			throw tag(
				new TransportError("TRANSPORT_PAGE_INCOMPLETE", `list page at offset ${offset} of ${leafName} has no data/totalCount/count`)
			);
		}
		if (total >= 0 && body.totalCount !== total) {
			throw laterTag(
				new TransportError("TRANSPORT_PAGE_DRIFT", `totalCount changed from ${total} to ${body.totalCount} while paging ${leafName}`)
			);
		}
		total = body.totalCount;
		if (body.count !== body.data.length) {
			throw laterTag(
				new TransportError(
					"TRANSPORT_PAGE_INCOMPLETE",
					`page at offset ${offset} of ${leafName} reports count ${body.count} for ${body.data.length} items`
				)
			);
		}
		if (body.data.length === 0 && offset < total) {
			throw laterTag(
				new TransportError("TRANSPORT_PAGE_INCOMPLETE", `empty page at offset ${offset} of ${total} while paging ${leafName}`)
			);
		}
		for (const item of body.data) {
			if (idOf) {
				const id = idOf(item);
				if (id === undefined || id === null || id === "") {
					throw laterTag(
						new TransportError("TRANSPORT_PAGE_INCOMPLETE", `page at offset ${offset} of ${leafName} contains an item without an id`)
					);
				}
				if (seen.has(id)) {
					throw laterTag(new TransportError("TRANSPORT_PAGE_REPEAT", `page at offset ${offset} of ${leafName} repeats id ${id}`));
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
 * The refusal an official-only operation raises when no row could be tried, in the leaf's own words (what `officialGate` said).
 * @param {string} op the route-table leaf name, e.g. "wlans.list"
 * @returns {(report: object) => CapabilityError}
 */
export const officialOnlyRefusal = (op) => (report) => officialOnly(gateCapability(op), report);

/**
 * Lists an official-only collection through the walk: its one official row, paged, with the sanity checks of `officialPages`. The leaf
 * keeps its own refusal when the official surface is unusable (nothing is sent); a refusal of the row is that row's own `ApiError` with the
 * attempt on it (a lone row's error is rethrown, never `CAPABILITY_UNAVAILABLE`).
 * @param {string} op the route-table leaf name, e.g. "wlans.list"
 * @param {{ idOf?: ((item: any) => string|null)|null }} [options] `idOf` enables the repeated-id check; null skips it
 * @returns {Promise<any[]>} every item across the pages
 */
export async function officialOnlyRead(op, options = {}) {
	const { idOf } = options;
	const result = await walkRead(op, {
		confine: { lane: "official" },
		unavailable: officialOnlyRefusal(op),
		...(idOf !== undefined ? { idOf } : {})
	});
	return result.data;
}

/**
 * Reads one official-only resource through the walk (a detail read, or a single answer such as an ordering).
 * @param {string} op the route-table leaf name, e.g. "wlans.get"
 * @param {{ id?: string|number, portIdx?: string|number, sourceFirewallZoneId?: string, destinationFirewallZoneId?: string }} [vars] the
 *   route's id slots and required query slots
 * @returns {Promise<any>} the resource as the API answers it
 */
export async function officialOnlyGet(op, vars = {}) {
	const result = await walkRead(op, {
		vars: slotsOf(vars),
		confine: { lane: "official" },
		paged: false,
		unavailable: officialOnlyRefusal(op)
	});
	return result.data;
}

/**
 * Runs one official-only write (POST/PUT/PATCH/DELETE) through the walk, honoring `dryRun` like every write: it is snapshotted once off the
 * caller's options (review S-2) and sends nothing. An answer carries `row` and `attempts` on top of `{ ok, capability, response }`; a dry
 * run adds `row` and `candidates` to the closure's plan; a failure carries `attempts` and `writeState`.
 * @param {string} op the route-table leaf name, e.g. "wlans.create"
 * @param {{ id?: string|number, portIdx?: string|number, sourceFirewallZoneId?: string, destinationFirewallZoneId?: string, body?: object|null }} [vars]
 * @param {{ dryRun?: boolean }} [options]
 * @returns {Promise<object>}
 */
export async function officialOnlyWrite(op, vars = {}, options = {}) {
	const dryRun = options?.dryRun === true;
	return walkWrite(
		op,
		{
			vars: slotsOf(vars),
			input: vars?.body ?? null,
			confine: { lane: "official" },
			unavailable: officialOnlyRefusal(op)
		},
		{ dryRun }
	);
}

/** The row table by id, for the lane of a cached row. */
const rowById = new Map(ROWS.map((row) => [row.id, row]));

/**
 * The lane an id-bearing or read-modify-write operation stays in, which is the lane its ids came from: the row that answered the list read
 * (the cached row while its connection is current, else the last answered unconfined list walk), else the lane
 * the probe found for the capability. The walk then runs every family of that lane and never leaves it.
 *
 * Returns null when nothing names a lane: the probe found the collection unusable on both lanes (`"none"`) and no list read has answered.
 * The caller then refuses without sending a request, as the probe verdict has always made it do. `legacySession` is for the operations
 * that only ever needed a legacy login, not a legacy verdict (`clients.get`, `devices.get`): there a `"none"` verdict still reads legacy
 * when a legacy session exists.
 *
 * A remembered lane that is no longer usable (the next probe says the collection is not served there) is not swapped for the other lane:
 * the call fails closed, sending nothing, until the next list call records the lane the ids come from now.
 * @param {string} listOp the list operation the id came from, e.g. "networks.list"
 * @param {string} probed the report's value for the capability: "official", "legacy" or "none"
 * @param {{ legacySession?: boolean, site?: string }} [options] `site`: the composed site, when the caller already read it
 * @returns {Promise<"official"|"legacy"|null>}
 */
export async function laneOf(listOp, probed, options = {}) {
	const site = options.site ?? composedSettings().site;
	const entry = rowCache.get(site, listOp, epochToken());
	const cached = entry ? rowById.get(entry.rowId) : null;
	if (cached) return cached.lane;
	const last = walkLog.get(site, listOp);
	const remembered = last?.status === "answered" && !last.confined ? rowById.get(last.row) : null;
	if (remembered) return remembered.lane;
	if (probed === "official" || probed === "legacy") return probed;
	return options.legacySession === true ? "legacy" : null;
}

/**
 * The refusal of an operation the instance has no usable route for, in the words the leaf has always used.
 * @param {string} capability e.g. "networks"
 * @param {string} message
 * @param {string} [hint]
 * @returns {CapabilityError}
 */
export function noSurface(capability, message, hint = "give createUnifi an apiKey or legacy credentials the controller accepts") {
	return new CapabilityError("CAPABILITY_UNAVAILABLE", message, { capability, hint });
}

/**
 * The refusal of a legacy-only operation when the legacy lane is unusable (what `requireLegacy` said).
 * @param {string} capability
 * @param {object} report
 * @returns {CapabilityError}
 */
export function legacyOnly(capability, report) {
	return new CapabilityError(
		"CAPABILITY_UNAVAILABLE",
		`the ${capability} surface is legacy-controller-API only and the legacy path is unavailable (no legacy credentials, or the login was refused)`,
		{
			capability,
			hint: report?.authError ? `the legacy login failed: ${report.authError.message}` : "pass credentials.legacy to createUnifi"
		}
	);
}

/**
 * Whether the id's form lane may take the call (design Q22 (a), r3): the lane's gate passes — the legacy login succeeded for legacy,
 * the official surface exists for official — and the probe did not certainly close it. A strict collection's verdict gates both lanes: "none"
 * closes legacy, and "legacy" or "none" close the official route (the probe certainly saw it refused there — a 401, a 403, a 404 or
 * a 405). A non-strict collection's legacy lane is closed by the session alone, and its official lane only by a "none". A lane the
 * probe could not prove (a 5xx, wrong data, a timeout — the design's open list) is open. `legacyLogin` says the legacy login
 * succeeded (`hasLegacySession(caps, true)`); a legacy-form id takes the legacy lane only when the login worked — credentials that
 * are configured but refused leave the lane closed, and the call is refused at once (r4 M1), not sent anywhere else. It is separate
 * from `legacySession`, which is the fallback flag `laneOf` reads and which a strict operation's leaf keeps false (the verdict gates
 * that fallback, as the confined plan's lane always said).
 * @param {"official"|"legacy"} lane the lane the id's form asks for
 * @param {string} listOp the list operation the id came from
 * @param {string} probed the report's verdict for the collection
 * @param {{ legacySession?: boolean, legacyLogin?: boolean, officialSession?: boolean }} options
 * @returns {boolean}
 */
function formLaneUsable(lane, listOp, probed, options) {
	const strict = verdictGatesLanes(listOp);
	if (lane === "legacy") return (options.legacyLogin ?? options.legacySession) === true && !(strict && probed === "none");
	return options.officialSession === true && (strict ? probed === "official" : probed !== "none");
}

/**
 * The lane an id-bearing operation uses for one id. A remembered id keeps the lane the list that returned it answered from, and then
 * the shape guard runs — as it always did (r4 U2): the memory is read before anything else, per instance, not scoped to the
 * connection token, so a re-login or a transient refusal that moved the list reads to the other lane does not move the id. For an id
 * nothing remembers, the id's form picks the API (design Q22 (a), r3): a UUID is an official id and a 24-hex ObjectId or a MAC a
 * legacy one, and the form's lane takes the call whenever its gate passes — the legacy login succeeded, or the official surface
 * exists — and the probe did not certainly close it, whatever the other lane's verdict says (the official API's state is irrelevant
 * to a legacy-form id, and the other way round). Only these three forms are read (r4 L3): any other id follows `laneOf`, as on dev2
 * (Q22's "anything else to the controller API" is carried to 7c). When the form's lane is closed — the login refused, the surface
 * absent, or the probe certainly closed it — the call is refused at once (r4 M1): the memory and `laneOf` are not consulted, and a
 * call with an id never switches API. The memory's lane and `laneOf`'s then go through the shape guard: a UUID is never sent to a
 * legacy id route, and a 24-hex ObjectId or a MAC never to an official one (a `ValidationError` with code `VALIDATION_ID_LANE`,
 * nothing sent).
 *
 * Returns null when no lane names itself for the id, and the caller refuses without a request. A remembered lane that is no longer
 * usable (the probe now says the collection is not served there) is not replaced by the other lane: the walk finds no usable row and
 * the call fails closed, until the next list call records the lane the ids come from now.
 * @param {string} listOp the list operation the id came from, e.g. "networks.list"
 * @param {string} probed the report's verdict for the collection
 * @param {string} id
 * @param {{ legacySession?: boolean, legacyLogin?: boolean, officialSession?: boolean }} [options]
 * @returns {Promise<"official"|"legacy"|null>}
 * @throws {ValidationError} VALIDATION_ID_LANE when the id's format does not fit the lane, or the id's own lane is closed
 */
export async function laneForId(listOp, probed, id, options = {}) {
	const text = String(id).trim();
	// A remembered id keeps its remembered lane, and the shape guard runs on it (r4 U2) — the form rule decides only for an id
	// nothing remembers.
	const remembered = idLanes.get(composedSettings().site, collectionOf(listOp), text);
	if (remembered) return guardedLane(remembered, text);
	// The form's two legacy shapes are the controller's own ids: the 24-hex `_id`, and the MAC the legacy detail reads are
	// addressed by (normalizeMac is the readers' own MAC test). Only these three forms are read (r4 L3); anything else follows
	// `laneOf`, as on dev2.
	const formLane = OFFICIAL_ID.test(text) ? "official" : CONTROLLER_ID.test(text) || normalizeMac(text) !== null ? "legacy" : null;
	if (formLane !== null) {
		// The id's own lane is closed: refuse at once (r4 M1) — the memory and `laneOf` are not consulted, and a call with an id
		// never switches API.
		if (!formLaneUsable(formLane, listOp, probed, options)) throw idLaneClosed(formLane);
		return formLane;
	}
	return guardedLane(await laneOf(listOp, probed, options), text);
}

/**
 * The shape guard over a lane the memory or `laneOf` chose: an id in the other lane's format is refused whichever way the lane was
 * chosen, and a MAC never rides an official id route (r4 M1 — its own lane was unusable, or it would not have got here).
 * @param {"official"|"legacy"} lane the lane the call is bound for
 * @param {string} text the trimmed id
 * @returns {"official"|"legacy"|null} the lane, when the id's format fits it
 * @throws {ValidationError} VALIDATION_ID_LANE
 */
function guardedLane(lane, text) {
	if (lane === "legacy" && OFFICIAL_ID.test(text)) throw idLaneError("official", "legacy");
	if (lane === "official" && (CONTROLLER_ID.test(text) || normalizeMac(text) !== null)) throw idLaneError("legacy", "official");
	return lane;
}

/**
 * The refusal when the id's own lane is closed (r4 M1): the form names the lane, and the lane cannot take the call — the login is
 * refused, the surface is absent, or the probe certainly closed it. Nothing is sent, and the memory and `laneOf` are not consulted.
 * @param {"official"|"legacy"} lane the lane the id's form names
 * @returns {ValidationError} VALIDATION_ID_LANE
 */
function idLaneClosed(lane) {
	return new ValidationError("VALIDATION_ID_LANE", `this id is in the ${lane} format and the ${lane} lane is closed to it`);
}

/**
 * The shape guard for an id bound for an official-only id route (no lane choice to make): an ObjectId-format id is refused with
 * `VALIDATION_ID_LANE` before any request.
 * @param {string} id
 * @throws {ValidationError} VALIDATION_ID_LANE
 */
export function officialIdGuard(id) {
	if (CONTROLLER_ID.test(String(id).trim())) throw idLaneError("legacy", "official");
}

/**
 * The refusal of an id that is in one lane's format when the call is bound for the other lane. It names the id's format and the route, not
 * the surface (the surface may be fine), and nothing is sent.
 * @param {"official"|"legacy"} format the lane whose format the id has
 * @param {"official"|"legacy"} route the lane the call is bound for
 * @returns {ValidationError}
 */
function idLaneError(format, route) {
	return new ValidationError("VALIDATION_ID_LANE", `this id is in the ${format} format and can't be sent to the ${route} route`);
}

/** The ids a list answer carries: each lane's own key only (the APIs' own id fields, from the per-API drivers). */
function idsOf(rows, lane) {
	const key = lane === "official" ? OFFICIAL_ID_KEY : CONTROLLER_ID_KEY;
	const ids = [];
	for (const item of Array.isArray(rows) ? rows : []) {
		if (typeof item?.[key] === "string" && item[key] !== "") ids.push(item[key]);
	}
	return ids;
}

/** The lists whose ids the id-bearing operations take back. */
const ID_LISTS = new Set(["networks.list", "clients.list", "devices.list"]);

/** The collection an operation belongs to, the name the leaves' refusals have always carried: "networks" for "networks.list". */
const collectionOf = (op) => op.split(".").slice(0, -1).join(".") || op;

/**
 * Maps a walk's `CAPABILITY_UNAVAILABLE` onto the leaf's identity. A walk that had no usable row at all (nothing was sent) becomes the leaf's
 * own refusal; an exhausted walk keeps its attempts but names the collection in `capability` (as the leaves always did) and the operation in
 * `operation`. Any other error passes through.
 */
function mapError(error, op, unavailable, report) {
	if (error?.code !== "CAPABILITY_UNAVAILABLE" || error?.name !== "CapabilityError") return error;
	const sent = Array.isArray(error.attempts) && error.attempts.length > 0;
	if (!sent && typeof unavailable === "function") {
		const mapped = unavailable(report);
		for (const key of ["attempts", "skipped", "writeState"]) {
			if (key in error) mapped[key] = error[key];
		}
		mapped.operation = op;
		return mapped;
	}
	error.capability = collectionOf(op);
	error.operation = op;
	return error;
}

/** Everything a walk needs that comes from the instance: the probed report, the lanes, the controller block, the site and the connection token. */
async function walkContext(op, { ignoreVerdict = false } = {}) {
	// The probed report itself: the walk needs the lanes and the controller block, not the `operations` block `capabilities()` adds (which
	// costs a dry walk of every operation, once per call, and a leaf like networks.list makes one walk per network).
	const report = await runProbe();
	// The probe's verdict for this operation's collection decides which lanes it may use at all (see lanes.mjs).
	// `ignoreVerdict`: the lanes are what the instance has (an official surface that answered, a legacy login), not what the collection's verdict names.
	const lanes = ignoreVerdict ? { official: report?.official === true, legacy: report?.legacyLogin === true } : lanesForOp(report, op);
	return {
		report,
		options: {
			controller: report.controller ?? null,
			lanes,
			// The official lane answered `/info`, so its rows cover whatever version was read: a list read stays official-first.
			officialUsable: lanes.official,
			siteKey: composedSettings().site,
			// Read at every compare and every cache write: the connection token changes only when the probe sees a different controller,
			// never for a 401 re-login.
			epoch: epochToken
		}
	};
}

/** The slots a row dispatch takes from the caller's vars. */
const slotsOf = (vars) => ({
	id: vars?.id,
	portIdx: vars?.portIdx,
	sourceFirewallZoneId: vars?.sourceFirewallZoneId,
	destinationFirewallZoneId: vars?.destinationFirewallZoneId
});

/**
 * Runs one read through the refusal walk: the rows of the operation in order, each sent through the instance's bound transport by row id,
 * a refusal moving on to the next row and a terminal error surfacing as it came (see `walk.mjs`).
 *
 * @param {string} op the route-table leaf name, e.g. "networks.list"
 * @param {object} [options]
 * @param {{ id?: string, portIdx?: string }} [options.vars] the route's id slots
 * @param {{ lane?: "official"|"legacy", family?: string }|null} [options.confine] stay in one lane (an id-bearing read, after the list it came from), and
 *   (`family`) keep the legacy rows to one family; the official rows are not affected by a family
 * @param {boolean} [options.paged] the official row is a paged collection (default: the operation name ends in `.list`)
 * @param {(item: any) => string|null} [options.idOf] the id the paged read's repeated-id check uses
 * @param {string|null} [options.pin] walk this row only (a plan-based apply pinned to the collection its plan was read from)
 * @param {(row: object, context: { siteKey: string }) => Promise<unknown>} [options.derive] computes a derived row (one that sends no request of
 *   its own, like `admins.get@legacy:from-list`); without it derived rows are skipped. An error it throws has no `route`, so the walk
 *   treats it as terminal: a "not found" it raises is the answer and does not move the walk on
 * @param {(report: object) => Error} [options.unavailable] the leaf's own refusal, used when no row could be tried at all
 * @param {boolean} [options.ignoreVerdict] open every lane the instance has, whatever the probe's verdict for the collection says. Only
 *   `topology.build` passes it: it picks its own lane and has always sent its reads, so a collection the probe saw refused (a 401 or 403 on
 *   it included) is still asked for, and the answer, a refusal as well, is the build's own. Every other caller keeps the verdict gate
 * @param {boolean} [options.raw] answer the rows as the controller sent them, skipping the row's `normalise` (a leaf that works on the raw
 *   `stat/sta` or `rest/user` fields, like the fixed-IP write's id resolution)
 * @param {boolean} [options.keepBody] also answer `body`, the parsed body as the transport returned it, before the legacy envelope is unwrapped
 *   (`envelopeData` turns a `null` body into `[]`, so a caller that must tell a real empty list from no list reads `body`). Only
 *   `devices.ip.apply` passes it; without it the answer has no `body` key
 * @returns {Promise<{ data: any, body?: any, lane: "official"|"legacy", row: { id: string, reason: string }, attempts: object[], skipped: object[], order: string[] }>}
 *   `data` is the answer after the row's handler (a legacy envelope unwrapped to its data array, official pages joined); a row with no
 *   handler, or a `raw` read, gives it as it came
 */
export async function walkRead(op, options = {}) {
	const {
		vars = {},
		confine = null,
		paged = op.endsWith(".list"),
		idOf,
		unavailable,
		pin = null,
		derive = null,
		raw = false,
		keepBody = false,
		ignoreVerdict = false
	} = options;
	const base = await walkContext(op, { ignoreVerdict });
	const slots = slotsOf(vars);
	const send = async (row) => {
		if (row.lane === "official") {
			if (paged) return await officialPages(op, { idOf, row: row.id });
			return await transports().call(op, { ...slots, row: row.id, table: "official" });
		}
		// A read that is a POST carries its command body from the row's handler (`admins.list@legacy:cmd-sitemgr`).
		const command = row.kind === "read-command" ? handlerFor(row.id)?.build?.({ vars, input: null }) : undefined;
		return await transports().call(op, {
			id: slots.id,
			siteKey: base.options.siteKey,
			row: row.id,
			table: "legacy",
			...(command !== undefined ? { data: command } : {})
		});
	};
	let result;
	try {
		result = await walk(op, { ...base.options, confine, pin, send, ...(derive ? { derive } : {}) });
	} catch (error) {
		throw mapError(error, op, unavailable, base.report);
	}
	const row = rowById.get(result.row.id);
	// A row that says where its list is (`listAt`) is unwrapped from there; the classifier has already checked it is an array.
	const unwrapped = row.lane === "legacy" ? (row.listAt ? listAtOf(result.data, row.listAt) : envelopeData(result.data)) : result.data;
	if (ID_LISTS.has(op)) {
		for (const id of idsOf(unwrapped, row.lane)) idLanes.set(base.options.siteKey, collectionOf(op), id, row.lane);
	}
	const normalise = raw ? null : handlerFor(row.id)?.normalise;
	return {
		data: normalise ? normalise(unwrapped) : unwrapped,
		...(keepBody ? { body: result.data } : {}),
		lane: row.lane,
		row: result.row,
		attempts: result.attempts,
		skipped: result.skipped,
		order: result.order
	};
}

/**
 * The legacy family these reads stay in. A device or client list that a write is planned from, or that the topology is built from, is read
 * from `stat/device` or `stat/sta`: the fallback rows (`v2-device`, `v2-clients-active`) are flattened and lack fields those readers work
 * from (`config_network` and `port_table` on a device, the `_id` on a client), so they are never read here, whatever the row cache holds.
 */
const STAT_FAMILY = Object.freeze(Object.assign(Object.create(null), { "devices.list": "devices:stat", "clients.list": "clients:stat" }));

/**
 * Reads a legacy collection's raw rows through the walk, confined to the legacy lane: the fixed-IP and device-IP leaves work on the
 * controller's own fields (`user_id`, `config_network`), so the row's normaliser is skipped. `devices.list` and `clients.list` are also
 * confined to their `stat` family (see `STAT_FAMILY`). With no legacy session, or a closed lane (a `"none"` clients verdict), it refuses with
 * the legacy-only error the leaves have always given for the collection.
 * @param {string} op the route-table leaf name, e.g. "clients.records"
 * @param {{ pin?: string|null, ignoreVerdict?: boolean }} [options] `pin` walks that row only; `ignoreVerdict` is `walkRead`'s (topology only)
 * @returns {Promise<Awaited<ReturnType<typeof walkRead>>>}
 */
export function walkLegacyRows(op, options = {}) {
	return walkRead(op, {
		confine: { lane: "legacy", ...(STAT_FAMILY[op] ? { family: STAT_FAMILY[op] } : {}) },
		paged: false,
		raw: true,
		pin: options.pin ?? null,
		keepBody: options.keepBody === true,
		ignoreVerdict: options.ignoreVerdict === true,
		unavailable: (report) => legacyUnavailable(collectionOf(op), report)
	});
}

/**
 * The client rows a write decides from (`stat/sta`, raw, kept to its own family). A write needs the full client list, so when the controller
 * refuses that read (a 400, a 404, a 405 or an error envelope that is not an auth or site code) the call fails with
 * `CAPABILITY_UNAVAILABLE`, saying so, and the refusal itself is the `cause`. Any other failure surfaces as it came.
 * @returns {Promise<Awaited<ReturnType<typeof walkRead>>>}
 */
export async function walkClientRowsForWrite() {
	try {
		return await walkLegacyRows("clients.list");
	} catch (error) {
		const refused = Array.isArray(error?.attempts) && error.attempts.length > 0 && error.attempts.every((a) => a.outcome === "refused");
		if (!refused || error?.code === "CAPABILITY_UNAVAILABLE") throw error;
		const unavailable = new CapabilityError(
			"CAPABILITY_UNAVAILABLE",
			"this write needs the full client list (stat/sta) to find the client, and the controller refused that read",
			{
				capability: "clients",
				hint: "if the controller changed since the probe ran, call capabilities({ refresh: true }) to probe again",
				cause: error
			}
		);
		unavailable.attempts = error.attempts;
		throw unavailable;
	}
}

/**
 * The refusal of a legacy read the walk found no lane for. With no legacy session it is `legacyOnly`; with a session (the login worked) it
 * names the probe's verdict instead of blaming the credentials.
 * @param {string} collection e.g. "clients"
 * @param {object} report the probed report
 * @returns {CapabilityError}
 */
function legacyUnavailable(collection, report) {
	if (report?.legacyLogin !== true) return legacyOnly(collection, report);
	return new CapabilityError(
		"CAPABILITY_UNAVAILABLE",
		`the probe found the ${collection} collection unusable on this controller, so it was not read`,
		{
			capability: collection,
			hint: "if the controller changed since the probe ran, call capabilities({ refresh: true }) to probe again"
		}
	);
}

/**
 * Runs one single-lane write through the refusal walk. The body is built per row by the row's handler (`build`), so a write whose body
 * differs by lane gets the right one for the row actually sent. A dry run sends nothing: it builds the first row's body, asks the
 * closure for that row's plan and adds `row` and `candidates` (the full walk order) to it.
 *
 * A batch (`options.batch`) is a write the first row answering may send as several requests: a row marked `batch` has a handler that builds
 * one body per request, the first request walks, and once one answers the row is pinned for the rest (a later failure is a `BatchError`).
 * Any other row's handler builds the one body of its one request. A batch row's answer carries `results` (one per request) when it sent
 * more than one request, else `response`; a batch's dry run answers `requests` (one per request) the same way.
 *
 * @param {string} op e.g. "networks.update"
 * @param {object} [options]
 * @param {{ id?: string, portIdx?: string }} [options.vars]
 * @param {object} [options.input] what the row's handler builds the body from
 * @param {{ lane?: "official"|"legacy" }|null} [options.confine] the lane the write stays in
 * @param {string|null} [options.pin] walk this row only (a plan-based apply pinned to the collection its plan was read from)
 * @param {{ size: number, summarize?: (body: unknown, index: number) => object }|null} [options.batch] the number of requests a batch row sends
 * @param {string[]|null} [options.forms] the payload forms the caller can build (see `formsOf` in `walk.mjs`); a row's handler builds the body for the
 *   form being sent, and the answer's `form` names the one that answered
 * @param {(event: object) => void} [options.observe] told the error of each failed request, as it came and as classified (see `walk.mjs`)
 * @param {(report: object) => Error} [options.unavailable] the leaf's own refusal, used when no row could be tried at all
 * @param {{ dryRun?: boolean }} [flags] `dryRun` is snapshotted once, so a getter that flips between reads cannot answer dry to the gate
 *   and real to the send
 * @returns {Promise<object>} `{ ok: true, capability, response, status, row, attempts }` (`results: [{ index, response, status }]` for a
 *   batch of several requests; `status` is the status the console answered with, per request), or the dry-run plan
 */
export async function walkWrite(op, options = {}, flags = {}) {
	const { vars = {}, input = {}, confine = null, pin = null, batch = null, forms = null, observe, unavailable } = options;
	const dryRun = flags?.dryRun === true;
	const base = await walkContext(op);
	const slots = slotsOf(vars);
	const payloads = new Map();
	/** The row's body for one payload form, built once (the official update reads the stored network first). A batch row's is the list of its bodies. */
	const payloadOf = async (row, form) => {
		const key = `${row.id}|${form ?? ""}`;
		if (!payloads.has(key)) {
			const build = handlerFor(row.id)?.build;
			const read = (readOp, readVars) => walkRead(readOp, { vars: readVars, confine: { lane: row.lane }, unavailable }).then((r) => r.data);
			payloads.set(key, build ? await build({ vars, input, read, form }) : (input ?? null));
		}
		return payloads.get(key);
	};
	/** Whether a row sends its payload as a list of requests. */
	const batched = (row) => row.batch === true && batch !== null;
	/** The closure args that carry a row's payload on its lane (`index` picks the request of a batch row). */
	const argsFor = async (row, extra, index = 0, form = null) => {
		const payload = await payloadOf(row, form);
		const body = batched(row) ? payload[index] : payload;
		return row.lane === "official"
			? { ...slots, body, row: row.id, table: "official", ...extra }
			: { id: slots.id, data: body, siteKey: base.options.siteKey, row: row.id, table: "legacy", ...extra };
	};
	const walkOptions = {
		...base.options,
		confine,
		pin,
		...(batch ? { batch } : {}),
		...(forms ? { forms } : {}),
		...(observe ? { observe } : {})
	};

	if (dryRun) {
		let first;
		try {
			first = await walk(op, { ...walkOptions, dryRun: true });
		} catch (error) {
			throw mapError(error, op, unavailable, base.report);
		}
		const row = rowById.get(first.row.id);
		if (batched(row)) {
			const plans = [];
			for (let index = 0; index < batch.size; index += 1)
				plans.push(await transports().call(op, await argsFor(row, { dryRun: true }, index)));
			if (plans.length > 1) {
				return {
					dryRun: true,
					capability: plans[0].capability,
					requests: plans.map((plan) => plan.request),
					row: first.row,
					candidates: first.order
				};
			}
			return { ...plans[0], row: first.row, candidates: first.order };
		}
		const plan = await transports().call(op, await argsFor(row, { dryRun: true }, 0, formsOf(row, forms)[0] ?? null));
		return { ...plan, row: first.row, candidates: first.order };
	}

	// The walk hands each request a status box (see answer-status.mjs); the args carry it under the symbol key, and the transport writes
	// the response's real status onto it — a 201, a 204 — where the classifier's own 200 would otherwise be all the walk sees.
	const send = async (row, { index = 0, form = null, statusBox = null } = {}) => {
		const args = await argsFor(row, {}, index, form);
		if (statusBox) args[ANSWER_STATUS_BOX] = statusBox;
		return transports().call(op, args);
	};
	let result;
	try {
		result = await walk(op, { ...walkOptions, send });
	} catch (error) {
		throw mapError(error, op, unavailable, base.report);
	}
	const row = rowById.get(result.row.id);
	const answer = {
		ok: true,
		capability: row.lane,
		row: result.row,
		attempts: result.attempts,
		// The status the console answered the request with (per request for a batch, on the batch's own branches): what `sync.apply`
		// reports as the entry's `answer.status`, never assumed.
		...(result.status !== undefined ? { status: result.status } : {}),
		...(result.form ? { form: result.form } : {})
	};
	if (!batched(row)) return { ...answer, response: result.data };
	return result.data.length > 1
		? { ...answer, results: result.data.map((response, index) => ({ index, response, status: result.statuses[index] })) }
		: { ...answer, response: result.data[0], status: result.statuses[0] };
}
