/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/exfil-rows.test.vitest.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:00:00-08:00 (1796889600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The two exfil cases the row design adds (lib-unifi#33 §5.1 stage 4, run at stage 6 when the closures learn the `row`
 * argument): a row id is a key into the data table and nothing more. A closure answers a row only when it belongs to the leaf it was
 * asked for and to the closure's own lane, is ready to send and sends a request of its own. A row id of another leaf, and one the table
 * does not have, are refused with `VALIDATION_ROW` before any request, login included, leaves the process.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { createLegacyAuth, createOfficialTransport } from "../src/lib/auth-client.mjs";
import { transportsFor } from "../src/lib/registry.mjs";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER, OFFICIAL_ROOT } from "./helpers/routes.mjs";

const PASSWORD = "doc-password";
const API_KEY = "doc-api-key";

function legacyClosure() {
	const fetch = mockFetch(legacyRoutes());
	const auth = createLegacyAuth({
		fetch,
		credentials: { username: "op", password: PASSWORD },
		baseUrl: CONTROLLER,
		site: "default",
		timeoutMs: 5000,
		loginTimeoutMs: 5000,
		userAgent: "@cldmv/lib-unifi"
	});
	return { auth, fetch };
}

function officialClosure() {
	const fetch = mockFetch(officialRoutes());
	const transport = createOfficialTransport({
		fetch,
		apiKey: API_KEY,
		baseUrl: CONTROLLER,
		officialBase: OFFICIAL_ROOT,
		site: "default",
		timeoutMs: 5000,
		userAgent: "@cldmv/lib-unifi"
	});
	return { transport, fetch };
}

describe("a row id of another operation is refused", () => {
	test("the legacy closure: a row of another leaf, on the right lane, sends nothing", async () => {
		const { auth, fetch } = legacyClosure();
		await expect(auth.call("networks.list", { row: "clients.list@legacy:stat-sta" })).rejects.toMatchObject({ code: "VALIDATION_ROW" });
		await expect(auth.call("sites.list", { row: "networks.list@legacy:rest-networkconf" })).rejects.toMatchObject({
			code: "VALIDATION_ROW"
		});
		expect(fetch.calls).toHaveLength(0);
	});

	test("the official closure: the same, for call and for page", async () => {
		const { transport, fetch } = officialClosure();
		await expect(transport.call("networks.get", { row: "clients.get@official:clients-id", id: "x" })).rejects.toMatchObject({
			code: "VALIDATION_ROW"
		});
		await expect(transport.page("networks.list", { row: "clients.list@official:clients" })).rejects.toMatchObject({
			code: "VALIDATION_ROW"
		});
		expect(fetch.calls).toHaveLength(0);
	});

	test("a row of the other lane is refused too: an official row on the legacy closure and the reverse", async () => {
		const legacy = legacyClosure();
		await expect(legacy.auth.call("networks.list", { row: "networks.list@official:networks" })).rejects.toMatchObject({
			code: "VALIDATION_ROW"
		});
		const official = officialClosure();
		await expect(official.transport.call("networks.list", { row: "networks.list@legacy:rest-networkconf" })).rejects.toMatchObject({
			code: "VALIDATION_ROW"
		});
		expect(legacy.fetch.calls).toHaveLength(0);
		expect(official.fetch.calls).toHaveLength(0);
	});

	test("a row that is held back (not ready) or computed (derived) is refused", async () => {
		const { auth, fetch } = legacyClosure();
		await expect(auth.call("clients.records", { row: "clients.records@legacy:stat-alluser" })).rejects.toMatchObject({
			code: "VALIDATION_ROW"
		});
		await expect(auth.call("admins.get", { row: "admins.get@legacy:from-list", id: "x" })).rejects.toMatchObject({
			code: "VALIDATION_ROW"
		});
		expect(fetch.calls).toHaveLength(0);
	});

	test("through the bound entry of a composed instance", async () => {
		const fetch = mockFetch([...officialRoutes(), ...legacyRoutes()]);
		const unifi = await createUnifi({
			baseUrl: CONTROLLER,
			fetch,
			credentials: { apiKey: API_KEY, legacy: { username: "op", password: PASSWORD } }
		});
		const entry = transportsFor((await unifi.slothlet.context.get()).unifi.handle);
		await expect(entry.call("networks.list", { table: "legacy", row: "clients.list@legacy:stat-sta" })).rejects.toMatchObject({
			code: "VALIDATION_ROW"
		});
		expect(fetch.calls).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});

describe("a made-up row id is refused", () => {
	test.each([
		["an id the table does not have", "networks.list@legacy:does-not-exist"],
		["an empty id", ""],
		["a path, not an id", "/proxy/network/api/s/default/stat/sta"],
		["an absolute URL", "https://attacker.example/x"],
		["a prototype name", "constructor"],
		["__proto__", "__proto__"],
		["a toString-bearing object that names a real row of another leaf", { toString: () => "clients.list@legacy:stat-sta" }]
	])("%s", async (_name, row) => {
		const legacy = legacyClosure();
		await expect(legacy.auth.call("networks.list", { row })).rejects.toMatchObject({ code: "VALIDATION_ROW" });
		const official = officialClosure();
		await expect(official.transport.call("networks.list", { row })).rejects.toMatchObject({ code: "VALIDATION_ROW" });
		expect(legacy.fetch.calls).toHaveLength(0);
		expect(official.fetch.calls).toHaveLength(0);
	});

	test("the refusal never echoes the row id it was given", async () => {
		const { auth } = legacyClosure();
		const error = await auth.call("networks.list", { row: "attacker-chosen-text-9f3a" }).catch((e) => e);
		expect(error.code).toBe("VALIDATION_ROW");
		expect(error.message).not.toContain("attacker-chosen-text-9f3a");
	});

	test("a row id cannot reach a reserved route: the session and detection names keep their own dispatch", async () => {
		const { auth } = legacyClosure();
		const meta = await auth.call("session.meta", { row: "networks.list@legacy:rest-networkconf" });
		expect(meta).toHaveProperty("epoch");
	});
});
