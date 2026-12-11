/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/composed-entry.test.vitest.mjs
 *	@Date: 2026-12-10T03:19:13-08:00 (1796901553)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-10T03:19:17-08:00 (1796901557)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
/**
 * @fileoverview The shape of the registry entry's `composed()` read: the entry's own keys are listed explicitly, the accessor is a
 * non-enumerable, non-writable, non-configurable property holding a frozen function that answers a frozen snapshot, and it is refused
 * after the shutdown like every dispatch. Hand-written routes and documentation values only.
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { transportsFor } from "../src/lib/registry.mjs";
import { officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

async function composed() {
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(officialRoutes()), credentials: { apiKey: "doc-api-key" } });
	const ctx = await unifi.slothlet.context.get();
	return { unifi, entry: transportsFor(ctx.unifi.handle) };
}

describe("the entry's composed() read", () => {
	test("the entry's own keys are exactly call, composed and page, and only call and page are enumerable", async () => {
		const { unifi, entry } = await composed();
		expect(Reflect.ownKeys(entry).sort()).toEqual(["call", "composed", "page"]);
		expect(Object.keys(entry).sort()).toEqual(["call", "page"]);
		await unifi.slothlet.shutdown();
	});

	test("composed is non-writable, non-configurable and non-enumerable, and the entry is frozen", async () => {
		const { unifi, entry } = await composed();
		const descriptor = Object.getOwnPropertyDescriptor(entry, "composed");
		expect(descriptor).toMatchObject({ writable: false, configurable: false, enumerable: false });
		expect(Object.isFrozen(entry)).toBe(true);
		expect(() => {
			"use strict";
			entry.composed = () => ({ site: "other-site" });
		}).toThrow(TypeError);
		expect(() => Object.defineProperty(entry, "composed", { value: () => ({}) })).toThrow(TypeError);
		await unifi.slothlet.shutdown();
	});

	test("the accessor and the snapshot it answers are frozen, and the snapshot holds the composed values only", async () => {
		const { unifi, entry } = await composed();
		expect(Object.isFrozen(entry.composed)).toBe(true);
		const snapshot = entry.composed();
		expect(Object.isFrozen(snapshot)).toBe(true);
		expect(snapshot).toEqual({ site: "default", baseUrl: CONTROLLER, officialBase: "/proxy/network/integration/v1", enrich: true });
		expect(() => {
			"use strict";
			snapshot.site = "other-site";
		}).toThrow(TypeError);
		await unifi.slothlet.shutdown();
	});

	test("composed() is refused after the shutdown", async () => {
		const { unifi, entry } = await composed();
		await unifi.slothlet.shutdown();
		expect(() => entry.composed()).toThrow(/instance is shut down/);
		let thrown;
		try {
			entry.composed();
		} catch (error) {
			thrown = error;
		}
		expect(thrown.code).toBe("TRANSPORT_NOT_REGISTERED");
	});
});
