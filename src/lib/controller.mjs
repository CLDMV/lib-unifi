/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/controller.mjs
 *	@Date: 2026-12-09T23:53:43-08:00 (1796889223)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T14:56:14-08:00 (1797116174)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The capability report's `controller` block: which surface the controller serves, its Network application version, its
 * UniFi OS version and its model, each with the field it came from. Pure: the probe gathers the inputs, this module reads them.
 *
 * Selection reads only this block. The report's deprecated `endpointVersion` is computed elsewhere, exactly as before, and nothing here
 * reads it.
 *
 * Surface, strongest signal first. The first signal that decides sets it; later ones are listed in `surfaceFrom` when they agree and in
 * `conflicts` when they do not:
 *
 * 1. the login type: a UniFi OS login is `unifi-os`, a standalone `:8443` login is `standalone`;
 * 2. console-only sysinfo fields (`udm_version`, `console_display_version`, `ubnt_device_type`): `unifi-os`. Their absence proves nothing;
 * 3. the probe's host detection deciding `udm` (#62: the shared rules, or the old 404 alone): `unifi-os`;
 * 4. the Integration API answering at the default base (an official-only instance): `unifi-os`. A caller-configured base says nothing.
 */

import { parseVersion } from "./version.mjs";

/** Login types the probe reports, mapped to a surface. */
const SURFACE_BY_LOGIN = { "unifi-os": "unifi-os", "standalone": "standalone" };

/** The leading dotted-numeric part of a version string, or null when it has none. */
function numericPart(value) {
	const nums = parseVersion(value);
	return nums === null ? null : nums.join(".");
}

/** A non-empty string, else null. */
const text = (value) => (typeof value === "string" && value.trim() !== "" ? value : null);

/**
 * Picks the first readable version among ordered sources.
 * @param {{ from: string, value: unknown }[]} sources
 * @returns {{ chosen: { version: string, from: string, raw: string }|null, readable: { from: string, value: string }[] }}
 */
function firstReadable(sources) {
	const readable = [];
	for (const { from, value } of sources) {
		const raw = text(value);
		const version = raw === null ? null : numericPart(raw);
		if (version !== null) readable.push({ from, value: version, raw });
	}
	const first = readable[0] ?? null;
	return { chosen: first && { version: first.value, from: first.from, raw: first.raw }, readable };
}

/** A plain object, else an empty one: what a probe read can be anything, a version field is only read from an object. */
const plain = (value) => (value !== null && typeof value === "object" && !Array.isArray(value) ? value : {});

/**
 * The places a Network version can be read from, best first: the official `/info`, sysinfo, the `stat/sites` row (read only when sysinfo
 * gave no version), and last the `/status` document's `meta` (read only when nothing before it gave a version).
 */
const networkSources = (sysinfo, official, sites, status) => [
	{ from: "official.applicationVersion", value: official?.applicationVersion },
	{ from: "sysinfo.version", value: sysinfo.version },
	{ from: "sysinfo.server_version", value: sysinfo.server_version },
	{ from: "sites.version", value: sites.version },
	{ from: "sites.server_version", value: sites.server_version },
	{ from: "status.server_version", value: status.server_version }
];

/** The places a UniFi OS version can be read from, best first. */
const osSources = (sysinfo) => [
	{ from: "sysinfo.console_display_version", value: sysinfo.console_display_version },
	{ from: "sysinfo.udm_version", value: sysinfo.udm_version }
];

/**
 * Every version a probe could read, each under the source it came from, not only the one the controller block chose. The row cache compares
 * each source only with its own earlier reading (a source that was not readable this time says nothing).
 * @param {object} inputs the same inputs `buildController` takes
 * @returns {Record<string, string>} `network@<source>` / `os@<source>` to the numeric version
 */
export function versionReadings(inputs = {}) {
	const sysinfo = plain(inputs.sysinfo);
	const out = {};
	for (const { from, value } of firstReadable(networkSources(sysinfo, inputs.official ?? null, plain(inputs.sites), plain(inputs.status)))
		.readable)
		out[`network@${from}`] = value;
	for (const { from, value } of firstReadable(osSources(sysinfo)).readable) out[`os@${from}`] = value;
	return out;
}

/**
 * Builds the `controller` block.
 * @param {{
 *   loginType?: string|null,
 *   sysinfo?: Record<string, unknown>|null,
 *   sites?: Record<string, unknown>|null,
 *   status?: Record<string, unknown>|null,
 *   hostKind?: string|null,
 *   official?: { applicationVersion?: string|null, defaultBase?: boolean }|null
 * }} inputs
 *   `loginType` is "unifi-os" or "standalone" (anything else is ignored); `sysinfo` the `stat/sysinfo` row; `sites` the `stat/sites` row and
 *   `status` the `/status` document's `meta`, each only when the probe read it (a version is read from either only when it is a plain object);
 *   `hostKind` what the probe's host detection decided — `udm`, `nvr` or `unknown` when it ran (from the shared rules, or from the old 404 alone), null only when it didn't; `official` is set when the Integration API `info` answered.
 * @returns {{
 *   surface: "unifi-os"|"standalone"|null,
 *   surfaceFrom: string[],
 *   network: { version: string|null, from: string|null, raw: string|null },
 *   os: { version: string|null, from: string|null },
 *   model: string|null,
 *   conflicts: { field: string, values: { from: string, value: string }[] }[]
 * }}
 */
export function buildController(inputs = {}) {
	const sysinfo = plain(inputs.sysinfo);
	const official = inputs.official ?? null;
	const conflicts = [];

	// --- surface ---
	/** @type {{ from: string, surface: string }[]} */
	const signals = [];
	const login = SURFACE_BY_LOGIN[inputs.loginType];
	if (login) signals.push({ from: `login:${login}`, surface: login });
	if (["udm_version", "console_display_version", "ubnt_device_type"].some((key) => text(sysinfo[key]) !== null)) {
		signals.push({ from: "sysinfo:console-fields", surface: "unifi-os" });
	}
	if (inputs.hostKind === "udm") signals.push({ from: "host:proxy-network", surface: "unifi-os" });
	if (official && official.defaultBase === true) signals.push({ from: "official:proxy-base", surface: "unifi-os" });

	const surface = signals[0]?.surface ?? null;
	const surfaceFrom = signals.filter((s) => s.surface === surface).map((s) => s.from);
	if (signals.some((s) => s.surface !== surface)) {
		conflicts.push({ field: "surface", values: signals.map((s) => ({ from: s.from, value: s.surface })) });
	}

	// --- Network version: official info, sysinfo (version, server_version), the stat/sites row (version, server_version), then /status ---
	const network = firstReadable(networkSources(sysinfo, official, plain(inputs.sites), plain(inputs.status)));
	if (network.readable.some((r) => r.value !== network.chosen.version)) {
		conflicts.push({ field: "network.version", values: network.readable.map(({ from, value }) => ({ from, value })) });
	}

	// --- OS version: console_display_version, then udm_version ---
	const os = firstReadable(osSources(sysinfo));

	return {
		surface,
		surfaceFrom,
		network: { version: network.chosen?.version ?? null, from: network.chosen?.from ?? null, raw: network.chosen?.raw ?? null },
		os: { version: os.chosen?.version ?? null, from: os.chosen?.from ?? null },
		model: text(sysinfo.ubnt_device_type) ?? text(sysinfo.device_type),
		conflicts
	};
}
