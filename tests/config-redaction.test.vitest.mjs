/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/config-redaction.test.vitest.mjs
 *	@Date: 2026-12-09T14:20:05-08:00 (1796854805)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-19T18:02:23-08:00 (1797732143)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test, vi } from "vitest";
import { inspect } from "node:util";
import { createUnifi, detectController, identifyController } from "@cldmv/lib-unifi";
import { normalizeConfig } from "../src/lib/config.mjs";

// CLDMV/lib-unifi#18: a baseUrl that carries userinfo is refused, and the error it raises (or any
// other CONFIG_BASE_URL_* error) must not carry the username or the password the caller typed.
// Both values below are made up; the address is an RFC 5737 documentation address.

const USER = "opuser-q7x";
const PASS = "pw-Zx93kQ";

/** Every string a log line, a serializer or a debugger could reach on an error. */
function renderings(err) {
	const out = [err.message, String(err), JSON.stringify(err), inspect(err, { depth: 6, showHidden: true }), err.stack ?? ""];
	for (const key of Reflect.ownKeys(err)) {
		const value = err[key];
		out.push(String(key), typeof value === "string" ? value : inspect(value, { depth: 6, showHidden: true }));
	}
	return out;
}

/** Asserts that neither made-up credential appears in any rendering of the error. */
function expectNoLeak(err) {
	for (const text of renderings(err)) {
		expect(text).not.toContain(USER);
		expect(text).not.toContain(PASS);
	}
}

/** Runs `normalizeConfig` and returns the ConfigError it throws. */
function refusal(baseUrl) {
	try {
		normalizeConfig({ baseUrl, fetch: () => {} });
	} catch (err) {
		return err;
	}
	throw new Error(`expected normalizeConfig to refuse ${typeof baseUrl}`);
}

describe("CONFIG_BASE_URL_USERINFO: neither the username nor the password is echoed", () => {
	const cases = {
		"user and password": `https://${USER}:${PASS}@192.0.2.1`,
		"user only": `https://${USER}@192.0.2.1`,
		"no scheme": `${USER}:${PASS}@192.0.2.1`,
		"a password that contains @": `https://${USER}:${PASS}@x@192.0.2.1`,
		"a port and a trailing slash": `https://${USER}:${PASS}@192.0.2.1:8443/`,
		"a space in the password": `https://${USER}:pa ss-${PASS}@192.0.2.1`
	};
	for (const [label, baseUrl] of Object.entries(cases)) {
		test(label, () => {
			const err = refusal(baseUrl);
			expect(err.name).toBe("ConfigError");
			expect(err.code).toBe("CONFIG_BASE_URL_USERINFO");
			expectNoLeak(err);
		});
	}
});

describe("CONFIG_BASE_URL_INVALID: an unparseable value that carries userinfo is not echoed", () => {
	const cases = {
		"an out-of-range port": `https://${USER}:${PASS}@192.0.2.1:99999`,
		"a space in the host": `https://${USER}:${PASS}@exa mple.com`,
		"an unclosed IPv6 bracket": `https://${USER}:${PASS}@[2001:db8::1`,
		"a slash inside the password": `https://${USER}:pa/ss-${PASS}@192.0.2.1:99999`,
		"userinfo with no @ at all": `https://${USER}:${PASS}`
	};
	for (const [label, baseUrl] of Object.entries(cases)) {
		test(label, () => {
			const err = refusal(baseUrl);
			expect(err.name).toBe("ConfigError");
			expect(err.code).toBe("CONFIG_BASE_URL_INVALID");
			expectNoLeak(err);
		});
	}
});

describe("the other CONFIG_BASE_URL_* errors echo a value with the userinfo removed", () => {
	test("PATH: a backslash form parses as a path that holds the userinfo", () => {
		const err = refusal(`https:\\\\${USER}:${PASS}@192.0.2.1`);
		expect(err.code).toBe("CONFIG_BASE_URL_PATH");
		expectNoLeak(err);
	});

	test("QUERY: an @ form in the query is not echoed", () => {
		const err = refusal(`https://192.0.2.1?next=${USER}:${PASS}@example.com`);
		expect(err.code).toBe("CONFIG_BASE_URL_QUERY");
		expectNoLeak(err);
	});

	test("FRAGMENT: an @ form in the fragment is not echoed", () => {
		const err = refusal(`https://192.0.2.1#${USER}:${PASS}@example.com`);
		expect(err.code).toBe("CONFIG_BASE_URL_FRAGMENT");
		expectNoLeak(err);
	});

	test("SCHEME: a plain http value is still named in the message", () => {
		const err = refusal("http://192.0.2.1");
		expect(err.code).toBe("CONFIG_BASE_URL_SCHEME");
		expect(err.message).toContain("192.0.2.1");
	});

	test("an address with no userinfo stays readable, without its query (the redaction is not a blanket removal)", () => {
		expect(refusal("https://192.0.2.1/some/path").message).toContain("https://192.0.2.1/some/path");
		expect(refusal("https://192.0.2.1?a=1").message).toContain("origin: https://192.0.2.1");
		expect(refusal("https://192.0.2.1?a=1").message).not.toContain("a=1");
	});
});

describe("every entry point that validates a baseUrl keeps the credentials out of its error", () => {
	const baseUrl = `https://${USER}:${PASS}@192.0.2.1`;

	test("createUnifi", async () => {
		const fetch = vi.fn();
		const err = await createUnifi({ baseUrl, fetch }).then(
			() => null,
			(e) => e
		);
		expect(err?.code).toBe("CONFIG_BASE_URL_USERINFO");
		expectNoLeak(err);
		expect(fetch).not.toHaveBeenCalled();
	});

	test("identifyController", async () => {
		const fetch = vi.fn();
		const err = await identifyController({ baseUrl, fetch }).then(
			() => null,
			(e) => e
		);
		expect(err?.code).toBe("CONFIG_BASE_URL_USERINFO");
		expectNoLeak(err);
		expect(fetch).not.toHaveBeenCalled();
	});

	test("detectController ignores a baseUrl option and never reports it", async () => {
		const found = await detectController({ baseUrl, gateway: async () => "192.0.2.1" });
		expect(found).toEqual({ baseUrl: "https://192.0.2.1", source: "gateway" });
		expect(JSON.stringify(found)).not.toContain(PASS);
	});

	test("detectController: a gateway reader that answers with userinfo is not echoed", async () => {
		const err = await detectController({ gateway: async () => `${USER}:${PASS}@192.0.2.1` }).then(
			() => null,
			(e) => e
		);
		expect(err?.code).toBe("DETECT_GATEWAY_INVALID");
		expectNoLeak(err);
	});
});
