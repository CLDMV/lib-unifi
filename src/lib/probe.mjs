/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/probe.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T10:59:55-08:00 (1796929195)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { ipCapabilities } from "./ip-lane.mjs";
import { adoptController, getProbeCache, setProbeCache } from "./session.mjs";
import { buildController, versionReadings } from "./controller.mjs";
import { OFFICIAL_BASE_PATH } from "./config.mjs";
import { transports } from "./crud.mjs";
import { officialInfo, resolveOfficialSiteId } from "./transport/official.mjs";
import { findTlsPinError } from "./errors.mjs";
import { ROWS } from "./rows/table.mjs";
import { orderRows } from "./select.mjs";
import { classify, envelopeError } from "./classify.mjs";

/**
 * @fileoverview The capability probe — the port of unifi-cli's endpoint-type
 * detection (`lib/api/util/controller.mjs`) reshaped into the
 * `dns.forward: official | legacy | none` surface the plan's §4.2 consumes.
 *
 * Probing rules, in order of preference:
 *
 * 1. **Official Integration API** (needs `credentials.apiKey`): `GET /info`
 *    proves the surface; the site-scoped reads prove each capability
 *    (`/networks`, `/clients`, `/dns/policies`). Forward-domain forwarding is
 *    a `FORWARD_DOMAIN` type on the official `/dns/policies` collection, so a
 *    reachable policies endpoint classifies `dns.forward: "official"`.
 * 2. **Legacy controller API** (needs legacy credentials): login, then the
 *    endpoint-type detection from unifi-cli (`stat/sysinfo` version >= 7.4 ->
 *    `unifi_os_v2`, else `unifi_os_v1`; `stat/sites`; the Protect bootstrap;
 *    final fallback `legacy`), and the UDM/NVR probes on `/proxy/network/api`
 *    and `/proxy/protect/api`. `rest/networkconf` and `stat/sta` prove the
 *    networks/clients reads, `rest/user/{id}` the fixed-IP write. Static DNS
 *    records live on `v2/api/site/{site}/static-dns` (UniFi OS) or
 *    `api/s/{site}/rest/static-dns` (older). Each ready family is tried in the walk's order and the first to answer is named in
 *    `dns.family`; a reachable static-dns collection classifies `dns.records: "legacy"`, and classifies `dns.forward: "legacy"` only
 *    when the Network application version is known to carry Forward Domain (>= 9), else `"none"`.
 *    The Network version the `controller` block reports is read from the first source that has one: the official `/info`, sysinfo,
 *    the `stat/sites` row (read only when sysinfo had none) and, last, the `/status` document's `meta.server_version` (one GET, sent
 *    only when no source before it gave a version). The Protect bootstrap never feeds it.
 * 3. **None**: neither surface answered, or no credentials were given.
 */

/**
 * Parses a controller version into a comparable number the way unifi-cli does
 * (`parseFloat(version)`): "7.4.187" -> 7.4, "9.0.180" -> 9, null -> NaN. The
 * major-only parse was a regression — 7.4-7.x are UniFi OS builds and must
 * classify `unifi_os_v2`.
 * @param {string|null} version
 * @returns {number} NaN when the version is unreadable
 */
function versionNumber(version) {
	return Number.parseFloat(String(version ?? ""));
}

/**
 * unifi-cli's endpoint-version rule: Network 7.4 and later run UniFi OS.
 * @param {string|null} version
 * @returns {"unifi_os_v2"|"unifi_os_v1"}
 */
export function classifyEndpointVersion(version) {
	return versionNumber(version) >= 7.4 ? "unifi_os_v2" : "unifi_os_v1";
}

/**
 * True when a legacy GET answered 2xx with a body. A dedicated helper so each
 * capability read reads as one line. The route-table leaf name decides the
 * endpoint; the closure sends it (relogin off — the probe already logged in).
 */
