/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/lifecycle.test.vitest.mjs
 *	@Date: 2026-11-29T06:50:00-08:00 (1795961400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-11-29T11:30:00-08:00 (1795980600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUnifi } from "@cldmv/lib-unifi";
import { bindInstance, transportsFor } from "#registry";
import { mockFetch, officialRoutes, legacyRoutes, CONTROLLER } from "./helpers/routes.mjs";

/**
 * @fileoverview The lifecycle tests: the registry entry's whole life is wired
 * through slothlet's CONFIG-LEVEL `lifecycle` subscribers under a per-instance
 * context handle — `init` binds the entry, `shutdown` releases it — never a
 * runtime `api.slothlet.lifecycle.on(...)`, which a reload drops with the old
 * instance's emitter, and never the runtime instanceID, which a reload
 * rebuilds (3.22.1 appends `_reload_<ts>` to the PREVIOUS id on every reload
 * and emits no event carrying the new one).
 *
 * Two behaviour sets are pinned here:
 *
 *   - **REAL — slothlet 3.22.1 as installed.** Plain reload() (twice and three
 *     times — the handle is `===` itself across every one), reload({
 *     keepInstanceID: true }) + shutdown, restart(), restart() then reload(),
 *     two instances, and reload-after-shutdown. That last one is the KNOWN
 *     LIMITATION the r5 ruling pinned: slothlet's reload() emits neither init
 *     nor shutdown, so after a reload of a shut-down instance the library
 *     refuses calls until a fresh init — it fails closed rather than reviving
 *     the credentials.
 *   - **SIMULATED — a slothlet that re-inits a shut-down instance** (the 4.0
 *     sequence). 3.22.1 never emits that init, so the sequence is driven
 *     through `bindInstance`'s own lifecycle handlers. The r6 ruling ((a)) is
 *     pinned here: a NON-RESTART shutdown (`data.restart !== true`) is
 *     TERMINAL inside the closure — no later init, with any token, re-binds
 *     the entry; only a fresh compose does — while a restart shutdown
 *     (`restart: true`) keeps the credentials and the restart's init re-binds.
 *
 * The r6 block adds the token-gated lifecycle must-fixes against the REAL
 * instance: a held entry sends nothing after its shutdown (M-1), a stranger
 * that drives the lifecycle before the factory's init poisons the compose,
 * which fails closed (M-2), a non-restart shutdown is terminal — a token
 * captured from a public lifecycle event cannot revive it (M-3, ruling (a)),
 * and the real factory handlers are driven with the real token (S-1).
 */

const BOTH_CREDS = { apiKey: "doc-api-key", legacy: { username: "op", password: "doc-password" } };
const LEGACY_CREDS = { legacy: { username: "op", password: "doc-password" } };
const fresh = () => mockFetch([...officialRoutes(), ...legacyRoutes()]);

/**
 * A recording mock fetch with one-shot gates and overrides (the r7 M-1
 * in-flight tests): a matching request is HELD — nothing is served until the
 * test calls `release` — so the shutdown can land while a login or a request
 * is on the wire. `calls` is the underlying mock's record of every request,
 * held or not.
 * @param {Parameters<typeof mockFetch>[0]} routes
 * @returns {typeof fetch & { calls: object[], gate: (pred: (call: object) => boolean) => { hit: Promise<void>, release: (override?: (url: string, init: object) => Response) => void }, once: (pred: (call: object) => boolean, override: (url: string, init: object) => Response) => void }}
 */
function gatedFetch(routes) {
	const base = mockFetch(routes);
	const gates = [];
	// Dispatch-time records: a request is logged when the library SENDS it,
	// not when the mock serves it — a held request is on the wire before the
	// shutdown that lands during it (it cannot be unsent), so the
	// post-shutdown accounting must not count it. `pathname`, matching the
	// underlying mock's field name, so the wire predicates below are just as
	// real on a held request as on a served one.
	const calls = [];
	const gated = (url, init = {}) => {
		const parsed = new URL(String(url));
		const record = {
			method: (init.method ?? "GET").toUpperCase(),
			pathname: parsed.pathname,
			port: parsed.port,
			headers: init.headers ?? {},
			body: init.body ?? null
		};
		calls.push(record);
		const at = gates.findIndex((gate) => gate.pred(record));
		if (at < 0) return base(url, init);
		const [gate] = gates.splice(at, 1);
		gate.hit();
		return gate.respond.then((override) => (override ? override(url, init) : base(url, init)));
	};
	gated.gate = (pred) => {
		/** @type {(value?: unknown) => void} */
		let hit;
		/** @type {(value?: unknown) => void} */
		let release;
		const hitPromise = new Promise((resolve) => (hit = resolve));
		const respondPromise = new Promise((resolve) => (release = resolve));
		gates.push({ pred, hit, respond: respondPromise });
		return { hit: hitPromise, release };
	};
	gated.once = (pred, override) => gates.push({ pred, hit: () => {}, respond: Promise.resolve(override) });
	gated.calls = calls;
	return gated;
}

const isOsLogin = (call) => call.method === "POST" && call.pathname === "/api/auth/login";
const isLegacyLogin = (call) => call.method === "POST" && call.pathname === "/api/login";
const isNetworkconf = (call) => call.method === "GET" && /\/rest\/networkconf$/.test(call.pathname);
/** The 401 a held or overridden request answers with once the test releases it. */
const answer401 = () =>
	new Response('{"meta":{"rc":"error","msg":"api.err.LoginRequired"}}', { status: 401, headers: { "content-type": "application/json" } });

/** A stand-in entry for the handler-driven sequence; the handlers never invoke it. */
const standIn = Object.freeze({ call: async () => ({}), page: async () => ({}) });

/** The instance's registry handle, read the way any consumer reads the context. */
const handleOf = async (unifi) => (await unifi.slothlet.context.get()).unifi.handle;

/**
 * The slothlet context-async module — the context store the factory config is
 * copied into (the outside consumer's route; the npm package ships dist/, a
 * checkout src/ — try both).
 */
async function contextAsync() {
	const sdir = new URL("./", import.meta.resolve("@cldmv/slothlet/package.json"));
	for (const rel of ["dist/lib/handlers/context-async.mjs", "src/lib/handlers/context-async.mjs"]) {
		try {
			return await import(new URL(rel, sdir));
		} catch {
			/* try the other layout */
		}
	}
	throw new Error("no context-async module in the installed slothlet");
}

const CA = await contextAsync();

/** The composed instance's context store — `config.lifecycle` on it is the very handlers. */
const storeOf = (instanceID) => CA.asyncContextManager.instances.get(instanceID);

/** The credential markers the fixtures use; anything carrying one is credentialed. */
const SECRETS = ["doc-password", "doc-api-key", "doc-token-cookie", "doc-csrf-token"];
const credentialed = (call) =>
	Boolean(
		call.headers?.["X-API-KEY"] ||
		call.headers?.Cookie ||
		call.headers?.["X-Csrf-Token"] ||
		SECRETS.some((secret) => String(call.body ?? "").includes(secret))
	);

describe("REAL — slothlet 3.22.1 as installed", () => {
	test("two and three plain reloads keep the library working — one entry, the same handle", async () => {
		const fetch = fresh();
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		const handle = await handleOf(unifi);
		expect(transportsFor(handle)).not.toBe(null);
		for (let i = 1; i <= 3; i++) {
			await unifi.slothlet.reload();
			// The handle is the same object across the reload — the context is
			// kept by identity — and the one entry still answers the leaf.
			expect(await handleOf(unifi), `reload ${i}: the handle is the same object`).toBe(handle);
			expect(transportsFor(handle), `reload ${i}: the entry is still bound`).not.toBe(null);
			expect((await unifi.networks.list()).length, `reload ${i}: the leaf works`).toBeGreaterThan(0);
		}
		await unifi.slothlet.shutdown();
		expect(transportsFor(handle)).toBe(null);
	});

	test("reload({ keepInstanceID: true }) keeps the entry; shutdown then releases it", async () => {
		const fetch = fresh();
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		const handle = await handleOf(unifi);
		await unifi.slothlet.reload({ keepInstanceID: true });
		expect(await handleOf(unifi)).toBe(handle);
		expect(transportsFor(handle)).not.toBe(null);
		expect((await unifi.networks.list()).length).toBeGreaterThan(0);
		await unifi.slothlet.shutdown();
		expect(transportsFor(handle)).toBe(null);
	});

	test("restart() re-binds the entry under the same handle, and restart then reload works", async () => {
		const fetch = fresh();
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		const handle = await handleOf(unifi);
		await unifi.slothlet.restart();
		// restart() tears the old instance down (shutdown — the entry is
		// released) and builds the new one (init — it is bound again), behind
		// the same api and the same context handle.
		expect(await handleOf(unifi)).toBe(handle);
		expect(transportsFor(handle)).not.toBe(null);
		expect((await unifi.networks.list()).length).toBeGreaterThan(0);
		await unifi.slothlet.reload();
		expect(await handleOf(unifi)).toBe(handle);
		expect((await unifi.networks.list()).length).toBeGreaterThan(0);
		await unifi.slothlet.shutdown();
		expect(transportsFor(handle)).toBe(null);
	});

	test("two instances keep their entries separate — A's shutdown leaves B working", async () => {
		const fetch = fresh();
		const a = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		const b = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await a.capabilities();
		await b.capabilities();
		const handleA = await handleOf(a);
		const handleB = await handleOf(b);
		expect(handleA).not.toBe(handleB);
		await a.slothlet.shutdown();
		expect(transportsFor(handleA)).toBe(null);
		expect(transportsFor(handleB)).not.toBe(null);
		expect((await b.networks.list()).length).toBeGreaterThan(0);
		await b.slothlet.shutdown();
		expect(transportsFor(handleB)).toBe(null);
	});

	test("a dropped handle never resolves again after its instance shuts down", async () => {
		const fetch = fresh();
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		const handle = await handleOf(unifi);
		await unifi.slothlet.shutdown();
		// A fresh compose gets a fresh handle; the released one stays unknown.
		const again = await createUnifi({ baseUrl: CONTROLLER, fetch: fresh(), credentials: BOTH_CREDS });
		expect(await handleOf(again)).not.toBe(handle);
		expect(transportsFor(handle)).toBe(null);
		await again.slothlet.shutdown();
	});

	test("KNOWN LIMITATION — after reload-after-shutdown the library refuses calls until a fresh init", async () => {
		const fetch = fresh();
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		const handle = await handleOf(unifi);
		await unifi.slothlet.shutdown();
		expect(transportsFor(handle)).toBe(null);
		// slothlet 3.22.1 allows reload() on a shut-down instance but emits no
		// init on it (a reload emits neither init nor shutdown), so the binding
		// is not restored — the library fails closed instead of reviving the
		// credentials. A genuine init carrying the pinned token revives it
		// (pinned in the SIMULATED block below).
		await unifi.slothlet.reload();
		// The handle itself survives the revive (the context is kept by
		// identity) — what is gone is the binding.
		expect(await handleOf(unifi)).toBe(handle);
		expect(transportsFor(handle)).toBe(null);
		await expect(unifi.networks.list()).rejects.toMatchObject({ code: "TRANSPORT_NOT_REGISTERED" });
		// Nothing rode the wire at any point — no credentialed call.
		expect(fetch.calls).toHaveLength(0);
	});

	test("the released entry is collected along with its instance after a shutdown", async () => {
		// The store is a WeakMap keyed on the handle: once the instance is shut
		// down (the binding released) and the api is dropped, the handle — and
		// with it the entry — is collectable. (A dropped api that was NEVER shut
		// down is pinned by slothlet's own context store at 3.22.1; that pin is
		// slothlet's, not the registry's.)
		//
		// RECHECK AT THE SLOTHLET 4.0 BUMP (r6 S-3): both the context store's
		// pinning and the lifecycle/token plumbing are being reworked there
		// (slothlet#1080) — re-run this test against the new store before
		// trusting the collection behaviour on 4.0.
		//
		// (r7 S-3, slothlet-confirmed, NOT a lib-unifi finding: each
		// compose→shutdown cycle retains about 1 MB — every instance imports
		// its files under its own cache-busted URL and Node never unloads an
		// ES module, so those module records stay in memory. The entry and the
		// handle themselves ARE collected — that is what this test pins.)
		const gc = globalThis.gc;
		expect(gc, "the vitest workers run with --expose-gc").toBeTypeOf("function");
		let unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: fresh(), credentials: BOTH_CREDS });
		await unifi.capabilities();
		let handle = await handleOf(unifi);
		const ref = new WeakRef(handle);
		await unifi.slothlet.shutdown();
		expect(transportsFor(handle)).toBe(null);
		// Drop every strong reference — the api (its context carries the
		// handle) and the local — then collect. (The void reads exist only so
		// the assignments are seen as used; their point is the reference drop.)
		unifi = null;
		handle = null;
		void unifi;
		void handle;
		for (let i = 0; i < 8; i++) {
			gc();
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		expect(ref.deref(), "the handle (and with it the entry) is collected after the shutdown").toBeUndefined();
	});
});

