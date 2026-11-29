/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/index.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T04:56:06-08:00 (1795870566)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import slothlet from "@cldmv/slothlet";
import { fileURLToPath } from "node:url";
import { normalizeConfig, normalizeCredentials } from "./lib/config.mjs";
import { createLegacyAuth, createOfficialTransport } from "./lib/auth-client.mjs";
import { ValidationError } from "./lib/errors.mjs";
import { bindInstance } from "#registry";

/**
 * @fileoverview The library entry: `createUnifi` composes the library's own
 * slothlet instance over the package's `api/` and returns that api — the
 * returned object IS the library's slothlet api (`self.*` inside the leaves,
 * `api.slothlet.*` for management). Credentials, the injected `fetch` and the
 * site go in through the factory and stay inside the library's own instance
 * (per-instance credential isolation): each call composes a fresh instance
 * with its own session state, so two `createUnifi` instances in one process
 * never share cookies or probes.
 *
 * The credential rule (r5): the API key and the legacy account live in the
 * per-instance auth closures (src/lib/auth-client.mjs) the factory builds, and
 * those closures are bound, through the module-private transport registry
 * (src/lib/registry.mjs), to a per-instance key the factory places in the
 * instance's context (`context.unifi.handle`) — the context carries NO
 * transport, no closure and no setter: nothing the returned api exposes
 * (`context.get()`, `JSON.stringify`, `util.inspect`) reaches a credential
 * value or anything that can send one (asserted by
 * tests/credentials.test.vitest.mjs and tests/exfil.test.vitest.mjs). The
 * registry is reached through the package `imports` entry `#registry`, which
 * gives the entry and every leaf one shared copy; it exports only
 * `bindInstance` (which mints a fresh key per call) and `transportsFor`.
 *
 * There is no host-mount surface: no `api.add` manifest, no exported api dir.
 * Callers that embed the library (the Digby drivers) call the factory from
 * their own leaves.
 *
 * Composition is asynchronous (slothlet's module load is), so the factory is
 * async: `const unifi = await createUnifi({ ... })`.
 */

/**
 * Composes a UniFi client api.
 *
 * @param {{
 *   baseUrl: string,
 *   fetch: typeof fetch,
 *   site?: string,
 *   credentials?: {
 *     apiKey?: string,
 *     legacy?: { username?: string, password?: string },
 *   } | (() => above | Promise<above>) | Promise<above>,
 *   // The function/promise forms are resolved once at compose time and the
 *   // instance holds plain values. Nothing is read from the environment.
 *   tls?: { spkiPins?: string[] },
 *   officialBase?: string,
 *   timeoutMs?: number,
 *   loginTimeoutMs?: number,
 * }} config
 *   `baseUrl` — the controller, e.g. "https://10.0.0.1" (https is assumed
 *   without a scheme). `fetch` — the fetch the library uses for every request;
 *   the library never opens sockets itself, so a caller that needs TLS pinning
 *   or a LAN-bound route hands in a fetch that does it (`tls.spkiPins` is
 *   counted for the capabilities report only — the pin values are never
 *   stored; pinning itself lives in the caller's fetch). `credentials.apiKey` — the official UniFi
 *   Integration API key; `credentials.legacy` — the local account for the
 *   legacy controller API fallback. Neither is required at compose time (a
 *   dry-run-only caller may compose first); reads and sends fail with typed
 *   errors until one path has credentials.
 * @returns {Promise<object>} the composed slothlet api — the library's leaves:
 *   `capabilities()`, `networks.list()/.update()`, `clients.list()/
 *   clients.fixed.ip.set()`, `dns.records.list()`, `dns.forward.list()/.set()`.
 * @throws {ConfigError} on a missing baseUrl or a non-function fetch
 *
 * @example
 * import { createUnifi } from "@cldmv/lib-unifi";
 * const unifi = await createUnifi({
 *   baseUrl: "https://10.0.0.1",
 *   fetch,
 *   credentials: { apiKey: "...", legacy: { username: "digby", password: "..." } },
 * });
 * await unifi.capabilities();
 * await unifi.networks.list();
 * await unifi.clients.fixed.ip.set("00:00:5e:00:53:01", "192.0.2.10", { dryRun: true });
 */