async function legacyProbe(leafName, siteKey) {
	try {
		const body = await transports().call(leafName, { table: "legacy", siteKey, relogin: false });
		return body !== null && body !== undefined;
	} catch (err) {
		// A pin mismatch fails the probe: it is not "this capability is absent".
		const pinFailure = findTlsPinError(err);
		if (pinFailure) throw pinFailure;
		// An over-limit body means the route answered: the capability exists and the leaf reports the real error.
		return err?.code === "TRANSPORT_BODY_TOO_LARGE";
	}
}

/**
 * The legacy static-DNS check: tries each ready legacy `dns.records.list` row in the order the walk would (`select.mjs`, for the
 * controller block built so far), sends it by row id, and stops at the first row that answers. A refusal (the classifier's word, the one
 * the walk uses) moves to the next row; a terminal error (401, 403, 5xx, a network or TLS failure) stops the check with no family, as a
 * lone row's failure always did. An over-limit body means the route answered. This reads outside the walk (no cache, no walk log, no
 * report entry), so the probe stays off it (#29 Q4); it sends at most one extra GET per refused row, at probe time only.
 * @param {string} siteKey
 * @param {import("./select.mjs").Controller} controller the `controller` block from what the probe has read so far
 * @returns {Promise<string|null>} the family of the row that answered (`static-dns:v2`, `static-dns:rest`), or null when none did
 */
async function legacyStaticDns(siteKey, controller) {
	const rows = ROWS.filter((row) => row.op === "dns.records.list");
	const { walk } = orderRows(rows, controller, { lanes: { official: false, legacy: true }, confine: { lane: "legacy" } });
	for (const row of walk) {
		let body;
		let error = null;
		try {
			body = await transports().call("dns.records.list", { table: "legacy", siteKey, relogin: false, row: row.id });
		} catch (err) {
			// A pin mismatch fails the probe: it is not "this capability is absent".
			const pinFailure = findTlsPinError(err);
			if (pinFailure) throw pinFailure;
			// An over-limit body means the route answered: the capability exists and the leaf reports the real error.
			if (err?.code === "TRANSPORT_BODY_TOO_LARGE") return row.family;
			error = err;
		}
		if (error === null) error = envelopeError(body, row);
		const outcome = (error === null ? classify({ body }, { row }) : classify({ error }, { row })).outcome;
		if (outcome === "terminal") return null;
		// A 2xx with no body stops the check at none, as a lone row always did: the walk would take that answer from this row (and cache it),
		// so naming another family here would send the leaves to a collection the report doesn't name.
		if (outcome === "answered") return body == null ? null : row.family;
	}
	return null;
}

/**
 * True when an official list route answered 2xx (one row page, through the
 * closure — the site id is the closure's own resolved one).
 */
async function officialProbe(leafName) {
	try {
		await transports().page(leafName, { offset: 0, limit: 1 });
		return true;
	} catch (err) {
		const pinFailure = findTlsPinError(err);
		if (pinFailure) throw pinFailure;
		// An over-limit body means the route answered: the capability exists and the leaf reports the real error.
		return err?.code === "TRANSPORT_BODY_TOO_LARGE";
	}
}

/**
 * One legacy detection check (unifi-cli's `tryCheck` shape): a FIXED detection
 * route on the session origin with the session's headers, pick a data object,
 * resolve the endpoint version. The paths are the closure's own — `check`
 * takes no caller path (review M-1). Returns { data } on success, null on
 * failure.
 */
async function legacyCheck(route, siteKey) {
	return transports().call(route, { table: "legacy", siteKey });
}

/**
 * The legacy half of the probe: login, detect the endpoint type (unifi-cli's
 * detection chain: sysinfo -> sites -> protect bootstrap -> legacy fallback),
 * and classify the legacy capabilities.
 * @param {string} siteKey
 * @param {object|null} official what the official half read for the `controller` block (its `info`), when it ran
 * @returns {Promise<{ legacy: object, version: string|null, updateAvailable: boolean|null, endpointVersion: string }|null>}
 *   null when the login fails.
 */
