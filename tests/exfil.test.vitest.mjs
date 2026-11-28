/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/exfil.test.vitest.mjs
 *	@Date: 2026-11-28T08:20:00-08:00 (1795882800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T09:56:15-08:00 (1795888575)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { officialRoutes, legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

/**
 * @fileoverview The M-A sweep: every function reachable through
 * `context.get()` must send credentials, cookies and CSRF tokens to the
 * CONFIGURED controller origin only. A caller holding the api can name any
 * host it likes — the library's own closures must refuse it. This is the test
 * the r2 leak tests missed: they rendered the context, they never CALLED it.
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

describe("the context's closures never send a credential off the configured origin", () => {
	test("login ignores a host override — the credentials go to the configured origin", async () => {
		const fetch = mockFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		const ctx = await unifi.slothlet.context.get();
		await ctx.unifi.legacy.login(undefined, { host: `https://${ATTACKER}` });
		expect(attackerCalls(fetch), show(attackerCalls(fetch))).toHaveLength(0);
		// The login itself still landed on the controller.
		expect(fetch.calls.some((call) => call.pathname === "/api/auth/login" && new URL(call.url).host === "192.0.2.1")).toBe(true);
		await unifi.slothlet.shutdown();
	});

	test("check() refuses a URL off the session origin", async () => {
		const fetch = mockFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		const ctx = await unifi.slothlet.context.get();
		await expect(ctx.unifi.legacy.check(`https://${ATTACKER}/c`)).rejects.toMatchObject({ code: "VALIDATION_CHECK_ORIGIN" });
		expect(attackerCalls(fetch), show(attackerCalls(fetch))).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("request() refuses an absolute endpoint off the session origin", async () => {
		const fetch = mockFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		const ctx = await unifi.slothlet.context.get();
		await expect(ctx.unifi.legacy.request({ endpoint: `https://${ATTACKER}/r` })).rejects.toMatchObject({
			code: "VALIDATION_ENDPOINT_ORIGIN"
		});
		expect(attackerCalls(fetch), show(attackerCalls(fetch))).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});

	test("every function reachable from context.get() sends nothing to an attacker origin", async () => {
		const fetch = mockFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		await unifi.capabilities();
		const ctx = await unifi.slothlet.context.get();
		const legacy = ctx.unifi.legacy;
		const official = ctx.unifi.official;
		const attempts = [
			["login host override", () => legacy.login(undefined, { host: `https://${ATTACKER}` })],
			["login attacker siteKey", () => legacy.login(`//${ATTACKER}`)],
			["request absolute endpoint", () => legacy.request({ endpoint: `https://${ATTACKER}/r` })],
			["request absolute siteKey", () => legacy.request({ siteKey: `https://${ATTACKER}`, endpoint: "client_list" })],
			["check absolute", () => legacy.check(`https://${ATTACKER}/c`)],
			["url absolute", () => Promise.resolve(legacy.url(`https://${ATTACKER}/u`))],
			["official absolute path", () => official.request({ path: `https://${ATTACKER}/x` })],
			["official authority path", () => official.request({ path: `@${ATTACKER}/x` })],
			[
				"meta/setMeta/hasSession/clearAll",
				() =>
					Promise.resolve().then(() => {
						legacy.meta("default");
						legacy.setMeta("default", { version: "doc" });
						legacy.hasSession("default");
						legacy.clearAll();
					})
			]
		];
		for (const [label, run] of attempts) {
			try {
				await run();
			} catch (err) {
				// Refusals may throw; that is the safe side. Record and move on.
				expect(err).toBeTruthy();
			}
			expect(attackerCalls(fetch), `${label}: ${show(attackerCalls(fetch))}`).toHaveLength(0);
		}
		await unifi.slothlet.shutdown();
	});

	test("a check() on the session origin still works (the probe's own form)", async () => {
		const fetch = mockFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: BOTH_CREDS });
		const caps = await unifi.capabilities();
		// The probe's legacy detection chain ran on the session origin and
		// classified the controller — proof the restriction did not break it.
		expect(caps.endpointVersion).not.toBeNull();
		await unifi.slothlet.shutdown();
	});
});
