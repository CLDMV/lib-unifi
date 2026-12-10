/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/recorder-scrub-versions.test.vitest.mjs
 *	@Date: 2026-12-09T23:14:00-08:00 (1796886840)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T23:14:00-08:00 (1796886840)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The recorder's scrubber lets the Network and OS version strings through unchanged (CLDMV/lib-unifi#29): sysinfo
 * `version`, `previous_version`, `console_display_version`, `udm_version` and `build`, and the official `applicationVersion`.
 * They are not network identifiers. The names, hostnames and model fields next to them are still scrubbed. The sample values
 * are shaped the way pattern passes would rewrite them (four dotted numbers read as an IPv4 address, a 12-hex run as a MAC).
 */

import { describe, expect, test } from "vitest";
import { createScrubber, scrub } from "./helpers/scrub.mjs";

describe("version strings survive the scrubber", () => {
	test("sysinfo: the version fields are unchanged, the hostname and name next to them are scrubbed", () => {
		const row = {
			version: "7.5.187.0",
			previous_version: "7.4.156.0",
			console_display_version: "4.1.13.2",
			udm_version: "4.1.13.0",
			build: "0123456789ab",
			hostname: "console-host.home.arpa",
			name: "Example Console Name",
			ubnt_device_type: "UDMPRO"
		};
		const out = scrub({ meta: { rc: "ok" }, data: [row] }, createScrubber(), "legacy-sysinfo");
		for (const key of ["version", "previous_version", "console_display_version", "udm_version", "build"]) {
			expect(out.data[0][key], key).toBe(row[key]);
		}
		expect(out.data[0].hostname).not.toBe(row.hostname);
		expect(out.data[0].name).not.toBe(row.name);
		const rendered = JSON.stringify(out);
		expect(rendered.includes("console-host"), "hostname").toBe(false);
		expect(rendered.includes("Example Console Name"), "name").toBe(false);
	});

	test("the model field is untouched by this: ubnt_device_type goes through the same pass as before", () => {
		const before = scrub({ data: [{ ubnt_device_type: "UDMPRO" }] }, createScrubber(), "legacy-sysinfo");
		const withVersion = scrub({ data: [{ ubnt_device_type: "UDMPRO", version: "7.5.187.0" }] }, createScrubber(), "legacy-sysinfo");
		expect(withVersion.data[0].ubnt_device_type).toBe(before.data[0].ubnt_device_type);
	});

	test("official info: applicationVersion is unchanged", () => {
		const out = scrub({ applicationVersion: "9.0.114.1", hostname: "console-host.home.arpa" }, createScrubber(), "official-info");
		expect(out.applicationVersion).toBe("9.0.114.1");
		expect(out).not.toHaveProperty("hostname");
	});

	test("a version key that carries an identifier is still scrubbed: only plain version text passes", () => {
		const out = scrub(
			{ data: [{ version: "00:00:5e:00:53:f0", build: "203.0.113.7 console-host.home.arpa", udm_version: "see 203.0.113.9" }] },
			createScrubber(),
			"legacy-sysinfo"
		);
		const rendered = JSON.stringify(out);
		expect(rendered.includes("203.0.113.9")).toBe(false);
		expect(rendered.includes("console-host")).toBe(false);
		expect(rendered.includes("00:00:5e:00:53:f0")).toBe(false);
	});

	test("a version key holding a dash-separated MAC or a uuid is still scrubbed", () => {
		const out = scrub(
			{ data: [{ version: "00-00-5e-00-53-f0", build: "1a2b3c4d-e5f6-4a7b-8c9d-0123456789ab" }] },
			createScrubber(),
			"legacy-sysinfo"
		);
		expect(out.data[0].version).not.toBe("00-00-5e-00-53-f0");
		expect(out.data[0].build).not.toBe("1a2b3c4d-e5f6-4a7b-8c9d-0123456789ab");
	});

	test("the pass is per endpoint: a `version` key elsewhere keeps the ordinary scrub", () => {
		const out = scrub(
			{ data: [{ _id: "a1b2c3d4e5f6a7b8c9d0e1f2", version: "7.5.187.0", name: "Example" }] },
			createScrubber(),
			"legacy-devices"
		);
		expect(out.data[0].version).not.toBe("7.5.187.0");
	});
});