export async function createUnifi(config = {}) {
	// `credentials` may also arrive as a getter (sync or async) or a promise —
	// resolved once here, at compose time, so the instance holds plain values.
	let { credentials } = config ?? {};
	if (typeof credentials === "function") credentials = await credentials();
	if (credentials && typeof credentials.then === "function") credentials = await credentials;
	// The settings object carries non-secret config only; the credentials go
	// into the per-instance auth closures (src/lib/auth-client.mjs), which are
	// bound in the module-private transport registry (src/lib/registry.mjs)
	// under a per-instance key the context carries as `unifi.handle` — the
	// context carries NO transport at all. Nothing the returned api exposes —
	// context.get(), JSON.stringify, util.inspect — reaches a credential value
	// or anything that can send one (asserted by
	// tests/credentials.test.vitest.mjs and tests/exfil.test.vitest.mjs).
	const settings = normalizeConfig(config);
	const sealed = normalizeCredentials({ ...config, credentials });
	const legacyAuth = createLegacyAuth({
		fetch: settings.fetch,
		credentials: sealed.legacy,
		baseUrl: settings.baseUrl,
		site: settings.site,
		timeoutMs: settings.timeoutMs,
		loginTimeoutMs: settings.loginTimeoutMs,
		userAgent: settings.userAgent
	});
	const officialTransport = createOfficialTransport({
		fetch: settings.fetch,
		apiKey: sealed.apiKey,
		baseUrl: settings.baseUrl,
		officialBase: settings.officialBase,
		site: settings.site,
		timeoutMs: settings.timeoutMs,
		userAgent: settings.userAgent
	});
	// The bound entry exposes ONLY the route-table dispatches (review M-1):
	// `call(leafName, args)` answers the official and legacy request paths —
	// `args.table` ("official" | "legacy") picks the route table, the one thing
	// a leaf name alone cannot say, since both tables carry the same leaf names
	// for the dual-path leaves — and `page(leafName, args)` answers the
	// official paged collections. Every session/detection operation is a route
	// name behind the closures; nothing on the entry can send a request a leaf
	// could not. Async, so a refusal is a rejection like every other route
	// error; frozen, so a holder of the entry cannot re-point its dispatches.
	const entry = Object.freeze({
		call: async (leafName, args = {}) => {
			const table = args?.table;
			if (table === "legacy") return legacyAuth.call(leafName, args);
			if (table === "official") return officialTransport.call(leafName, args);
			throw new ValidationError(
				"VALIDATION_ROUTE",
				`call() needs args.table "legacy" or "official" — no route table answers ${JSON.stringify(String(table ?? ""))}`
			);
		},
		page: async (leafName, args = {}) => officialTransport.page(leafName, args)
	});
	// bindInstance creates the per-instance key and the lifecycle wiring: the
	// config-level `init` handler registers the entry under the key at the cold
	// start (and at a restart's init), `shutdown` releases it — both pinned to
	// slothlet's lifecycle token, both re-subscribed on every load, so the
	// release wiring survives a reload (a runtime `lifecycle.on` belongs to the
	// old emitter and is dropped by it). The key goes into the context: it is
	// the one object the factory and the leaves share, and it is `===` itself
	// across reload(), reload({keepInstanceID:true}) and restart().
	//
	// The handle is a frozen NULLARY FUNCTION, not a frozen `{}`: a run()/scope()
	// envelope deep-clones the context (slothlet #408), and structuredClone
	// rebuilds a plain object — the handle's identity would be lost under any
	// run envelope and every leaf would refuse. Slothlet keeps context FUNCTIONS
	// by reference (its documented live-reference rule: "a transport injected
	// into context can ride run()/scope()"), so a nullary frozen function is the
	// one handle shape that survives a run envelope identity-intact. It takes
	// and returns nothing and owns nothing — it is a key, not a transport.
	const { key: instanceHandle, lifecycle } = bindInstance(entry);
	const composed = await slothlet({
		// A path string in node mode (the layout doc's shape: the api/ folder
		// next to this entry, resolved the same from src/ and from dist/).
		base: fileURLToPath(new URL("./api/", import.meta.url)),
		mode: "eager",
		context: {
			unifi: {
				...settings,
				// Non-secret availability flags the probe gates on (the VALUES are
				// only inside the closures — which the context does not carry).
				hasApiKey: sealed.apiKey !== null,
				hasLegacy: Boolean(sealed.legacy.username) && sealed.legacy.password !== null && sealed.legacy.password !== undefined,
				// The registry binding's per-instance handle (a frozen nullary
				// function — see above for why not a frozen {}): the leaves look
				// their transport entry up with it. No credential, no transport —
				// an object holding it can reach the entry only through the
				// route-table dispatches, which is what a leaf gets anyway.
				handle: instanceHandle
			}
		},
		// The registry entry's whole life is wired through the CONFIG-LEVEL
		// lifecycle subscribers, not a runtime `lifecycle.on`.
		lifecycle
	});
	return composed;
}

export default createUnifi;
