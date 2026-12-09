/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/timeout-range.test.vitest.mjs
 *	@Date: 2026-12-09T16:30:00-08:00 (1796862600)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T16:30:00-08:00 (1796862600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test, vi } from "vitest";
import { createUnifi, identifyController } from "@cldmv/lib-unifi";
import { MAX_TIMEOUT_MS, normalizeConfig } from "../src/lib/config.mjs";

// CLDMV/lib-unifi#19: AbortSignal.timeout throws a RangeError at 2^32 and above, and turns anything
// above 2^31-1 into a 1 ms timer. A finite number above 0 that it cannot use correctly (a
// non-integer, or above 2147483647) is refused with a ConfigError at config time. Nonsense types
// and non-positive values keep falling back to the default (the contract pinned by
// tests/internals.test.vitest.mjs). Addresses are RFC 5737 documentation addresses.

const BASE = "https://192.0.2.1";
const MAX = MAX_TIMEOUT_MS;
const OPTIONS = ["timeoutMs", "loginTimeoutMs"];
const DEFAULTS = { timeoutMs: 10000, loginTimeoutMs: 8000 };
const config = (extra) => ({ baseUrl: BASE, fetch: () => {}, ...extra });

/** Calls `fn` and returns what it throws (null when it does not throw). */
function thrown(fn) {
	try {
		fn();
	} catch (err) {
		return err;
	}
	return null;
}

for (const option of OPTIONS) {
	describe(`${option}: the range AbortSignal.timeout can use`, () => {
		test.each([1, 2, 5000, MAX - 1, MAX])("%s is kept as given", (value) => {
			expect(normalizeConfig(config({ [option]: value }))[option]).toBe(value);
			expect(() => AbortSignal.timeout(value)).not.toThrow();
		});

		test.each([
			["just above the limit", MAX + 1],
			["2^32 (a RangeError in AbortSignal.timeout)", 2 ** 32],
			["2^32 - 1 (accepted by AbortSignal.timeout but a 1 ms timer)", 2 ** 32 - 1],
			["1e300", 1e300],
			["a non-integer", 1500.5],
			["a fraction below 1", 0.5],
			["a non-integer near the limit", MAX - 0.5]
		])("%s is refused with CONFIG_TIMEOUT_INVALID", (_label, value) => {
			const err = thrown(() => normalizeConfig(config({ [option]: value })));
			expect(err?.name).toBe("ConfigError");
			expect(err.code).toBe("CONFIG_TIMEOUT_INVALID");
			expect(err.message).toContain(option);
		});

		test.each([
			["negative", -1],
			["zero", 0],
			["NaN", NaN],
			["Infinity", Infinity],
			["-Infinity", -Infinity],
			["a non-numeric string", "nope"],
			["a numeric string", "5000"],
			["null", null],
			["undefined", undefined],
			["an object", {}]
		])("%s still falls back to the default", (_label, value) => {
			expect(normalizeConfig(config({ [option]: value }))[option]).toBe(DEFAULTS[option]);
		});
	});

	describe(`${option}: an invalid value is refused before anything is sent`, () => {
		test.each([1500.5, 2 ** 32, 1e300])("createUnifi rejects %s", async (value) => {
			const fetch = vi.fn();
			const err = await createUnifi({ baseUrl: BASE, fetch, credentials: { apiKey: "key-never-sent" }, [option]: value }).then(
				() => null,
				(e) => e
			);
			expect(err?.name).toBe("ConfigError");
			expect(err.code).toBe("CONFIG_TIMEOUT_INVALID");
			expect(fetch).not.toHaveBeenCalled();
		});
	});
}

describe("identifyController rejects an unusable timeoutMs instead of reporting unknown", () => {
	test.each([1500.5, 2 ** 32, 1e300])("%s", async (value) => {
		const fetch = vi.fn();
		const outcome = await identifyController({ baseUrl: BASE, fetch, timeoutMs: value }).then(
			(result) => ({ result }),
			(error) => ({ error })
		);
		expect(outcome.result, "expected a rejection, not a result").toBeUndefined();
		expect(outcome.error.name).toBe("ConfigError");
		expect(outcome.error.code).toBe("CONFIG_TIMEOUT_INVALID");
		expect(fetch).not.toHaveBeenCalled();
	});
});