describe("r6 — the token-gated lifecycle is closed over the credentials", () => {
	test("M-1 — a held entry cannot send anything after its instance shuts down", async () => {
		const fetch = fresh();
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		const entry = transportsFor(await handleOf(unifi));
		expect(entry, "the entry is bound while the instance is live").not.toBe(null);
		const from = fetch.calls.length;
		await unifi.slothlet.shutdown();
		// The captured entry is dead: every dispatch refuses, and nothing — no
		// login POST, no Cookie, no X-API-KEY — rides the wire afterwards.
		await expect(entry.call("session.login", { table: "legacy" })).rejects.toMatchObject({ code: "TRANSPORT_NOT_REGISTERED" });
		await expect(entry.call("networks.list", { table: "legacy" })).rejects.toMatchObject({ code: "TRANSPORT_NOT_REGISTERED" });
		await expect(entry.page("clients.list", {})).rejects.toMatchObject({ code: "TRANSPORT_NOT_REGISTERED" });
		const after = fetch.calls.slice(from);
		expect(after, `wire calls after the shutdown: ${JSON.stringify(after.map((call) => `${call.method} ${call.pathname}`))}`).toHaveLength(
			0
		);
	});

	test("M-2 — a stranger that drives the lifecycle before the factory's init poisons the compose, which fails closed", async () => {
		const fetch = fresh();
		const before = new Set(CA.asyncContextManager.instances.keys());
		const evil = Symbol("evil-pin");
		let raced = null;
		let stop = false;
		// Probe P (r5): the store exists — config.lifecycle on it — before the
		// genuine init emits, so a stranger polling the context manager pins its
		// own token first. The factory counts every init invocation and refuses
		// the composed api unless exactly its own init bound the entry.
		const poll = () => {
			if (stop) return;
			for (const [id, store] of CA.asyncContextManager.instances) {
				if (!before.has(id) && store?.config?.lifecycle?.init && raced === null) {
					try {
						store.config.lifecycle.init({ instanceID: "evil" }, evil);
						raced = { id, pinned: true };
					} catch (error) {
						raced = { id, pinned: false, error: error?.message };
					}
				}
			}
			setImmediate(poll);
		};
		setImmediate(poll);
		let composeError = null;
		try {
			await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		} catch (error) {
			composeError = error;
		}
		stop = true;
		// Fail-closed either way: whether the stranger's init pinned its own
		// token (the probe P race) or was refused after the genuine one, the
		// lifecycle was driven by more than the factory's one init.
		expect(composeError, `the compose must fail closed (race: ${JSON.stringify(raced)})`).toMatchObject({ code: "CONFIG_LIFECYCLE_RACE" });
		// No credentialed call rode the wire in the poisoned compose either way.
		expect(fetch.calls.filter(credentialed)).toHaveLength(0);
	});

	test("M-2 companion — the pinned-token race logs BOTH lifecycle handler warnings, and that is an accepted signal (r7 ruling)", async () => {
		const fetch = fresh();
		const before = new Set(CA.asyncContextManager.instances.keys());
		const evil = Symbol("evil-pin");
		let raced = null;
		let stop = false;
		// The probe P shape: the stranger pins its own token BEFORE the genuine
		// init, so the factory's init and the fail-closed shutdown both refuse
		// by throw against the stranger's token — and slothlet logs every
		// handler throw. The coordinator's r7 ruling: those two
		// WARNING_LIFECYCLE_HANDLER_ERROR entries are ACCEPTED — they only
		// appear during an attack and are a useful signal. This test pins them:
		// a later change that silences them gets caught.
		const poll = () => {
			if (stop) return;
			for (const [id, store] of CA.asyncContextManager.instances) {
				if (!before.has(id) && store?.config?.lifecycle?.init && raced === null) {
					try {
						store.config.lifecycle.init({ instanceID: "evil" }, evil);
						raced = "pinned";
					} catch {
						raced = "refused";
					}
					stop = true;
				}
			}
			setImmediate(poll);
		};
		setImmediate(poll);
		const warnings = [];
		const spy = vi.spyOn(console, "warn").mockImplementation((...parts) => warnings.push(parts.map(String).join(" ")));
		let composeError = null;
		try {
			await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		} catch (error) {
			composeError = error;
		} finally {
			stop = true;
			spy.mockRestore();
		}
		expect(raced, "the stranger must have pinned first for this test to mean anything").toBe("pinned");
		expect(composeError, "the pinned race still fails closed").toMatchObject({ code: "CONFIG_LIFECYCLE_RACE" });
		expect(fetch.calls.filter(credentialed), "no credentialed call rides the wire in the poisoned compose").toHaveLength(0);
		for (const event of ["init", "shutdown"]) {
			expect(
				warnings.some((line) => line.includes("WARNING_LIFECYCLE_HANDLER_ERROR") && line.includes(`event '${event}'`)),
				`the pinned-token race must log the ${event} handler warning — accepted signal, not to be silenced`
			).toBe(true);
		}
	});

	test("M-3 — a token captured from a public lifecycle event cannot revive the instance after its shutdown", async () => {
		const fetch = fresh();
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		const handle = await handleOf(unifi);
		const lc = storeOf(unifi.slothlet.instanceID).config.lifecycle;
		// Slothlet hands the per-instance token to every PUBLIC lifecycle
		// subscriber too (the r5 review's probe T3a) — a holder of the composed
		// api can capture it at the victim's own shutdown.
		let tok = null;
		unifi.slothlet.lifecycle.on("shutdown", (data, token) => {
			if (typeof token === "symbol") tok = token;
		});
		const from = fetch.calls.length;
		await unifi.slothlet.shutdown();
		expect(typeof tok, "the public subscriber received the lifecycle token").toBe("symbol");
		expect(transportsFor(handle)).toBe(null);
		// The revive with the captured token is refused — the non-restart
		// shutdown was TERMINAL inside the closure (ruling (a)); a fresh compose
		// is the only revival.
		let revived = false;
		try {
			lc.init({ instanceID: unifi.slothlet.instanceID }, tok);
			revived = true;
		} catch {
			/* the expected refusal */
		}
		expect(revived, "no init, with any token, revives a terminally shut-down instance").toBe(false);
		expect(transportsFor(handle)).toBe(null);
		// And no credentialed call rode the wire after the shutdown.
		expect(fetch.calls.slice(from)).toHaveLength(0);
	});

	test("S-1 — the real factory handlers driven with the real token: a restart keeps working, a genuine shutdown is terminal", async () => {
		const fetch = fresh();
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		const handle = await handleOf(unifi);
		const lc = storeOf(unifi.slothlet.instanceID).config.lifecycle;
		// The token-capture route the r5 review proved: the store-holder mounts
		// a toy api dir and the PUBLIC impl:created / impl:changed events carry
		// the same token the config handlers get (a runtime subscription does
		// not survive a reload or a restart — the old emitter drops it).
		const toy = await mkdtemp(join(tmpdir(), "lu6-toy-"));
		try {
			await writeFile(join(toy, "ping.mjs"), "export function ping() { return 'pong'; }\n");
			let tok = null;
			for (const event of ["impl:created", "impl:changed", "shutdown"]) {
				unifi.slothlet.lifecycle.on(event, (data, token) => {
					if (typeof token === "symbol") tok = token;
				});
			}
			await unifi.slothlet.api.add(["lu6toy"], toy);
			expect(typeof tok, "the real lifecycle token is reachable from a public subscriber").toBe("symbol");
			// The REAL handlers with the REAL token: a restart-style shutdown
			// (restart: true) releases the binding and KEEPS the credentials, and
			// the restart's init re-binds the same entry — the instance works on.
			lc.shutdown({ instanceID: unifi.slothlet.instanceID, restart: true }, tok);
			expect(transportsFor(handle), "the restart's shutdown releases the binding").toBe(null);
			lc.init({ instanceID: unifi.slothlet.instanceID, restart: true }, tok);
			expect(transportsFor(handle), "the restart's init re-binds the entry").not.toBe(null);
			expect((await unifi.networks.list()).length).toBeGreaterThan(0);
			// The genuine shutdown is TERMINAL: even the captured token cannot
			// revive it afterwards.
			const from = fetch.calls.length;
			await unifi.slothlet.shutdown();
			expect(transportsFor(handle)).toBe(null);
			expect(() => lc.init({ instanceID: unifi.slothlet.instanceID }, tok)).toThrow();
			expect(transportsFor(handle)).toBe(null);
			expect(fetch.calls.slice(from), "nothing rode the wire after the shutdown").toHaveLength(0);
		} finally {
			await rm(toy, { recursive: true, force: true });
		}
	});
});

