/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/tls-exports.test.vitest.mjs
 *	@Date: 2026-12-09T21:00:00-08:00 (1796878800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T21:00:00-08:00 (1796878800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { createRequire } from "node:module";
import { describe, expect, test } from "vitest";
import * as entry from "@cldmv/lib-unifi";

/**
 * @fileoverview The SPKI pinning exports (CLDMV/lib-unifi#29) are on the main entry, from `import` and from
 * `require` (the CJS shim returns the module object, names and `.default`).
 */

describe("the entry exports the pinning helpers", () => {
	test("import", () => {
		expect(typeof entry.createPinnedFetch).toBe("function");
		expect(typeof entry.readSpkiPin).toBe("function");
	});

	test("require", () => {
		const required = createRequire(import.meta.url)("@cldmv/lib-unifi");
		expect(typeof required.createPinnedFetch).toBe("function");
		expect(typeof required.readSpkiPin).toBe("function");
	});
});
