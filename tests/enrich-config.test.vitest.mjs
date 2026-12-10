/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/enrich-config.test.vitest.mjs
 *	@Date: 2026-12-10T06:27:35-08:00 (1796912855)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T06:27:35-08:00 (1796912855)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The `enrich` option and the `enrich` block of `capabilities()` (CLDMV/lib-unifi#31): validation order, the report's shape,
 * and that the report carries no identifier.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { operationNames } from "../src/lib/operations.mjs";
import { CONTROLLER, legacyRoutes, mockFetch } from "./helpers/routes.mjs";
import { BOTH, LEGACY, OFFICIAL, PRINTER_ID, clientDetailReads, officialWithDetails, open } from "./helpers/enrich.mjs";

const opened = [];
const start = async (...args) => {
	const result = await open(...args);
	opened.push(result.unifi);
	return result;
};
afterEach(async () => {
	for (const unifi of opened.splice(0)) await unifi.slothlet.shutdown();
});

describe("createUnifi({ enrich })", () => {
	test.each([["yes"], [1], [null], [{}], [[]]])(
		"%j throws CONFIG_ENRICH_INVALID, and the credential getter is never called",
		async (value) => {
			const getter = vi.fn(() => LEGACY);
			let error = null;
			try {
				(
					await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(legacyRoutes()), credentials: getter, enrich: value })
				).slothlet.shutdown();
			} catch (err) {
				error = err;
			}
			expect(error?.name).toBe("ConfigError");
			expect(error.code).toBe("CONFIG_ENRICH_INVALID");
			expect(getter).not.toHaveBeenCalled();
		}
	);

	test("true, false and undefined are accepted", async () => {
		for (const enrich of [true, false, undefined]) {
			const { unifi } = await start(legacyRoutes(), LEGACY, { enrich });
			expect((await unifi.capabilities()).enrich.enabled).toBe(enrich !== false);
		}
	});
});

describe("capabilities().enrich", () => {
	test("has the documented shape, untried before any call", async () => {
		const { unifi } = await start(officialWithDetails(), BOTH);
		const { enrich } = await unifi.capabilities();
		expect(Object.keys(enrich)).toEqual(["enabled", "leaves", "sources"]);
		expect(enrich.enabled).toBe(true);
		expect(enrich.leaves).toEqual({
			"clients.list": ["mac", "hostname", "type", "isWired", "networkId", "network"],
			"networks.list": ["dhcp.enabled"],
			"devices.list": ["online"],
			"topology.build": ["clients.macAddress"]
		});
		expect(enrich.sources).toEqual({
			"networks@official": { status: "untried", at: null, count: 0, error: null },
			"networks@legacy": { status: "untried", at: null, count: 0, error: null },
			"clientMacs@official": { cached: 0, lastRead: null, lastError: null }
		});
	});

	test("capabilities() itself never reads for enrichment", async () => {
		const { unifi, fetch } = await start(officialWithDetails(), BOTH);
		await unifi.capabilities();
		await unifi.capabilities({ refresh: true });
		expect(clientDetailReads(fetch.calls)).toHaveLength(0);
	});

	test("after a list it says what was read", async () => {
		const { unifi } = await start(officialWithDetails(), OFFICIAL);
		await unifi.clients.list();
		const { sources } = (await unifi.capabilities()).enrich;
		expect(sources["networks@official"]).toMatchObject({ status: "read", count: 2, error: null });
		expect(sources["networks@official"].at).toMatch(/^\d{4}-\d\d-\d\dT/);
		expect(sources["clientMacs@official"]).toMatchObject({ cached: 2, lastError: null, lastRead: { requested: 2, failed: 0 } });
		await unifi.clients.list();
		expect((await unifi.capabilities()).enrich.sources["networks@official"].status).toBe("cached");
	});

	test("the operations block keeps the walked operations, and nothing of enrichment's is added to it", async () => {
		const { unifi } = await start(officialWithDetails(), BOTH);
		await unifi.clients.list();
		const report = await unifi.capabilities();
		expect(Object.keys(report.operations)).toEqual(operationNames());
		expect(report.operations).not.toHaveProperty("enrich");
	});

	test("the block carries no id, MAC, host or body", async () => {
		const { unifi } = await start(officialWithDetails(), OFFICIAL);
		await unifi.clients.list();
		const text = JSON.stringify((await unifi.capabilities()).enrich);
		for (const forbidden of [PRINTER_ID, "00:00:5e", "192.0.2", "198.51.100", "printer", "Default", new URL(CONTROLLER).host]) {
			expect(text).not.toContain(forbidden);
		}
	});

	test("a copy: changing the report does not change what the next one says", async () => {
		const { unifi } = await start(officialWithDetails(), OFFICIAL);
		const first = await unifi.capabilities();
		first.enrich.enabled = "changed";
		first.enrich.leaves["clients.list"].push("x");
		first.enrich.sources["networks@official"].status = "changed";
		const second = (await unifi.capabilities()).enrich;
		expect(second.enabled).toBe(true);
		expect(second.leaves["clients.list"]).toHaveLength(6);
		expect(second.sources["networks@official"].status).toBe("untried");
	});
});
