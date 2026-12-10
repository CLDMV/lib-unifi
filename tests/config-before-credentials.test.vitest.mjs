/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/config-before-credentials.test.vitest.mjs
 *	@Date: 2026-12-09T17:00:00-08:00 (1796864400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T20:21:15-08:00 (1796876475)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test, vi } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

// CLDMV/lib-unifi#22: createUnifi validates the config BEFORE it resolves `credentials`, so a
// credential getter (a secret-store read, say) is never called for a config that is refused.

const CREDS = { legacy: { username: "doc-operator", password: "doc-password" } };

/** Calls createUnifi and returns what it rejects with (null when it resolves). */
async function rejection(config) {
	try {
		const unifi = await createUnifi(config);
		await unifi.slothlet.shutdown();
	} catch (err) {
		return err;
	}
	return null;
}

describe("an invalid config never calls the credential getter", () => {
	test.each([
		["a missing baseUrl", { fetch: () => {} }, "CONFIG_BASE_URL_REQUIRED"],
		["a non-function fetch", { baseUrl: CONTROLLER }, "CONFIG_FETCH_REQUIRED"],
		["an invalid baseUrl (a path)", { baseUrl: `${CONTROLLER}/some/path`, fetch: () => {} }, "CONFIG_BASE_URL_PATH"],
		["an invalid officialBase", { baseUrl: CONTROLLER, fetch: () => {}, officialBase: "//example.com/x" }, "CONFIG_OFFICIAL_BASE_INVALID"],
		["an invalid timeoutMs", { baseUrl: CONTROLLER, fetch: () => {}, timeoutMs: 1500.5 }, "CONFIG_TIMEOUT_INVALID"],
		["an invalid loginTimeoutMs", { baseUrl: CONTROLLER, fetch: () => {}, loginTimeoutMs: 2 ** 32 }, "CONFIG_TIMEOUT_INVALID"]
	])("%s throws ConfigError with the sync getter never called", async (_label, config, code) => {
		const getter = vi.fn(() => CREDS);
		const err = await rejection({ ...config, credentials: getter });
		expect(err?.name).toBe("ConfigError");
		expect(err.code).toBe(code);
		expect(getter).not.toHaveBeenCalled();
	});

	test("the async getter is never called either", async () => {
		const getter = vi.fn(async () => CREDS);
		const err = await rejection({ baseUrl: CONTROLLER, fetch: () => {}, officialBase: "//example.com/x", credentials: getter });
		expect(err?.code).toBe("CONFIG_OFFICIAL_BASE_INVALID");
		expect(getter).not.toHaveBeenCalled();
	});

	test("a getter that would throw does not mask the ConfigError", async () => {
		const getter = vi.fn(() => {
			throw new Error("secret store unavailable");
		});
		const err = await rejection({ baseUrl: CONTROLLER, fetch: () => {}, timeoutMs: 0.5, credentials: getter });
		expect(err?.code).toBe("CONFIG_TIMEOUT_INVALID");
		expect(getter).not.toHaveBeenCalled();
	});
});

describe("a valid config still resolves the credentials once", () => {
	test("the getter is called exactly once", async () => {
		const getter = vi.fn(() => CREDS);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: mockFetch(legacyRoutes()), credentials: getter });
		expect(getter).toHaveBeenCalledTimes(1);
		expect((await unifi.capabilities()).networks).toBe("legacy");
		await unifi.slothlet.shutdown();
	});
});

describe("a credentials promise next to an invalid config", () => {
	test("an already-rejected promise gives the ConfigError and no unhandled rejection", async () => {
		const unhandled = [];
		const onUnhandled = (reason) => unhandled.push(reason);
		process.on("unhandledRejection", onUnhandled);
		try {
			const credentials = Promise.reject(new Error("secret store unavailable"));
			const err = await rejection({ baseUrl: CONTROLLER, fetch: () => {}, officialBase: "//example.com/x", credentials });
			expect(err?.name).toBe("ConfigError");
			expect(err.code).toBe("CONFIG_OFFICIAL_BASE_INVALID");
			// unhandledRejection fires after the microtask queue drains and a macrotask turn
			await new Promise((resolve) => setTimeout(resolve, 25));
			expect(unhandled).toEqual([]);
		} finally {
			process.off("unhandledRejection", onUnhandled);
		}
	});

	test("a resolved promise next to an invalid config also gives the ConfigError", async () => {
		const err = await rejection({ baseUrl: `${CONTROLLER}?a=1`, fetch: () => {}, credentials: Promise.resolve(CREDS) });
		expect(err?.code).toBe("CONFIG_BASE_URL_QUERY");
	});
});

describe("a custom thenable next to an invalid config is left alone", () => {
	const refused = { baseUrl: CONTROLLER, fetch: () => {}, officialBase: "//example.com/x" };

	test("a thenable whose then throws does not replace the ConfigError", async () => {
		const credentials = {
			then() {
				throw new Error("THEN-THREW");
			}
		};
		const err = await rejection({ ...refused, credentials });
		expect(err?.name).toBe("ConfigError");
		expect(err.code).toBe("CONFIG_OFFICIAL_BASE_INVALID");
	});

	test("a thenable whose then getter throws does not replace the ConfigError", async () => {
		const credentials = {
			get then() {
				throw new Error("THEN-GETTER-THREW");
			}
		};
		const err = await rejection({ ...refused, credentials });
		expect(err?.code).toBe("CONFIG_OFFICIAL_BASE_INVALID");
	});

	test("a lazy thenable is never subscribed to", async () => {
		const then = vi.fn();
		const err = await rejection({ ...refused, credentials: { then } });
		expect(err?.code).toBe("CONFIG_OFFICIAL_BASE_INVALID");
		expect(then).not.toHaveBeenCalled();
	});
});

describe("the credentials property is not read before the config is validated", () => {
	test("baseUrl is read before credentials", async () => {
		const order = [];
		const config = {
			get baseUrl() {
				order.push("baseUrl");
				return `${CONTROLLER}/some/path`;
			},
			get credentials() {
				order.push("credentials");
				return CREDS;
			},
			fetch: () => {}
		};
		const err = await rejection(config);
		expect(err?.code).toBe("CONFIG_BASE_URL_PATH");
		expect(order[0]).toBe("baseUrl");
	});
});