async function probeLegacy(siteKey, official = null) {
	const entry = transports();
	let loginType;
	try {
		const login = await entry.call("session.login", { table: "legacy", siteKey });
		// The login summary's type decides the surface: a UniFi OS login only works on UniFi OS.
		loginType = login?.loginType === "unifi_os" ? "unifi-os" : login?.loginType === "legacy" ? "standalone" : null;
	} catch (err) {
		// A pin mismatch is not a login failure and is not classified: the probe rejects with it.
		const pinFailure = findTlsPinError(err);
		if (pinFailure) throw pinFailure;
		// The probe classifies; it does not raise. The failure reason rides the
		// report so callers can tell a refused login from an unreachable one.
		return { authError: { code: err?.code ?? "AUTH_LOGIN_FAILED", message: err?.message ?? String(err), attempts: err?.attempts ?? null } };
	}

	let version = null;
	// True when `version` came from the Protect bootstrap: a Protect NVR version is not a Network version and never counts for Forward Domain.
	let versionIsProtect = false;
	let updateAvailable = null;
	let hostname = null;
	let name = null;
	let deviceType = null;
	let endpointVersion = "legacy";

	// 1. stat/sysinfo: version >= 7.4 -> unifi_os_v2, else unifi_os_v1.
	const sysinfo = await legacyCheck("detect.sysinfo", siteKey);
	if (sysinfo?.data) {
		version = sysinfo.data.version ?? sysinfo.data.server_version ?? null;
		updateAvailable = typeof sysinfo.data.update_available === "boolean" ? sysinfo.data.update_available : null;
		hostname = sysinfo.data.hostname ?? null;
		name = sysinfo.data.name ?? null;
		deviceType = sysinfo.data.ubnt_device_type ?? sysinfo.data.device_type ?? null;
		endpointVersion = classifyEndpointVersion(version);
	}

	// 2. stat/sites (keeps unifi-cli's original assumption: unifi_os_v2). The row it answers is also a Network version source for the
	// `controller` block (#54), so what this read already returned is kept; nothing is requested for that.
	let sitesRow = null;
	if (version === null) {
		const sites = await legacyCheck("detect.sites", siteKey);
		if (sites?.data) {
			sitesRow = sites.data;
			version = sites.data.version ?? sites.data.server_version ?? null;
			endpointVersion = "unifi_os_v2";
		}
	}

	// 3. The Protect bootstrap -> a Protect NVR, not a Network controller. The
	// NVR object lives under .nvr (not under data[0]), per unifi-cli's
	// tryProtectBootstrap pick.
	if (version === null) {
		const bootstrap = await legacyCheck("detect.bootstrap", siteKey);
		if (bootstrap?.body?.nvr) {
			version = bootstrap.body.nvr.version ?? null;
			versionIsProtect = version !== null;
			deviceType = "nvr";
			endpointVersion = "unifi_os_v2";
		}
	}
	// 4. Nothing answered: unifi-cli's final fallback — legacy endpoints, no version.

	// The Network version the `controller` block reads from what is known so far (the official `/info`, sysinfo, the sites row). The
	// Protect bootstrap above is not a Network version and never feeds it.
	const known = { loginType, sysinfo: sysinfo?.data ?? null, sites: sitesRow, official };
	// 5. The status document, the last Network version source: sent once, only when nothing before it gave a Network version. A refusal or
	// a body without a readable `meta.server_version` leaves the version unknown and never fails the probe; a pin mismatch still rejects.
	let statusMeta = null;
	if (buildController(known).network.version === null) {
		const status = await legacyCheck("detect.status", siteKey);
		const meta = status?.body?.meta;
		if (meta !== null && typeof meta === "object" && !Array.isArray(meta)) statusMeta = meta;
	}

	await entry.call("session.setMeta", {
		table: "legacy",
		siteKey,
		patch: { endpointType: "network", endpointVersion, version, hostname, name, deviceType }
	});

	// --- UDM/NVR probes (unifi-cli's util.controller.detectDeviceType) ---
	// Sent by the legacy closure: its fetch and timeout are the settings
	// captured at compose time, not whatever the call context carries.
	const detectedType = await entry.call("detect.host", { table: "legacy", siteKey });
	if (detectedType !== "unknown") await entry.call("session.setMeta", { table: "legacy", siteKey, patch: { deviceType: detectedType } });

	// --- legacy capability reads ---
	// The controller block, built once from everything the probe read: the static-DNS check and the Forward Domain check read this one
	// block. The report's `version` is its own field and can differ from it: it keeps what sysinfo, sites or the Protect bootstrap gave
	// (a bootstrap 5.1.2 beside a `/status` 10.3.1 reports `version: "5.1.2"` while the block says 10.3.1).
	const controller = buildController({ ...known, status: statusMeta, hostKind: detectedType });
	// The report's `version` takes a `/status` value only when the block could read it (an unreadable one stays unknown, as on dev).
	if (version === null && controller.network.from === "status.server_version") version = controller.network.raw;
	// The Network version the Forward Domain check reads: the block's, else the sysinfo/sites `version` as before. A Protect version never counts.
	const networkVersion = controller.network.version ?? (versionIsProtect ? null : version);
	// The static-DNS collection is tried family by family in the walk's order for the controller read so far.
	const staticDnsFamily = await legacyStaticDns(siteKey, controller);
	const staticDnsReachable = staticDnsFamily !== null;
	return {
		endpointVersion,
		version,
		updateAvailable,
		// What the report's `controller` block is built from. The sysinfo row is the same one the version came from.
		controllerInputs: { loginType, sysinfo: sysinfo?.data ?? null, sites: sitesRow, status: statusMeta, hostKind: detectedType },
		legacy: {
			networks: await legacyProbe("networks.list", siteKey),
			clients: await legacyProbe("clients.list", siteKey),
			// The fixed-IP write (PUT rest/user/{id}) exists whenever the legacy
			// session works; it cannot be probed read-only.
			fixedIp: true,
			dns: {
				// The family that answered (`static-dns:v2` or `static-dns:rest`), or null.
				family: staticDnsFamily,
				records: staticDnsReachable,
				// Forward Domain needs a 9.x Network application (plan §1); when the
				// version is unreadable the probe refuses to claim it.
				forward: staticDnsReachable && versionNumber(networkVersion) >= 9
			}
		}
	};
}

