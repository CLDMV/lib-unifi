/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/index.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T19:58:25-08:00 (1796961505)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import slothlet from "@cldmv/slothlet";
import { fileURLToPath } from "node:url";
import { normalizeCredentials, resolveConfig } from "./lib/config.mjs";
import { createLegacyAuth, createOfficialTransport, shutdownRefusal } from "./lib/auth-client.mjs";
import { ValidationError } from "./lib/errors.mjs";
import { pinnedFetchFor } from "./lib/tls/pinned-fetch.mjs";
import { bindInstance } from "#registry";

// The opt-in controller address detection: it runs BEFORE `createUnifi` (which
// needs a baseUrl), so it is a named export of the entry, not a leaf on the api.
export { detectController } from "./lib/detect.mjs";
// The credential-free check that an address is a UniFi controller: it too runs BEFORE `createUnifi`
// (whose first request sends the API key or the login), so it is a named export of the entry.
export { identifyController } from "./lib/identify.mjs";
// What runs at one address, without a login (lib-unifi#59): the kind, and, on a console, the state of
// each application. A named export of the entry too — it never sends a credential.
export { discoverController } from "./lib/discover.mjs";
// The SPKI-pinned fetch and the trust-on-first-use reader for self-signed controllers (CLDMV/lib-unifi#29): named exports of the entry too.
export { createPinnedFetch } from "./lib/tls/pinned-fetch.mjs";
export { readSpkiPin } from "./lib/tls/read-pin.mjs";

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
 * The instance's shutdown (r6) is TERMINAL here too: the registry's
 * non-restart shutdown handler calls the factory's `revoke`, which sets a
 * `closed` flag the entry's `call`/`page` check first — a captured entry
 * sends nothing after the shutdown (review M-1) — and drops the credentials
 * and sessions inside the auth closures. The factory also requires exactly
 * one lifecycle init call to have bound the entry right after composition
 * (review M-2): a stranger that drove the store's config.lifecycle first (the
 * r5 probe P race) poisons the compose, which is released and its error
 * rethrown — fail closed.
 *
 * There is no host-mount surface: no `api.add` manifest, no exported api dir.
 * Callers that embed the library (the Digby drivers) call the factory from
 * their own leaves.
 *
 * `detectController`, `identifyController` and `discoverController` are the other exports. `detectController`
 * is an opt-in guess at the controller's address (the default gateway, or the `.1` of
 * the first non-internal IPv4 interface) for a caller that has no `baseUrl`.
 * `createUnifi` never calls it; an explicit `baseUrl` always wins. `identifyController`
 * sends no credential and reports whether an address looks like a UniFi OS console, a standalone
 * Network application, not UniFi, or unknown, so a guess can be confirmed before
 * `createUnifi` is given any credential. `discoverController` asks the few requests that can be
 * judged without a login and reports the kind, the applications of a console, the certificate when the
 * library read it itself, and the evidence of every request.
 *
 * Composition is asynchronous (slothlet's module load is), so the factory is
 * async: `const unifi = await createUnifi({ ... })`.
 */

/**
 * Composes a UniFi client api.
 *
 * @param {{
 *   baseUrl: string,
 *   fetch?: typeof fetch,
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
 *   enrich?: boolean,
 * }} config
 *   `baseUrl` — the controller, e.g. "https://192.0.2.1" (https is assumed
 *   without a scheme). Exactly one of `fetch` and `tls.spkiPins` is given.
 *   `fetch` — the fetch the library uses for every request; the library never
 *   opens sockets itself for it, so a caller that needs a LAN-bound route
 *   hands in a fetch that does it. `tls.spkiPins` — one to 32 SPKI pins
 *   (`sha256/<base64>`, `sha256//<base64>`, bare base64 or 64 hex digits; any
 *   match accepts) for a self-signed controller: the library then builds a
 *   fetch pinned to them, on `node:https` with a per-instance agent, and
 *   closes it at shutdown. The key is checked when the handshake completes
 *   and before one byte of a request is written; a mismatch rejects with a
 *   `TlsPinError` and is never retried (see `readSpkiPin` for reading a
 *   controller's pin). The pin values are never stored on the context or
 *   reported. `credentials.apiKey` — the official UniFi
 *   Integration API key; `credentials.legacy` — the local account for the
 *   legacy controller API fallback. Neither is required at compose time (a
 *   dry-run-only caller may compose first); reads and sends fail with typed
 *   errors until one path has credentials. `enrich` — whether the read leaves
 *   (`clients.list`, `networks.list`, `devices.list`, `topology.build`) add the
 *   fields lib-unifi derives from what the controller sends (a client's MAC,
 *   hostname, `isWired` and network, a network's `dhcp.enabled`, a device's
 *   `online`); default `true`. `false` returns the normalized API fields only and
 *   sends no extra request. A call's own `{ enrich }` overrides it for that call.
 * @returns {Promise<object>} the composed slothlet api — the library's leaves:
 *   `capabilities()`, `networks.list()/.update()`, `clients.list()/
 *   clients.fixed.ip.set()`, `dns.records.list()`, `dns.forward.list()/.set()`.
 * @throws {ConfigError} (before `credentials` is resolved: a getter is never called for a refused config) on a missing baseUrl, a missing or non-function fetch with no `tls.spkiPins` (CONFIG_FETCH_REQUIRED), both a fetch and pins (CONFIG_TLS_PINS_WITH_FETCH), a bad `tls` or pin (CONFIG_TLS_INVALID, CONFIG_TLS_PINS_INVALID, CONFIG_TLS_PIN_INVALID), CONFIG_TIMEOUT_INVALID for a non-integer or above-2147483647 `timeoutMs` / `loginTimeoutMs`, or CONFIG_ENRICH_INVALID for an `enrich` that is not a boolean
 * @throws {ConfigError} CONFIG_API_KEY_INVALID, once the credentials are resolved, for an `apiKey` that holds a character a header value cannot carry
 *
 * @example
 * import { createUnifi } from "@cldmv/lib-unifi";
 * const unifi = await createUnifi({
 *   baseUrl: "https://192.0.2.1",
 *   fetch,
 *   credentials: { apiKey: "...", legacy: { username: "digby", password: "..." } },
 * });
 * await unifi.capabilities();
 * await unifi.networks.list();
 * await unifi.clients.fixed.ip.set("00:00:5e:00:53:01", "192.0.2.10", { dryRun: true });
 */
export async function createUnifi(config = {}) {
	// The config is validated FIRST: `resolveConfig` reads nothing from the
	// credentials, and a refused config must not call the caller's credential
	// getter (a secret-store read, say) for nothing (CLDMV/lib-unifi#22). The
	// SPKI pins are parsed here too, so a bad pin list is refused before it.
	let resolved;
	try {
		resolved = resolveConfig(config);
	} catch (err) {
		// A native promise passed as `credentials` already exists and cannot be "not called":
		// when it rejects, nobody awaits it any more, so mark it handled (the ConfigError is the error).
		// Any other thenable is left alone: touching it could run caller code or replace the ConfigError.
		const pending = config?.credentials;
		if (pending instanceof Promise) Promise.prototype.then.call(pending, undefined, () => {});
		throw err;
	}
	// `credentials` may also arrive as a getter (sync or async) or a promise —
	// resolved once here, at compose time, so the instance holds plain values.
	let credentials = config?.credentials;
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
	const sealed = normalizeCredentials({ ...config, credentials });
	// With `tls.spkiPins` the factory builds the pinned fetch itself, AFTER the config and the credentials are
	// resolved: a refused config or a throwing credential getter leaves no agent behind. The context and the
	// settings carry the fetch function (as they carry a caller's), never the agent and never a pin value.
	const pinned = resolved.spkiPins
		? pinnedFetchFor(resolved.spkiPins, Math.max(resolved.settings.timeoutMs, resolved.settings.loginTimeoutMs))
		: null;
	const settings = pinned ? { ...resolved.settings, fetch: pinned.fetch } : resolved.settings;
	let legacyAuth = null;
	let officialTransport = null;
	// The bound entry exposes ONLY the route-table dispatches (review M-1):
	// `call(leafName, args)` answers the official and legacy request paths —
	// `args.table` ("official" | "legacy") picks the route table, the one thing
	// a leaf name alone cannot say, since both tables carry the same leaf names
	// for the dual-path leaves — and `page(leafName, args)` answers the
	// official paged collections. Every session/detection operation is a route
	// name behind the closures; nothing on the entry can send a request a leaf
	// could not. Async, so a refusal is a rejection like every other route
	// error; frozen, so a holder of the entry cannot re-point its dispatches.
	//
	// r6 M-1: the entry checks a `closed` flag FIRST. The terminal shutdown
	// (r6 M-3 ruling (a)) runs `revoke` below — an entry captured before the
	// shutdown refuses every dispatch and sends nothing, not even a login
	// POST; the credentials and the sessions are dropped inside the closures.
	let closed = false;
	// The refusal is the one `shutdownRefusal()` (src/lib/auth-client.mjs) —
	// the same error the closures answer at every await boundary (r7 M-1), so
	// a caller catching on the code catches every refusal of a shut-down
	// instance.
	const revoke = () => {
		if (closed) return;
		closed = true;
		legacyAuth?.close();
		officialTransport?.close();
		// The pinned agent last: every connection it holds closes with the instance.
		pinned?.close();
	};
	// Everything from here to the return revokes on ANY throw (a closure that fails to build, a bindInstance or
	// slothlet() failure): the closures and the pinned agent never outlive a compose that did not finish.
	try {
		legacyAuth = createLegacyAuth({
			fetch: settings.fetch,
			credentials: sealed.legacy,
			baseUrl: settings.baseUrl,
			site: settings.site,
			timeoutMs: settings.timeoutMs,
			loginTimeoutMs: settings.loginTimeoutMs,
			userAgent: settings.userAgent
		});
		officialTransport = createOfficialTransport({
			fetch: settings.fetch,
			apiKey: sealed.apiKey,
			baseUrl: settings.baseUrl,
			officialBase: settings.officialBase,
			site: settings.site,
			timeoutMs: settings.timeoutMs,
			userAgent: settings.userAgent
		});
		// What the capability probe reports on and probes with: captured once here, like `fetch` and `timeoutMs`, so a call-context
		// override of `site`, the credential flags or `tls` cannot change a cached report or redirect its reads. Non-secret values only.
		const probeInputs = Object.freeze({
			site: settings.site,
			hasApiKey: sealed.apiKey !== null,
			hasLegacy: Boolean(sealed.legacy.username) && sealed.legacy.password !== null && sealed.legacy.password !== undefined,
			officialBase: settings.officialBase,
			tls: Object.freeze({ spkiPins: settings.tls.spkiPins, pinned: settings.tls.pinned })
		});
		// What every leaf and transport reads for the site and the other settings: the same compose-time values the context carries, held
		// where a call-context mutation or a `context.run` override cannot reach them. One instance serves one site. Non-secret, frozen.
		const composedSettings = Object.freeze({
			site: settings.site,
			baseUrl: settings.baseUrl,
			officialBase: settings.officialBase,
			enrich: settings.enrich
		});
		const routes = {
			call: async (leafName, args = {}) => {
				if (closed) throw shutdownRefusal();
				// Not a request: the probe's compose-time inputs. A fresh copy each time.
				if (leafName === "probe.inputs") return structuredClone(probeInputs);
				const table = args?.table;
				if (table === "legacy") return legacyAuth.call(leafName, args);
				if (table === "official") return officialTransport.call(leafName, args);
				throw new ValidationError(
					"VALIDATION_ROUTE",
					`call() needs args.table "legacy" or "official" — no route table answers ${JSON.stringify(String(table ?? ""))}`
				);
			},
			page: async (leafName, args = {}) => {
				if (closed) throw shutdownRefusal();
				return officialTransport.page(leafName, args);
			}
		};
		// `composed()` is the synchronous read of the snapshot, for the leaves that cannot await. Not enumerable, so the entry's own keys
		// stay `call` and `page`. Refused after the shutdown, like every dispatch.
		Object.defineProperty(routes, "composed", {
			value: Object.freeze(() => {
				if (closed) throw shutdownRefusal();
				return composedSettings;
			}),
			enumerable: false
		});
		const entry = Object.freeze(routes);

		// bindInstance creates the per-instance key and the lifecycle wiring: the
		// config-level `init` handler registers the entry under the key at the cold
		// start (and at a restart's init), `shutdown` releases it — both pinned to
		// slothlet's lifecycle token, both re-subscribed on every load, so the
		// release wiring survives a reload (a runtime `lifecycle.on` belongs to the
		// old emitter and is dropped by it). A NON-RESTART shutdown is terminal:
		// the registry calls `revoke` and refuses every later init, with any
		// token. The key goes into the context: it is the one object the factory
		// and the leaves share, and it is `===` itself across reload(),
		// reload({keepInstanceID:true}) and restart() (that option becomes
		// `reload({ instance: "keep" })` at the slothlet 4.0 bump — swap it here,
		// in src/lib/registry.mjs, src/lib/crud.mjs and the README). The handle is
		// a frozen nullary arrow — see src/lib/registry.mjs for why not a plain
		// object (a run()/scope() envelope deep-clones the context).
		const { key: instanceHandle, lifecycle, verify, release } = bindInstance(entry, revoke);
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
					hasApiKey: probeInputs.hasApiKey,
					hasLegacy: probeInputs.hasLegacy,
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
		// r6 M-2: exactly ONE init call — the factory's own — must have bound the
		// entry by now. The store's config.lifecycle is reachable before the
		// genuine init emits, so a stranger could have pinned its own token first
		// (the r5 probe P race); every init invocation is counted, refused ones
		// included, and anything but exactly one is a fail-closed path: revoke
		// FIRST (r8 N-2 — the entry closes and the credentials drop before
		// anything below awaits, so the poisoned compose never sits bound with
		// live credentials across the shutdown), then tear slothlet's instance
		// down best-effort (the registry's shutdown handler runs with the genuine
		// token and refuses nothing — `revoke` is idempotent — so no
		// WARNING_LIFECYCLE_HANDLER_ERROR is logged, r7 nit), then release the
		// instance unconditionally and rethrow.
		try {
			verify();
		} catch (error) {
			// Revoke before anything awaits (r8 N-2): `revoke` closes the entry and
			// drops the credentials and every session. slothlet's shutdown then runs
			// the registry's shutdown handler with the genuine token — it refuses
			// nothing (the closure is not yet `terminated`, and `revoke` is
			// idempotent), so the race path stays quiet. `release` is the
			// unconditional belt-and-braces teardown — it sets `terminated`, drops
			// the binding and runs the idempotent `revoke`.
			revoke();
			try {
				await composed.slothlet.shutdown();
			} catch {
				// Best-effort: the entry is already closed over, so nothing can send
				// a credentialed request even if slothlet's own teardown errors.
			}
			release();
			throw error;
		}
		return composed;
	} catch (error) {
		revoke();
		throw error;
	}
}

export default createUnifi;
