/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/official-base.test.vitest.mjs
 *	@Date: 2026-12-09T15:30:00-08:00 (1796859000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T15:30:00-08:00 (1796859000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test, vi } from "vitest";
import { inspect } from "node:util";
import { createUnifi } from "@cldmv/lib-unifi";
import { normalizeConfig } from "../src/lib/config.mjs";

// CLDMV/lib-unifi#20: `officialBase` is joined to the origin as text, so a value such as
// ":pw@203.0.113.9/proxy" moves the request (and its X-API-KEY) to another host. It is accepted
// only as a path, and refused at config time, before anything is sent. Addresses are RFC 5737
// documentation addresses; the password is made up.

const BASE = "https://192.0.2.1";
const PASS = "pw-Zx93kQ";

const HOSTILE = {
	"userinfo that moves the host": `:${PASS}@203.0.113.9/proxy`,
	"a bare @host": `@203.0.113.9/proxy`,
	"a protocol-relative authority": "//203.0.113.9/proxy",
	"a backslash authority": "/\\203.0.113.9/proxy",
	"a leading double backslash": "\\\\203.0.113.9/proxy",
	"an absolute URL": "https://203.0.113.9/proxy",
	"a query": "/proxy?x=1",
	"a fragment": "/proxy#frag",
	"an @ inside the path": `/proxy/${PASS}@203.0.113.9`,
	"no leading slash": "proxy/integration/v1",
	"a space": "/proxy /v1",
	"a newline": "/proxy\n/v1",
	"a tab": "/proxy\t/v1",
	"a non-string": 5,
	"an object": { toString: () => "/proxy" }
};

describe("a hostile officialBase is refused at config time, before anything is sent", () => {
	for (const [label, officialBase] of Object.entries(HOSTILE)) {
		test(label, async () => {
			const fetch = vi.fn();
			const err = await createUnifi({ baseUrl: BASE, fetch, officialBase, credentials: { apiKey: "key-never-sent" } }).then(
				() => null,
				(e) => e
			);
			expect(err, "expected a rejection").not.toBeNull();
			expect(err.name).toBe("ConfigError");
			expect(err.code).toBe("CONFIG_OFFICIAL_BASE_INVALID");
			expect(fetch).not.toHaveBeenCalled();
			for (const text of [err.message, String(err), JSON.stringify(err), inspect(err, { depth: 6, showHidden: true }), err.stack]) {
				expect(text).not.toContain(PASS);
			}
		});
	}
});

describe("a path officialBase still works", () => {
	const VALID = ["/proxy/network/integration/v1", "/integration/v1", "/integration/v1/", "  /integration/v1  ", "/a/b-c_d.e~f%20g", "/"];

	test("the default is used when officialBase is absent, empty or blank", () => {
		for (const officialBase of [undefined, null, "", "   "]) {
			expect(normalizeConfig({ baseUrl: BASE, fetch: () => {}, officialBase }).officialBase).toBe("/proxy/network/integration/v1");
		}
	});

	for (const officialBase of VALID) {
		test(`${JSON.stringify(officialBase)} joins to the configured origin`, async () => {
			const settings = normalizeConfig({ baseUrl: BASE, fetch: () => {}, officialBase });
			expect(new URL(`${settings.baseUrl}${settings.officialBase}/info`).origin).toBe(BASE);
			const fetch = vi.fn();
			await expect(createUnifi({ baseUrl: BASE, fetch, officialBase })).resolves.toBeTruthy();
			expect(fetch).not.toHaveBeenCalled();
		});
	}

	test("a trailing slash is trimmed and the value is trimmed of whitespace", () => {
		expect(normalizeConfig({ baseUrl: BASE, fetch: () => {}, officialBase: "  /integration/v1/  " }).officialBase).toBe("/integration/v1");
	});
});