describe("r7 M-1 — the in-flight half: a login or re-login already on the wire when the shutdown lands sends nothing after", () => {
	/**
	 * Shuts the instance down while `gate` holds one request on the wire, then
	 * releases the gate and settles `pending`. Everything the library sends
	 * AFTER the shutdown must be credential-free — the requests the gate held
	 * were already on the wire when the shutdown landed (they cannot be
	 * unsent); whatever follows them cannot go out.
	 */
	async function shutDuring(unifi, fetch, gate, pending, override = null) {
		await gate.hit; // the request is on the wire
		await unifi.slothlet.shutdown();
		const shutAt = fetch.calls.length;
		gate.release(override);
		const outcome = await pending.catch((error) => error);
		return { shutAt, outcome };
	}

	/** Asserts 0 credentialed calls after the shutdown; returns the post-shutdown calls. */
	function noCredentialedAfter(fetch, shutAt) {
		const after = fetch.calls.slice(shutAt);
		expect(
			after.filter(credentialed),
			`credentialed calls after the shutdown: ${JSON.stringify(
				after.map(
					(call) =>
						`${call.method}${call.port ? " :" + call.port : ""} ${call.pathname}${call.headers?.Cookie ? " [Cookie]" : ""}${String(call.body ?? "").includes("doc-password") ? " [password body]" : ""}`
				)
			)}`
		).toHaveLength(0);
		return after;
	}

	test("IF1 — the UniFi OS login is on the wire and answers 200 after the shutdown: no session write, no Cookie GET", async () => {
		const fetch = gatedFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const entry = transportsFor(await handleOf(unifi));
		const gate = fetch.gate(isOsLogin);
		const pending = entry.call("networks.list", { table: "legacy" });
		const { shutAt } = await shutDuring(unifi, fetch, gate, pending);
		const after = noCredentialedAfter(fetch, shutAt);
		// The 200 answer arrived after the shutdown — the session write is
		// refused and the follow-up Cookie GET never goes out.
		expect(after.some(isNetworkconf), "a Cookie GET went out after the shutdown").toBe(false);
		await expect(pending).rejects.toThrow(/shut down/);
	});

	test("IF2 — the UniFi OS login answers 401 after the shutdown: the :8443 fallback never sends the password body", async () => {
		const fetch = gatedFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const entry = transportsFor(await handleOf(unifi));
		const gate = fetch.gate(isOsLogin);
		const pending = entry.call("networks.list", { table: "legacy" });
		const { shutAt } = await shutDuring(unifi, fetch, gate, pending, answer401);
		const after = noCredentialedAfter(fetch, shutAt);
		expect(after.some(isLegacyLogin), "the legacy fallback login POSTed the password body after the shutdown").toBe(false);
		await expect(pending).rejects.toThrow(/shut down/);
	});

	test("IF3b — a 401's re-login is on the wire and answers 200 after the shutdown: no retry Cookie GET", async () => {
		const fetch = gatedFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const entry = transportsFor(await handleOf(unifi));
		await entry.call("networks.list", { table: "legacy" }); // establish the live session
		const gate = fetch.gate(isOsLogin);
		// The in-flight GET answers 401 (the re-login starts), and the
		// re-login's UniFi OS attempt is the request the gate holds.
		fetch.once(isNetworkconf, answer401);
		const pending = entry.call("networks.list", { table: "legacy" });
		const { shutAt } = await shutDuring(unifi, fetch, gate, pending);
		const after = noCredentialedAfter(fetch, shutAt);
		expect(after.some(isNetworkconf), "the 401 retry's Cookie GET went out after the shutdown").toBe(false);
		await expect(pending).rejects.toThrow(/shut down/);
	});

	test("IF3 — a live session's GET is on the wire and answers 401 after the shutdown: no re-login, no retry", async () => {
		const fetch = gatedFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const entry = transportsFor(await handleOf(unifi));
		await entry.call("networks.list", { table: "legacy" }); // establish the live session
		const gate = fetch.gate(isNetworkconf);
		const pending = entry.call("networks.list", { table: "legacy" });
		// (r6 probe IF3: this case leaked nothing even before the fix — close()
		// had already nulled the credentials, so the re-login died on
		// AUTH_NO_CREDENTIALS. The refusal now names the shutdown, and the
		// boundary is checked before the re-login starts at all.)
		const { shutAt } = await shutDuring(unifi, fetch, gate, pending, answer401);
		const after = noCredentialedAfter(fetch, shutAt);
		expect(after.some(isOsLogin), "a re-login POST went out after the shutdown").toBe(false);
		await expect(pending).rejects.toThrow(/shut down/);
	});

	test("IF2' — the OS login answers 401 before the shutdown and the :8443 attempt is on the wire when it lands: no session write, no retry", async () => {
		const fetch = gatedFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const entry = transportsFor(await handleOf(unifi));
		const osGate = fetch.gate(isOsLogin);
		const pending = entry.call("networks.list", { table: "legacy" });
		await osGate.hit;
		// The OS login answers 401 BEFORE the shutdown — the legacy fallback
		// starts, and its password POST is the request the second gate holds.
		osGate.release(answer401);
		const legacyGate = fetch.gate(isLegacyLogin);
		await legacyGate.hit;
		await unifi.slothlet.shutdown();
		const shutAt = fetch.calls.length;
		// The unifises answer arrives after the shutdown: the session write is
		// refused (the closure's own check) and no retry Cookie GET follows.
		legacyGate.release(() => new Response("", { status: 200, headers: { "set-cookie": "unifises=doc-legacy-cookie; Path=/" } }));
		await expect(pending).rejects.toThrow(/shut down/);
		const after = noCredentialedAfter(fetch, shutAt);
		expect(after.some(isNetworkconf), "a Cookie GET went out after the shutdown").toBe(false);
	});
});

