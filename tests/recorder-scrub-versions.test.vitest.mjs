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
 * @fileoverview The Network and OS version strings survive the recorder's scrubber (CLDMV/lib-unifi#29): sysinfo `version`,
 * `previous_version`, `console_display_version`, `udm_version` and `build`, and the official `applicationVersion`. There is no
 * special handling: the ordinary scrub leaves version text alone, and anything identifier-shaped in those fields (a hostname,
 * a MAC, an id, an IPv4 address, alone or embedded in a version) is scrubbed like anywhere else. A four-part numeric version such
 * as 7.5.187.0 is an IPv4-shaped value and is scrubbed as one.
 */

import { describe, expect, test } from "vitest";
import { createScrubber, scrub } from "./helpers/scrub.mjs";

describe("version strings survive the scrubber", () => {
	test("sysinfo: the version fields are unchanged, the hostname and name next to them are scrubbed", () => {
		const row = {
			version: "7.5.187",
			previous_version: "7.4.156",
			console_display_version: "v4.1.13",
			udm_version: "4.1.13+1043",
			build: "8123",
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

	test("the model field is untouched by this: ubnt_device_type keeps its value next to a version", () => {
		const out = scrub({ data: [{ ubnt_device_type: "UDMPRO", version: "7.5.187" }] }, createScrubber(), "legacy-sysinfo");
		expect(out.data[0].ubnt_device_type).toBe("UDMPRO");
		expect(out.data[0].version).toBe("7.5.187");
	});

	test("official info: applicationVersion is unchanged", () => {
		const out = scrub({ applicationVersion: "9.0.114", hostname: "console-host.home.arpa" }, createScrubber(), "official-info");
		expect(out.applicationVersion).toBe("9.0.114");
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
});

/**
 * What the pattern passes make of a value under a key the version pass does not cover: the treatment origin/dev gives it.
 * `ubnt_device_type` is an allowed sysinfo key with no special handling.
 */
const ordinary = (value) => scrub({ data: [{ ubnt_device_type: value }] }, createScrubber(), "legacy-sysinfo").data[0].ubnt_device_type;

describe("anything identifier-shaped in a version field is scrubbed exactly as anywhere else", () => {
	const planted = [
		"console-host.home.arpa",
		"v7.5.187+console-host.home.arpa",
		"00005e0053f0",
		"FCECDA123456",
		"a1b2c3d4e5f6a7b8c9d0e1f2",
		"203.0.113.7",
		// A bare 12-hex build: over-scrubbing is the safe side, so it is scrubbed.
		"0123456789ab",
		// A four-part numeric version is an IPv4-shaped value and is scrubbed as one: an accepted trade-off.
		"7.5.187.0",
		// Identifiers embedded in something that looks like a version.
		"7.5.187+fcecda123456",
		"7.5.187-00-00-5e-00-53-f0",
		"7-00-00-5e-00-53-f0",
		"7.5.187+a1b2c3d4e5f6a7b8c9d0e1f2",
		"203.0.113.7.1",
		"203.0.113.7-1",
		"1.203.0.113.7",
		"203.0.113.7+x",
		"7.5.187+host.home.arpa1"
	];
	const sysinfoKeys = ["version", "previous_version", "console_display_version", "udm_version", "build"];

	for (const value of planted) {
		test(`${value} under every version key gives what origin/dev's scrubber gives`, () => {
			const expected = ordinary(value);
			expect(expected, "the reference scrub changes it").not.toBe(value);
			for (const key of sysinfoKeys) {
				expect(scrub({ data: [{ [key]: value }] }, createScrubber(), "legacy-sysinfo").data[0][key], key).toBe(expected);
			}
			expect(scrub({ applicationVersion: value }, createScrubber(), "official-info").applicationVersion).toBe(expected);
		});
	}

	test("plain numeric builds and dotted versions with a short suffix pass", () => {
		for (const value of ["8123", "9.0.114", "v7.5.187", "7.5.187-rc1", "4.1.13+1043", "5.0.12.9fce4b8.250917.1053"]) {
			expect(scrub({ data: [{ build: value }] }, createScrubber(), "legacy-sysinfo").data[0].build, value).toBe(value);
		}
	});
});