/**
 * Runs the full capability probe. Cached per instance;
 * `api.capabilities({ refresh: true })` re-runs it.
 *
 * Every request the probe sends goes through the per-instance closures, so the
 * `fetch` and `timeoutMs` it uses are the settings `createUnifi` validated at
 * compose time; a `context.run({ unifi: { ... } })` override of either has no
 * effect on it. The non-secret availability flags and labels (`site`, `hasApiKey`,
 * `hasLegacy`, `officialBase`, `tls`) come from the same compose-time snapshot (the `probe.inputs` entry read), so an override of
 * those does not change the cached report either. A pin mismatch rejects the probe
 * with the `TlsPinError` and nothing is cached.
 * @param {{ refresh?: boolean }} [options]
 * @returns {Promise<object>} the capability report
 */
export async function runProbe(options = {}) {
	if (!options.refresh) {
		const cached = getProbeCache();
		if (cached) return cached;
	}
	// The compose-time snapshot, never the call context: a context override changes neither the report nor the site probed.
	const config = await transports().call("probe.inputs");
	const siteKey = config.site;
	const result = {
		networks: "none",
		clients: "none",
		devices: "none",
		fixedIp: "none",
		// `family` names the legacy static-DNS collection that answered (`static-dns:v2`, `static-dns:rest`); null when the verdict is not legacy.
		dns: { records: "none", forward: "none", family: null },
		version: null,
		applicationVersion: null,
		updateAvailable: null,
		site: null,
		// Whether the official Integration API surface is usable at all (the
		// application info and the site list answered with the given API key).
		official: false,
		// DEPRECATED: kept for callers that read it, computed exactly as before. Nothing selects a route from it; read `controller`.
		// Removed in the next major.
		endpointVersion: null,
		// Whether the legacy login worked (the probe's legacy half ran and was not refused). Additive: the lane `topology.build` picks by
		// default when it is not given one. True exactly when `endpointVersion` is set, but it is its own field so nothing reads the deprecated one.
		legacyLogin: false,
		// What the controller is: surface, Network and OS version, model, each with its source. Selection reads this, never
		// `endpointVersion`.
		controller: null,
		// Legacy auth failure (both login attempts refused).
		authError: null,
		// Official surface failure (the API key refused, or the info/site list
		// unreachable) — so a silently-degraded all-legacy instance is visible.
		officialError: null,
		// How many pins were configured and whether the library enforces them (it
		// built the pinned fetch itself). The values are never stored or reported.
		tls: { spkiPins: config.tls.spkiPins, pinned: config.tls.pinned }
	};

	// What the `controller` block is built from; each probe half fills in its part.
	const controllerInputs = { loginType: null, sysinfo: null, sites: null, status: null, hostKind: null, official: null };

	if (config.hasApiKey) {
		try {
			const info = await officialInfo();
			result.applicationVersion = info.applicationVersion;
			controllerInputs.official = { applicationVersion: info.applicationVersion, defaultBase: config.officialBase === OFFICIAL_BASE_PATH };
			const siteId = await resolveOfficialSiteId(siteKey);
			result.site = siteId;
			result.official = true;
			const [networksOk, clientsOk, policiesOk, devicesOk] = await Promise.all([
				officialProbe("networks.list"),
				officialProbe("clients.list"),
				officialProbe("dns.records.list"),
				officialProbe("devices.list")
			]);
			result.networks = networksOk ? "official" : "none";
			result.clients = clientsOk ? "official" : "none";
			result.devices = devicesOk ? "official" : "none";
			result.dns.records = policiesOk ? "official" : "none";
			result.dns.forward = policiesOk ? "official" : "none";
			if (info.applicationVersion) result.version = info.applicationVersion;
		} catch (err) {
			// A pin mismatch is not an unusable surface: the probe rejects with it and caches nothing.
			const pinFailure = findTlsPinError(err);
			if (pinFailure) throw pinFailure;
			// The official surface answered nothing usable — fall through to
			// legacy, but say why: a refused key with working legacy credentials
			// degrades silently otherwise.
			result.officialError = {
				code: err?.status === 401 ? "OFFICIAL_UNAUTHORIZED" : err?.code === "OFFICIAL_NO_API_KEY" ? err.code : "OFFICIAL_UNREACHABLE",
				message: err?.message ?? String(err)
			};
		}
	}

	if (config.hasLegacy) {
		// The legacy probe logs in; clear any half-written session state first so
		// the login result is the only thing in the session.
		await transports().call("session.clearAll", { table: "legacy" });
		const probed = await probeLegacy(siteKey, controllerInputs.official);
		if (probed?.authError) {
			result.authError = probed.authError;
		}
		if (probed && !probed.authError) {
			Object.assign(controllerInputs, probed.controllerInputs);
			result.endpointVersion = probed.endpointVersion;
			result.legacyLogin = true;
			if (result.networks === "none" && probed.legacy.networks) result.networks = "legacy";
			if (result.clients === "none" && probed.legacy.clients) result.clients = "legacy";
			if (result.fixedIp === "none" && probed.legacy.fixedIp) result.fixedIp = "legacy";
			if (result.dns.records === "none" && probed.legacy.dns.records) {
				result.dns.records = "legacy";
				result.dns.family = probed.legacy.dns.family;
			}
			if (result.dns.forward === "none" && probed.legacy.dns.forward) result.dns.forward = "legacy";
			if (result.version === null && probed.version) result.version = probed.version;
			if (result.updateAvailable === null && probed.updateAvailable !== null) result.updateAvailable = probed.updateAvailable;
		}
	}

	result.controller = buildController(controllerInputs);

	// Which API carries each address write (a table decision, see ip-lane.mjs).
	result.ip = ipCapabilities(result);
	// A refresh keeps the row cache when the controller is the same one; a different controller drops it (the epoch bumps).
	adoptController(result, versionReadings(controllerInputs));
	setProbeCache(result);
	return result;
}