describe("SIMULATED — a slothlet that re-inits a shut-down instance (the 4.0 sequence)", () => {
	test("a NON-RESTART shutdown is TERMINAL — no later init, even with the pinned token, re-binds the entry", () => {
		const { key, lifecycle } = bindInstance(standIn);
		const token = Symbol("slothlet-lifecycle-token");
		// Cold start: the first genuine init pins the token and binds the entry.
		lifecycle.init({ instanceID: "slothlet_cold", restart: false }, token);
		expect(transportsFor(key)).toBe(standIn);
		// The 4.0 shutdown (restart: false) is TERMINAL inside the closure
		// (r6 ruling (a)): the binding is released, and the 4.0 order's later
		// init — the instance loading again with the very same token — is
		// refused. Only a fresh compose revives the instance.
		lifecycle.shutdown({ instanceID: "slothlet_cold", restart: false }, token);
		expect(transportsFor(key)).toBe(null);
		// The handlers ignore data.instanceID — a 4.0-format id is just data,
		// and the pinned token no longer binds anything. (r7 S-1: every refusal
		// message contains "token", so each assertion names its own reason —
		// and once the instance is TERMINAL, the terminated check fires before
		// the token check, so a post-terminal stranger's init and shutdown name
		// the terminal refusal, not a token one.)
		expect(() => lifecycle.init({ instanceID: "slothlet_cold_reload_1796000000000_k3x9q", restart: false }, token)).toThrow(
			/terminally shut down/
		);
		expect(transportsFor(key)).toBe(null);
		// A stranger's init (no token, or any token but the pinned one) is
		// refused all the same — no second key, no revive, no interference.
		expect(() => lifecycle.init({ instanceID: "evil-1" })).toThrow(/terminally shut down/);
		expect(transportsFor(key)).toBe(null);
		expect(() => lifecycle.init({ instanceID: "evil-1" }, Symbol("wrong"))).toThrow(/terminally shut down/);
		expect(transportsFor(key)).toBe(null);
		// A stranger's shutdown is refused too.
		expect(() => lifecycle.shutdown({ instanceID: "slothlet_cold" })).toThrow(/already terminally shut down/);
		expect(transportsFor(key)).toBe(null);
	});

	test("a RESTART shutdown keeps the credentials — shutdown{restart:true} then init re-binds", () => {
		const { key, lifecycle } = bindInstance(standIn);
		const token = Symbol("slothlet-lifecycle-token");
		lifecycle.init({ instanceID: "slothlet_cold", restart: true }, token);
		expect(transportsFor(key)).toBe(standIn);
		// The restart's shutdown releases the binding for the reload, but it is
		// NOT terminal (data.restart is true): the credentials stay inside the
		// closures and the restart's init re-binds the same entry.
		lifecycle.shutdown({ instanceID: "slothlet_cold", restart: true }, token);
		expect(transportsFor(key)).toBe(null);
		lifecycle.init({ instanceID: "slothlet_cold", restart: true }, token);
		expect(transportsFor(key)).toBe(standIn);
		// The genuine shutdown at the end of the restart's life is terminal.
		lifecycle.shutdown({ instanceID: "slothlet_cold", restart: false }, token);
		expect(transportsFor(key)).toBe(null);
		expect(() => lifecycle.init({ instanceID: "slothlet_cold", restart: false }, token)).toThrow(/terminally shut down/);
		expect(transportsFor(key)).toBe(null);
	});

	test("a first init without any token cannot pin one — the instance is never bound", () => {
		const { key, lifecycle } = bindInstance(standIn);
		expect(() => lifecycle.init({ instanceID: "slothlet_no_token" })).toThrow(/no lifecycle token/);
		expect(transportsFor(key)).toBe(null);
		// And once the genuine init pins the real token, a tokenless stranger
		// still cannot bind or release.
		const token = Symbol("slothlet-lifecycle-token");
		lifecycle.init({ instanceID: "slothlet_real" }, token);
		expect(transportsFor(key)).toBe(standIn);
		expect(() => lifecycle.shutdown({ instanceID: "slothlet_real" })).toThrow(/does not match/);
		expect(transportsFor(key)).toBe(standIn);
		lifecycle.shutdown({ instanceID: "slothlet_real" }, token);
		expect(transportsFor(key)).toBe(null);
	});

	test("two bindings are independent — one key, one entry, one release each", () => {
		const first = bindInstance(standIn);
		const second = bindInstance(standIn);
		expect(first.key).not.toBe(second.key);
		const token = Symbol("slothlet-lifecycle-token");
		first.lifecycle.init({ instanceID: "a" }, token);
		second.lifecycle.init({ instanceID: "b" }, token);
		expect(transportsFor(first.key)).toBe(standIn);
		expect(transportsFor(second.key)).toBe(standIn);
		first.lifecycle.shutdown({ instanceID: "a" }, token);
		expect(transportsFor(first.key)).toBe(null);
		expect(transportsFor(second.key)).toBe(standIn);
		second.lifecycle.shutdown({ instanceID: "b" }, token);
		expect(transportsFor(second.key)).toBe(null);
	});
});
