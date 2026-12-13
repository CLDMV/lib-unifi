/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui-output.test.vitest.mjs
 *	@Date: 2026-12-13T00:00:00-08:00 (1797148800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-13T00:00:00-08:00 (1797148800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The capture tool's output masking (lib-unifi#70 r1 M3): every name is masked on its own, whatever characters it
 * has — a MAC-keyed answer, a host name with dots, an address, a name with spaces — the role prints only as a known word, and no
 * real value reaches the output. Pure functions over in-memory records; nothing here reaches a console.
 */

import { describe, expect, test } from "vitest";
import { buildOutput } from "./capture-ui/output.mjs";

describe("no real value in the output (lib-unifi#70 r1 M3)", () => {
	test("field names are masked on their own: a MAC key, a host, an address, a name with spaces", () => {
		const output = buildOutput({
			mode: "discover",
			roleWord: "readonly",
			version: "9.3.43",
			answers: [
				{
					step: 1,
					url: "https://capture.invalid/proxy/network/api/s/example-site/stat/sta",
					status: 200,
					fields: [
						{ name: "00:00:5e:00:53:a1", type: "object" },
						{ name: "planted-host.home.arpa", type: "string" },
						{ name: "192.0.2.10", type: "string" },
						{ name: "Planted Person Name", type: "string" },
						{ name: "mac", type: "string" }
					],
					list: true
				}
			],
			blocked: [],
			proxyCount: 0
		});
		const text = JSON.stringify(output);
		expect(output.requests[0].fields).toEqual(["{field}: object", "{field}: string", "{field}: string", "{field}: string", "mac: string"]);
		for (const planted of ["00:00:5e:00:53:a1", "planted-host.home.arpa", "192.0.2.10", "Planted Person Name"])
			expect(text.includes(planted), planted).toBe(false);
	});

	test("a write's field names are masked on their own too", () => {
		const output = buildOutput({
			mode: "discover",
			roleWord: "readonly",
			version: "9.3.43",
			answers: [],
			blocked: [
				{
					method: "POST",
					url: "https://capture.invalid/proxy/network/api/s/example-site/rest/user/x",
					fields: ["00:00:5e:00:53:a1", "use_fixedip"]
				}
			],
			proxyCount: 0
		});
		expect(output.blocked[0].fields).toEqual(["{field}: (a write's field name)", "use_fixedip: (a write's field name)"]);
		expect(JSON.stringify(output).includes("00:00:5e:00:53:a1")).toBe(false);
	});

	test("the role prints only as a known word, else {word}", () => {
		const base = { mode: "discover", version: "9.3.43", answers: [], blocked: [], proxyCount: 0 };
		expect(buildOutput({ ...base, roleWord: "readonly" }).role).toBe("readonly");
		expect(buildOutput({ ...base, roleWord: "super admin" }).role).toBe("super admin");
		expect(buildOutput({ ...base, roleWord: "Planted Role Name" }).role).toBe("{word}");
		expect(JSON.stringify(buildOutput({ ...base, roleWord: "Planted Role Name" })).includes("Planted Role Name")).toBe(false);
	});
});
