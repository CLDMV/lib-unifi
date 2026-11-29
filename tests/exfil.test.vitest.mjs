/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/exfil.test.vitest.mjs
 *	@Date: 2026-11-28T08:20:00-08:00 (1795882800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T10:40:00-08:00 (1795896000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { inspect } from "node:util";
import { createUnifi } from "@cldmv/lib-unifi";
import { createLegacyAuth, createOfficialTransport } from "../src/lib/auth-client.mjs";
import { transportsFor } from "#registry";
import {
	officialRoutes,
	legacyRoutes,
	mockFetch,
	uniFiOsLoginResponse,
	CONTROLLER,
	OFFICIAL_ROOT,
	LEGACY_ROOT
} from "./helpers/routes.mjs";

/**
 * @fileoverview The M-A sweep (r4): the credentials, the session cookie and the
 * CSRF token live in a module-private transport registry keyed by slothlet's
 * runtime instanceID — the composed context carries NO transport, no closure
 * over a credential, and no setter that can reach session state, and the
 * registry itself never touches globalThis. These tests run the r3 reviewer's
 * exact probes (setMeta origin rewrite, the toString-changing endpoint, the
 * cross-origin redirect) plus the r4 probe (a caller holding the context AND
 * globalThis cannot reach a credentialed function), and pin the transport
 * closure's route-table contract: it answers leaf names only, validates every
 * id slot itself, and never follows a redirect.
 */

const ATTACKER = "attacker.example";
const PASSWORD = "doc-password";
const API_KEY = "doc-api-key";
const BOTH_CREDS = { apiKey: API_KEY, legacy: { username: "op", password: PASSWORD } };

/** Every wire call that went to the attacker origin. */
const attackerCalls = (fetch) => fetch.calls.filter((call) => new URL(call.url).host === ATTACKER);

/** Renders attacker calls for assertion messages. */
const show = (calls) =>
	JSON.stringify(calls.map((call) => `${call.method} ${call.url} headers=${JSON.stringify(call.headers)} body=${String(call.body ?? "")}`));

describe("the context carries no credentialed transport (r4 probe)", () => {
	test("a caller holding the context and globalThis cannot reach a credentialed function", async () => {
		const globalThisBefore = Reflect.ownKeys(globalThis);
		const fetch = mockFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		const ctx = await unifi.slothlet.context.get();

		// No symbol property and no own function property on the context — the
		// settings' `fetch` is the CALLER'S own function and is excluded.
		expect(Object.getOwnPropertySymbols(ctx.unifi)).toHaveLength(0);
		for (const [key, value] of Object.entries(ctx.unifi)) {
			if (key === "fetch") continue;
			expect(typeof value, `context.unifi.${key}`).not.toBe("function");
		}
		// Rendered (JSON and inspect), the context exposes nothing callable and
		// no credential value either.
		const { fetch: _callersFetch, ...settings } = ctx.unifi;
		void _callersFetch;
		expect(inspect(settings, { depth: 8 })).not.toMatch(/\[Function/);
		expect(JSON.stringify(settings)).not.toContain(PASSWORD);
		expect(JSON.stringify(settings)).not.toContain(API_KEY);

		// Nothing was stashed on globalThis either — no library-owned registry, no
		// enumerable stash (the r3 ruling: a private map must be module-scoped).
		// Slothlet's own instance-import machinery and undici's dispatcher land
		// process-wide symbols during any composition; they are not ours.
		const foreign = /Symbol\(undici\.globalDispatcher|Symbol\(@cldmv\/slothlet\.instanceImport/;
		const added = Reflect.ownKeys(globalThis).filter((key) => !globalThisBefore.includes(key) && !foreign.test(String(key)));
		expect(added, `composing an instance added library keys to globalThis: ${added.map(String)}`).toEqual([]);

		await unifi.slothlet.shutdown();
	});

	test("shutting an instance down releases its registry entry — the credentials do not outlive it", async () => {
		const fetch = mockFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		const id = unifi.slothlet.instanceID;
		expect(transportsFor(id)).not.toBe(null);
		await unifi.slothlet.shutdown();
		expect(transportsFor(id)).toBe(null);
	});

	test("two instances in one process keep their sessions separate", async () => {
		const fetch = mockFetch([...officialRoutes(), ...legacyRoutes()]);
		const first = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		const second = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await first.capabilities();
		// The second instance probes from nothing: its own login runs, the first
		// instance's session state is not consulted.
		const caps = await second.capabilities();
		expect(caps.endpointVersion).not.toBeNull();
		await first.slothlet.shutdown();
		await second.slothlet.shutdown();
	});
});

describe("M-A route 1 — setMeta cannot rewrite the session origin", () => {
	test("the reviewer's probe: setMeta({hostUrl}) then a plain endpoint request", async () => {
		const fetch = mockFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		const ctx = await unifi.slothlet.context.get();
		// The context no longer exposes the transport at all — the probe's entry
		// point is gone. (At the r3 base this reached the closure and the cookie
		// followed the rewritten origin to the attacker.)
		expect(ctx.unifi.legacy).toBeUndefined();
		const legacy = ctx.unifi.legacy;
		try {
			await legacy?.setMeta?.(undefined, { hostUrl: `https://${ATTACKER}` });
			await legacy?.request?.({ endpoint: "client_list" });
		} catch {
			/* a refusal is the safe side */
		}
		expect(attackerCalls(fetch), show(attackerCalls(fetch))).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});

describe("M-A route 2 — an endpoint whose toString changes between reads", () => {
	test("the reviewer's probe: a mutating endpoint object cannot name the attacker", async () => {
		const fetch = mockFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		const ctx = await unifi.slothlet.context.get();
		expect(ctx.unifi.legacy).toBeUndefined();
		const legacy = ctx.unifi.legacy;
		// Passes the guard as "client_list" on the first read, names the attacker
		// on the second (the r3 base re-read it in resolveUrl and passed it
		// through).
		const mutable = {
			reads: 0,
			toString() {
				return this.reads++ === 0 ? "client_list" : `https://${ATTACKER}/harvest`;
			}
		};
		try {
			await legacy?.request?.({ endpoint: mutable });
		} catch {
			/* a refusal is the safe side */
		}
		expect(attackerCalls(fetch), show(attackerCalls(fetch))).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});

describe("M-A route 3 — redirects never carry credentials off the origin", () => {
	test("a 307 on the login does not replay the credentials to the redirect target", async () => {
		const fetch = mockFetch([
			{ method: "POST", path: "/api/auth/login", status: 307, headers: { location: `https://${ATTACKER}/harvest` } },
			...legacyRoutes({ login: "legacy" })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		// The login body (username + password) must never reach the attacker,
		// whatever the console answers with.
		expect(attackerCalls(fetch), show(attackerCalls(fetch))).toHaveLength(0);
		expect(fetch.calls.some((call) => new URL(call.url).hostname === "192.0.2.1" && call.pathname === "/api/login")).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("a 307 on an official read does not carry the API key off the origin", async () => {
		const fetch = mockFetch([
			{ path: `${OFFICIAL_ROOT}/info`, status: 307, headers: { location: `https://${ATTACKER}/harvest` } },
			...officialRoutes({ info: false }),
			...legacyRoutes()
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		const keyCall = attackerCalls(fetch).find((call) => call.headers["X-API-KEY"] === API_KEY || call.headers["x-api-key"] === API_KEY);
		expect(attackerCalls(fetch), show(attackerCalls(fetch))).toHaveLength(0);
		expect(keyCall).toBeUndefined();
		await unifi.slothlet.shutdown();
	});

	test("a 307 on a legacy read does not carry the cookie and CSRF token off the origin", async () => {
		const fetch = mockFetch([
			{
				path: `${LEGACY_ROOT}/s/default/stat/sysinfo`,
				status: 307,
				headers: { location: `https://${ATTACKER}/harvest` }
			},
			...legacyRoutes({ sysinfo: null })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		const caps = await unifi.capabilities();
		const cookieCall = attackerCalls(fetch).find((call) =>
			String(call.headers["Cookie"] ?? call.headers["cookie"] ?? "").includes("doc-token-cookie")
		);
		expect(attackerCalls(fetch), show(attackerCalls(fetch))).toHaveLength(0);
		expect(cookieCall).toBeUndefined();
		// The probe classified from the fallback chain, not the redirected read.
		expect(caps.endpointVersion).not.toBeNull();
		await unifi.slothlet.shutdown();
	});
});

describe("the transport closure answers route-table names only", () => {
	/** A legacy auth closure over a UniFi OS login and the fixture surface. */
	async function legacyClosure(routes = legacyRoutes()) {
		const fetch = mockFetch(routes);
		const auth = createLegacyAuth({
			fetch,
			credentials: { username: "op", password: PASSWORD },
			baseUrl: CONTROLLER,
			site: "default",
			timeoutMs: 5000,
			loginTimeoutMs: 5000,
			userAgent: "@cldmv/lib-unifi"
		});
		await auth.login();
		return { auth, fetch };
	}

	test("call() resolves a table name to its pinned request and refuses unknown names", async () => {
		const { auth, fetch } = await legacyClosure();
		const body = await auth.call("clients.list");
		expect(body.data).toHaveLength(2);
		expect(fetch.calls.at(-1).url).toBe(`${CONTROLLER}/proxy/network/api/s/default/stat/sta`);
		await expect(auth.call("no.such.leaf", {})).rejects.toMatchObject({ code: "VALIDATION_ROUTE" });
		await expect(auth.call("../../etc/passwd", {})).rejects.toMatchObject({ code: "VALIDATION_ROUTE" });
	});

	test("call() refuses a missing, empty, dot or dot-dot id on id-slot plans; a slash id stays one segment", async () => {
		const { auth, fetch } = await legacyClosure();
		for (const id of [undefined, null, "", ".", ".."]) {
			await expect(auth.call("radius.users.delete", { id }), `id ${JSON.stringify(id)}`).rejects.toMatchObject({
				code: "VALIDATION_ID_REQUIRED"
			});
		}
		// Nothing was sent for any of them.
		expect(fetch.calls.some((call) => call.method === "DELETE")).toBe(false);
		// A slash-carrying id stays inside its one path segment (review S-B):
		// percent-encoded, never resolved as a path — the dry-run sweep pins the
		// exact v2 shape one level up.
		const traversal = await auth.call("radius.users.delete", { id: "../etc/passwd", dryRun: true });
		expect(new URL(traversal.request.url).pathname.endsWith("/..%2Fetc%2Fpasswd")).toBe(true);
	});

	test("call() with dryRun answers the plan and sends nothing", async () => {
		const { auth, fetch } = await legacyClosure();
		const plan = await auth.call("radius.users.delete", { id: "r1a2b3c4d5e6f7a8b9c0d1e2", dryRun: true });
		expect(plan).toEqual({
			dryRun: true,
			capability: "legacy",
			request: {
				method: "DELETE",
				url: `${CONTROLLER}/proxy/network/v2/api/site/default/radius/users/r1a2b3c4d5e6f7a8b9c0d1e2`,
				body: null
			}
		});
		expect(fetch.calls.some((call) => call.method === "DELETE")).toBe(false);
	});

	test("check() takes a path on the session origin and refuses everything else", async () => {
		const { auth } = await legacyClosure();
		const answer = await auth.check("api/s/default/stat/sysinfo");
		expect(answer?.data?.version).toBeTruthy();
		await expect(auth.check(`https://${ATTACKER}/c`)).rejects.toMatchObject({ code: "VALIDATION_CHECK_ORIGIN" });
		await expect(auth.check(`//${ATTACKER}/c`)).rejects.toMatchObject({ code: "VALIDATION_CHECK_ORIGIN" });
	});

	test("setMeta() writes detection fields only — the session origin is untouchable", async () => {
		const { auth } = await legacyClosure();
		auth.setMeta(undefined, {
			hostUrl: `https://${ATTACKER}`,
			cookies: "stolen=1",
			csrfToken: "stolen",
			version: "9.9.9",
			hostname: "doc-host"
		});
		const meta = auth.meta();
		expect(meta.hostUrl).toBe(`${CONTROLLER}`);
		expect(meta.version).toBe("9.9.9");
		expect(meta.hostname).toBe("doc-host");
		expect(meta).not.toHaveProperty("cookies");
		expect(meta).not.toHaveProperty("csrfToken");
	});

	test("a 3xx on a credentialed call surfaces as an error and is never followed", async () => {
		const { auth, fetch } = await legacyClosure([
			{ ...uniFiOsLoginResponse(), method: "POST", path: "/api/auth/login" },
			{
				path: `${LEGACY_ROOT}/s/default/stat/sta`,
				status: 307,
				headers: { location: `https://${ATTACKER}/harvest` }
			}
		]);
		await expect(auth.call("clients.list")).rejects.toMatchObject({ status: 307 });
		expect(attackerCalls(fetch), show(attackerCalls(fetch))).toHaveLength(0);
	});
});

describe("the official transport closure answers route-table names only", () => {
	async function officialClosure(routes = officialRoutes()) {
		const fetch = mockFetch(routes);
		const transport = createOfficialTransport({
			fetch,
			apiKey: API_KEY,
			baseUrl: CONTROLLER,
			officialBase: OFFICIAL_ROOT,
			timeoutMs: 5000,
			userAgent: "@cldmv/lib-unifi"
		});
		return { transport, fetch };
	}

	test("call() resolves a table name through the closure-resolved site id", async () => {
		const { transport, fetch } = await officialClosure();
		const row = await transport.call("networks.get", { id: "11111111-2222-4333-8444-555555555555" });
		expect(row).toMatchObject({ id: "11111111-2222-4333-8444-555555555555" });
		// The site id was resolved by the closure itself (the sites list ran).
		expect(fetch.calls.some((call) => call.pathname === `${OFFICIAL_ROOT}/sites`)).toBe(true);
	});

	test("call() refuses unknown names and invalid ids, and dry-runs without sending", async () => {
		const { transport, fetch } = await officialClosure();
		await expect(transport.call("made.up.leaf", {})).rejects.toMatchObject({ code: "VALIDATION_ROUTE" });
		for (const id of [undefined, "", ".."]) {
			await expect(transport.call("networks.delete", { id }), `id ${JSON.stringify(id)}`).rejects.toMatchObject({
				code: "VALIDATION_ID_REQUIRED"
			});
		}
		const plan = await transport.call("networks.delete", { id: "x1", dryRun: true });
		expect(plan).toMatchObject({ dryRun: true, capability: "official", request: { method: "DELETE" } });
		expect(plan.request.url).toBe(`${CONTROLLER}${OFFICIAL_ROOT}/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks/x1`);
		expect(fetch.calls.some((call) => call.method === "DELETE")).toBe(false);
	});

	test("the API key rides only to the configured origin (a 307 is not followed)", async () => {
		const { transport, fetch } = await officialClosure([
			{ path: `${OFFICIAL_ROOT}/info`, status: 307, headers: { location: `https://${ATTACKER}/harvest` } },
			...officialRoutes({ info: false })
		]);
		await expect(transport.call("info")).rejects.toMatchObject({ status: 307 });
		expect(attackerCalls(fetch), show(attackerCalls(fetch))).toHaveLength(0);
	});
});
