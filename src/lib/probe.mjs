/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/probe.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T20:45:35-08:00 (1797137135)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { ipCapabilities } from "./ip-lane.mjs";
import { adoptController, getProbeCache, previousVersions, setProbeCache } from "./session.mjs";
import { buildController, versionReadings } from "./controller.mjs";
import { OFFICIAL_BASE_PATH } from "./config.mjs";
import { transports } from "./crud.mjs";
import { officialInfo, resolveOfficialSiteId } from "./transport/official.mjs";
import { findTlsPinError } from "./errors.mjs";
import { ROWS } from "./rows/table.mjs";
import { orderRows } from "./select.mjs";
import { classify, envelopeError, isSessionOrPermission } from "./classify.mjs";
import { classifyEndpointVersion, FORWARD_DOMAIN_SINCE, hasForwardDomain, versionNumber } from "./drivers/network/facts.mjs";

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
 *    final fallback `legacy`), and the UDM/NVR detection on `/proxy/network/api`, the control
 *    `/proxy/no-such-app/api` and `/proxy/protect/api` (#62). `rest/networkconf` and `stat/sta` prove the
 *    networks/clients reads, `rest/user/{id}` the fixed-IP write. Static DNS
 *    records live on `v2/api/site/{site}/static-dns` (UniFi OS) or
 *    `api/s/{site}/rest/static-dns` (older). Each ready family is tried in the walk's order and the first to answer with right data is
 *    named in `dns.family`; a static-dns collection that is there at all — wrong data included (lib-unifi#63 step 7a) — classifies
 *    `dns.records: "legacy"`, and classifies `dns.forward: "legacy"` only
 *    when the Network application version carries Forward Domain (the drivers' fact), else `"none"`.
 *    The Network version the `controller` block reports is read from the first source that has one: the official `/info`, sysinfo,
 *    the `stat/sites` row (read only when sysinfo had none) and, last, the `/status` document's `meta.server_version` (one GET, sent
 *    only when no source before it gave a version). The Protect bootstrap never feeds it.
 * 3. **None**: neither surface answered, or no credentials were given.
 *
 * The version bounds the probe decides from — the 7.4 UniFi OS split and Forward Domain from 9.0 — are facts of the Network drivers
 * (`drivers/network/facts.mjs`, lib-unifi#63 step 4), read with unifi-cli's parseFloat; the probe asks for them and adds nothing.
 */

/**
 * Whether a failed request still leaves the API open for the probe's verdict (lib-unifi#63 step 7a S7-3): the design closes a verdict
 * only when that is certain — no credentials, refused with 401 or 403, or every route answered 404 or 405. A 5xx, a timeout or a lost
 * connection is none of those (the console may just be starting), and neither is a rate limit (429) or a redirect (a 3xx the gate
 * surfaced instead of following) (r2 L2) — none says the API is absent, so each leaves the API open and the call can still find its
 * way. The over-limit and not-JSON answers are here too: the route answered, which is the same "there and spoke" case.
 * @param {unknown} err the error the read threw
 * @returns {boolean}
 */
function leavesOpen(err) {
	if (typeof err?.status === "number") {
		if (err.status >= 500) return true;
		if (err.status === 429) return true;
		if (err.status >= 300 && err.status < 400) return true;
	}
	return err?.code === "TRANSPORT_REQUEST_FAILED" || err?.code === "TRANSPORT_BODY_TOO_LARGE" || err?.code === "TRANSPORT_BODY_NOT_JSON";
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
		// The route answered (an over-limit or not-JSON body), or the failure is not a certain absence (a 5xx, a timeout, a lost
		// connection): the API stays open (lib-unifi#63 step 7a) and the leaf reports the real error.
		return leavesOpen(err);
	}
}

/**
 * A legacy family check: tries each ready legacy row of an operation in the order the walk would (`select.mjs`, for the controller block built
 * so far), sends it by row id, and stops at the first row that answers. A refusal (the classifier's word, the one the walk uses) moves to the
 * next row; a terminal error (401, 403, 5xx, a network or TLS failure) stops the check with no family, as a lone row's failure always did. An
 * over-limit body means the route answered. This reads outside the walk (no cache, no walk log, no report entry), so the probe stays off it
 * (#29 Q4); it sends at most one extra GET per refused row, at probe time only. Used for the static-DNS collection and the connected clients.
 * @param {string} op the route-table leaf name, e.g. "dns.records.list"
 * @param {string} siteKey
 * @param {import("./select.mjs").Controller} controller the `controller` block from what the probe has read so far
 * @returns {Promise<{ family: string|null, open: boolean }>} `family` is the family of the row that answered with right data
 *   (`static-dns:v2`, `clients:stat`), null when none did; `open` is true when the API is there for the operation at all —
 *   wrong data leaves it open (lib-unifi#63 step 7a) even when no family was proven, so the call can still find its way.
 */
async function legacyFamily(op, siteKey, controller) {
	const rows = ROWS.filter((row) => row.op === op);
	const { walk } = orderRows(rows, controller, { lanes: { official: false, legacy: true }, confine: { lane: "legacy" } });
	let open = false;
	for (const row of walk) {
		let body;
		let error = null;
		try {
			body = await transports().call(op, { table: "legacy", siteKey, relogin: false, row: row.id });
		} catch (err) {
			// A pin mismatch fails the probe: it is not "this capability is absent".
			const pinFailure = findTlsPinError(err);
			if (pinFailure) throw pinFailure;
			// An over-limit body means the route answered: the capability exists and the leaf reports the real error.
			if (err?.code === "TRANSPORT_BODY_TOO_LARGE") return { family: row.family, open: true };
			error = err;
		}
		if (error === null) error = envelopeError(body, row);
		const outcome = (error === null ? classify({ body }, { row }) : classify({ error }, { row })).outcome;
		if (outcome === "terminal") {
			// A 401 or 403 is a certain close, with no exception (lib-unifi#63 step 7a, the parked question settled r2 M7): the design
			// lists a refusal with 401 or 403 among the certain closes and nothing in the rule lets an uncertain signal — wrong data on
			// an earlier row — override a certain one. The call-time rule agrees: with the verdict open the next call walks the
			// wrong-data row into the same refusal and stops there, so leaving it open buys nothing while the report claims a store the
			// console refused us. The refusal is read the way classifyStatus reads it (r2 review): the HTTP status, a v2 body's numeric
			// permission errorCode — the v2 rows answer 200 with the code in the body — or a session code, on any status. A 5xx, a
			// timeout or a lost connection is not certain, and wrong data on an earlier row is not certain either — both leave the API
			// open (lib-unifi#63 step 7a S7-3).
			if (isSessionOrPermission(error)) return { family: null, open: false };
			return { family: null, open: leavesOpen(error) || open };
		}
		// Wrong data says the route is there and spoke: the API stays open, and the check asks the next row, as the walk would.
		if (outcome === "wrong-data") open = true;
		// A 2xx with no body stops the check at no family, as a lone row always did: the walk would take that answer from this row (and
		// cache it), so naming another family here would send the leaves to a collection the report doesn't name.
		if (outcome === "answered") return { family: body == null ? null : row.family, open: true };
	}
	return { family: null, open };
}

/**
 * True when an official list route answered 2xx (one row page, through the
 * closure — the site id is the closure's own resolved one).
 */
/**
 * One official capability read, for the probe's availability flags: whether the route answered, and the status it refused with (the
 * Forward Domain reason needs to tell a 404/405 — the route is not there — from any other refusal, lib-unifi#66).
 * @param {string} leafName
 * @returns {Promise<{ ok: boolean, status: number|null }>}
 */
async function officialProbe(leafName) {
	try {
		await transports().page(leafName, { offset: 0, limit: 1 });
		return { ok: true, status: 200 };
	} catch (err) {
		const pinFailure = findTlsPinError(err);
		if (pinFailure) throw pinFailure;
		// A page the walker refused — a shape refusal, a gap, a drift, a repeat — is the route's own answer too: the route is there and
		// spoke (lib-unifi#63 step 7a, r2 M1), the capability stays open, and the leaf reports the real error at call time.
		if (err?.code === "TRANSPORT_PAGE_INCOMPLETE" || err?.code === "TRANSPORT_PAGE_DRIFT" || err?.code === "TRANSPORT_PAGE_REPEAT")
			return { ok: true, status: err.status ?? null };
		// The route answered (an over-limit or not-JSON body), or the failure is not a certain absence (a 5xx, a timeout, a lost
		// connection): the capability stays open and the leaf reports the real error (lib-unifi#63 step 7a). The status still rides along
		// for the Forward Domain reason (lib-unifi#66).
		if (leavesOpen(err)) return { ok: true, status: err.status ?? null };
		return { ok: false, status: err?.status ?? null };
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
	// block. The report's `version` is its own field and can differ from it: it keeps what sysinfo or sites gave, a `/status` value the block
	// could read, and the Protect bootstrap's only when no Network version was read at all (a bootstrap 5.1.2 beside a `/status` 10.3.1 reports
	// `version: "10.3.1"`; a bootstrap alone reports "5.1.2" and the block says null).
	const controller = buildController({ ...known, status: statusMeta, hostKind: detectedType });
	// The report's `version` takes a `/status` value only when the block could read it (an unreadable one stays unknown, as on dev).
	// A readable `/status` version also wins over a Protect bootstrap version: the report's `version` is the Network one whenever one was read.
	if ((version === null || versionIsProtect) && controller.network.from === "status.server_version") {
		version = controller.network.raw;
		versionIsProtect = false;
	}
	// The Network version the Forward Domain check reads: the block's, else the sysinfo/sites `version` as before. A Protect version never counts.
	const networkVersion = controller.network.version ?? (versionIsProtect ? null : version);
	// The static-DNS collection is tried family by family in the walk's order for the controller read so far. `open` is true when the
	// collection is there at all (wrong data included — lib-unifi#63 step 7a); `family` names the collection that answered with right data.
	const { family: staticDnsFamily, open: staticDnsReachable } = await legacyFamily("dns.records.list", siteKey, controller);
	return {
		endpointVersion,
		version,
		updateAvailable,
		// What the report's `controller` block is built from. The sysinfo row is the same one the version came from.
		controllerInputs: { loginType, sysinfo: sysinfo?.data ?? null, sites: sitesRow, status: statusMeta, hostKind: detectedType },
		legacy: {
			networks: await legacyProbe("networks.list", siteKey),
			// `stat/sta` first, the v2 active-clients row only after `stat/sta` was refused: a controller without `stat/sta` still has clients.
			// Wrong data on every row still leaves clients open — the call finds its way at walk time.
			clients: (await legacyFamily("clients.list", siteKey, controller)).open,
			// The fixed-IP write (PUT rest/user/{id}) exists whenever the legacy
			// session works; it cannot be probed read-only.
			fixedIp: true,
			dns: {
				// The family that answered with right data (`static-dns:v2` or `static-dns:rest`), or null when no collection did.
				family: staticDnsFamily,
				records: staticDnsReachable,
				// Forward Domain needs a Network application that carries it (the fact, plan §1); when the
				// version is unreadable the probe refuses to claim it. `forwardReason`
				// says why the verdict is not a store: the DNS store could not be read,
				// the Network version could not be read, or it is older than the fact's floor.
				forward: staticDnsReachable && hasForwardDomain(networkVersion),
				// The version is tested first (lib-unifi#66): a version that was read and is below 9 is `version-too-old` whatever the
				// store did — the update hint is the fix, not a refresh. Then the store: unread is `dns-unread`, a read store with an
				// unreadable version is `version-unread`, and a store found at 9 or later is no reason at all.
				forwardReason:
					!Number.isNaN(versionNumber(networkVersion)) && versionNumber(networkVersion) < versionNumber(FORWARD_DOMAIN_SINCE)
						? "version-too-old"
						: !staticDnsReachable
							? "dns-unread"
							: Number.isNaN(versionNumber(networkVersion))
								? "version-unread"
								: null
			}
		}
	};
}

/** @type {Promise<object>|null} the probe that is running */
let active = null;

/** @type {Promise<object>|null} the one refresh waiting for it */
let waiting = null;

/** Whether the last refresh read no Network version although one had been read before, and nothing has retried that yet. */
let retryDue = false;

/** @type {Promise<void>|null} the retry that is running */
let retrying = null;

/** Runs `run` as the active probe. */
function activate(run) {
	const mine = run().finally(() => {
		if (active === mine) active = null;
	});
	active = mine;
	return mine;
}

/** Starts the probe a caller asked for. One that loses a version read earlier on this connection is owed one retry. */
function startProbe() {
	waiting = null;
	return activate(async () => {
		const report = await probe();
		retryDue = report.controller.network.version === null && report.previousVersion.network !== null;
		return report;
	});
}

/**
 * The Forward Domain reason recomputed from a report's own dns verdicts and Network version (afterRetry's merged report): the refresh's
 * reason said why ITS verdict was "none", and the retry may have read the version the refresh could not — a kept verdict must not keep a
 * reason the version has retired (lib-unifi#66). A version that was read decides first: below 9 is `version-too-old`, 9 or later with a
 * store the report says was read is no reason at all, and anything else is `dns-unread` — the store is what could not be read now.
 * @param {object} dns the merged report's dns block
 * @param {string|null} version the merged report's Network version
 * @returns {string|null}
 */
function forwardReasonOf(dns, version) {
	if (dns.forward !== "none") return null;
	const num = versionNumber(version);
	if (!Number.isNaN(num) && num < versionNumber(FORWARD_DOMAIN_SINCE)) return "version-too-old";
	if (dns.records === "none") return "dns-unread";
	return Number.isNaN(num) ? "version-unread" : "dns-unread";
}

/**
 * The report after the retry. Nobody asked for the retry, so it may add to the report of the refresh and never takes anything away: a lane,
 * a capability or an OS version the refresh had and the retry could not read (one 503 is enough) stays, and so does the official lane for a
 * capability the retry only found on the legacy one. A retry that lost nothing is adopted whole. One that did gives only the versions it
 * read (nothing at all without a Network version), and the DNS verdicts that depend on them when both probes found the same lanes open: a
 * verdict must never name a lane the report says is closed. The lanes, their errors and `endpointVersion` stay the refresh's. Another
 * surface is another controller, so there the retry's own report stands.
 * @param {object} before the report of the refresh
 * @param {object} retry the report the retry built
 * @returns {object} `before` itself when the retry adds nothing
 */
function afterRetry(before, retry) {
	const { surface } = before.controller;
	if (surface !== null && retry.controller.surface !== null && retry.controller.surface !== surface) return retry;
	const worse = (was, is) => was !== is && (was === "official" || is === "none");
	const dnsLost = ["records", "forward"].some((key) => worse(before.dns[key], retry.dns[key]));
	const sameLanes = before.official === retry.official && before.legacyLogin === retry.legacyLogin;
	const lost =
		dnsLost ||
		["official", "legacyLogin"].some((lane) => before[lane] && !retry[lane]) ||
		["networks", "clients", "devices", "fixedIp"].some((key) => worse(before[key], retry[key])) ||
		(before.controller.os.version !== null && retry.controller.os.version === null);
	if (!lost) return retry;
	if (retry.controller.network.version === null) return before;
	const merged = {
		...before,
		version: retry.version,
		applicationVersion: retry.applicationVersion ?? before.applicationVersion,
		updateAvailable: retry.updateAvailable ?? before.updateAvailable,
		controller: {
			...before.controller,
			network: retry.controller.network,
			os: retry.controller.os.version === null ? before.controller.os : retry.controller.os,
			conflicts: [
				...before.controller.conflicts.filter(({ field }) => field !== "network.version"),
				...retry.controller.conflicts.filter(({ field }) => field === "network.version")
			]
		},
		dns: sameLanes && !dnsLost ? retry.dns : { ...before.dns, forwardReason: forwardReasonOf(before.dns, retry.controller.network.version) }
	};
	return { ...merged, ip: ipCapabilities(merged) };
}

/**
 * The one retry after a refresh that read no version: the next ordinary call runs it, and calls that arrive meanwhile wait for it too.
 * There is never a second one, whatever it answers, until a refresh loses the version again, so a controller that is down is not asked
 * over and over. Its failure, a pin mismatch included, is nobody's error: the report of the refresh stays, and the call goes on as it would
 * have without it (its own request then meets whatever is wrong).
 */
function startRetry(report) {
	retryDue = false;
	const mine = activate(() => probe(report))
		.then(
			() => {},
			() => {}
		)
		.finally(() => {
			if (retrying === mine) retrying = null;
		});
	retrying = mine;
	return mine;
}

/**
 * The capability probe, cached per instance; `api.capabilities({ refresh: true })` re-runs it. One probe runs at a time: a probe clears
 * the legacy sessions, so two at once would break each other's reads. A call with nothing cached shares the probe that is running. A
 * refresh never does, because some of its answers may be older than the request: it waits for the next probe, and every refresh that
 * arrives meanwhile shares that one, so at most one probe is ever waiting.
 *
 * A refresh answers what it read, an unknown version included. After one that lost the version, the next ordinary call retries once.
 * @param {{ refresh?: boolean }} [options]
 * @returns {Promise<object>} the capability report
 */
export async function runProbe(options = {}) {
	const refresh = Boolean(options.refresh);
	if (!refresh) {
		const cached = getProbeCache();
		if (cached) {
			if (retryDue && !active && !waiting) {
				// A caller whose context names no registered instance is refused here: the one retry is not spent on it.
				transports();
				startRetry(cached);
			}
			if (retrying) await retrying;
			return getProbeCache();
		}
	}
	// The same refusal, before such a caller can start a probe others would share.
	transports();
	if (active && !refresh) return active;
	// `active` is already null in the moment between one probe's end and the waiting one's start.
	if (waiting) return waiting;
	if (!active) return startProbe();
	// The failure of the probe before it belongs to that probe's callers.
	waiting = active.then(startProbe, startProbe);
	return waiting;
}

/**
 * Runs the full capability probe and caches its report.
 *
 * Every request the probe sends goes through the per-instance closures, so the
 * `fetch` and `timeoutMs` it uses are the settings `createUnifi` validated at
 * compose time; a `context.run({ unifi: { ... } })` override of either has no
 * effect on it. The non-secret availability flags and labels (`site`, `hasApiKey`,
 * `hasLegacy`, `officialBase`, `tls`) come from the same compose-time snapshot (the `probe.inputs` entry read), so an override of
 * those does not change the cached report either. A pin mismatch rejects the probe
 * with the `TlsPinError` and nothing is cached.
 * @param {object|null} [retryOf] the cached report, when this probe is the one retry after a refresh that read no version
 * @returns {Promise<object>} the capability report
 */
async function probe(retryOf = null) {
	// The compose-time snapshot, never the call context: a context override changes neither the report nor the site probed.
	const config = await transports().call("probe.inputs");
	const siteKey = config.site;
	const result = {
		networks: "none",
		clients: "none",
		devices: "none",
		fixedIp: "none",
		// `family` names the legacy static-DNS collection that answered with right data (`static-dns:v2`, `static-dns:rest`); null when no
		// collection did — the records verdict can still be "legacy" when a collection answered with wrong data (lib-unifi#63 step 7a).
		// `forwardReason` says why `forward` is "none" (the store could not be read, the version could not be read, it is too old); null when a store was found.
		dns: { records: "none", forward: "none", family: null, forwardReason: null },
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
		// The Network and OS versions read before the ones in `controller` (`previousVersions` in session.mjs). Nothing selects from it.
		previousVersion: { network: null, os: null },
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
			const [networks, clients, policies, devices] = await Promise.all([
				officialProbe("networks.list"),
				officialProbe("clients.list"),
				officialProbe("dns.records.list"),
				officialProbe("devices.list")
			]);
			result.networks = networks.ok ? "official" : "none";
			result.clients = clients.ok ? "official" : "none";
			result.devices = devices.ok ? "official" : "none";
			result.dns.records = policies.ok ? "official" : "none";
			result.dns.forward = policies.ok ? "official" : "none";
			if (info.applicationVersion) result.version = info.applicationVersion;
			// The Forward Domain reason on the official half too (lib-unifi#66): a 404 or 405 on dns/policies means the route is not
			// there — `version-too-old` when a version below 9 was read, `dns-unread` otherwise; every other refusal (a 401, a 403, a
			// 5xx, a network failure) is `dns-unread`. No new reason words.
			if (!policies.ok) {
				const num = versionNumber(info.applicationVersion);
				result.dns.forwardReason =
					(policies.status === 404 || policies.status === 405) && !Number.isNaN(num) && num < versionNumber(FORWARD_DOMAIN_SINCE)
						? "version-too-old"
						: "dns-unread";
			}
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
			// The Forward Domain reason needs nothing here: a store the legacy half found keeps its null reason, and an unread one is
			// stamped dns-unread after both halves (the S1 stamp below) — an early throw here must not overwrite either.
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
			if (result.dns.forward === "none" && probed.legacy.dns.forward) {
				result.dns.forward = "legacy";
				// A store was found: no reason stands (the official half's dns-unread said the official policies endpoint refused).
				result.dns.forwardReason = null;
			} else if (result.dns.forward === "none") {
				// The legacy half ran and read nothing either: its reason is the specific one (it read the version, or tried the store).
				result.dns.forwardReason = probed.legacy.dns.forwardReason;
			}
			if (result.version === null && probed.version) result.version = probed.version;
			if (result.updateAvailable === null && probed.updateAvailable !== null) result.updateAvailable = probed.updateAvailable;
		}
	}

	// The Forward Domain store was never read by either half — a refused legacy login included — so the reason is dns-unread,
	// matching what dns.forward.list refuses with (lib-unifi#68 r2 S1). A store that was found leaves the reason at null.
	if (result.dns.forward === "none" && result.dns.forwardReason === null) result.dns.forwardReason = "dns-unread";

	result.controller = buildController(controllerInputs);

	// Which API carries each address write (a table decision, see ip-lane.mjs).
	result.ip = ipCapabilities(result);
	// A refresh keeps the row cache when the controller is the same one; a different controller drops it (the epoch bumps).
	const report = retryOf === null ? result : afterRetry(retryOf, result);
	if (report === retryOf) return report;
	adoptController(report, versionReadings(controllerInputs));
	report.previousVersion = previousVersions(report.controller);
	setProbeCache(report);
	return report;
}
