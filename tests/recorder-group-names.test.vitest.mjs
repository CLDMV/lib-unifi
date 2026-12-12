/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/recorder-group-names.test.vitest.mjs
 *	@Date: 2026-12-11T21:32:58-08:00 (1797053578)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T21:33:33-08:00 (1797053613)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Group names and default shapes in the recorder's scrubber (lib-unifi#49 round 4). A grouped answer's top-level key
 * is written out, so only a fixed list of names survives as a key and every other group is renamed `group_N`; a string under a
 * kept device key with no rule of its own gets a default shape. Documentation values only.
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as recorder from "./recorder.mjs";
import { createScrubber, scrub } from "./helpers/scrub.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "https://192.0.2.1";
const SITE = "example-site";
const GROUPED = ["legacy-v2-devices", "legacy-v2-clients-active", "legacy-v2-clients-history"];
/** Keys a real answer would never use but that match a plain-word pattern or look like ids. */
const PLANTED_KEYS = [
	"aabbccddeeff",
	"abcdef0123456789abcdef01",
	"9f8e7d6c5b4a43218abc0123456789ab",
	"plantedlaptop",
	"planted_family_home"
];
const row = () => ({ mac: "00:00:5e:00:53:a1", name: "Planted Person Name", model: "U7PG2" });

describe("group names: only known names are written, every other group is renamed", () => {
	test.each(GROUPED)("%s: the planted key names never appear, the groups are kept as group_N in answer order", (endpoint) => {
		const answer = Object.fromEntries(PLANTED_KEYS.map((key) => [key, [row()]]));
		const out = scrub(answer, createScrubber(), endpoint);
		expect(Object.keys(out)).toEqual(["group_1", "group_2", "group_3", "group_4", "group_5"]);
		const text = JSON.stringify(out);
		for (const key of PLANTED_KEYS) expect(text.includes(key), `${endpoint} wrote the key ${key}`).toBe(false);
		for (const group of Object.values(out)) expect(group[0].mac).toMatch(/^00:00:5e:00:53:/);
	});

	test.each(GROUPED)("%s: the known names stay as they are and do not use up a group number", (endpoint) => {
		const answer = {
			network_devices: [row()],
			protect_devices: [row()],
			access_devices: [row()],
			talk_devices: [row()],
			connect_devices: [row()],
			devices: [row()],
			clients: [row()],
			aabbccddeeff: [row()]
		};
		expect(Object.keys(scrub(answer, createScrubber(), endpoint))).toEqual([
			"network_devices",
			"protect_devices",
			"access_devices",
			"talk_devices",
			"connect_devices",
			"devices",
			"clients",
			"group_1"
		]);
	});

	describe("through the recorder", () => {
		let scratch;
		beforeEach(() => {
			mkdirSync(join(root, "tmp"), { recursive: true });
			scratch = mkdtempSync(join(root, "tmp", "recorder-group-names-"));
		});
		afterEach(() => {
			rmSync(scratch, { recursive: true, force: true });
		});

		test("no planted key appears in any written file or in index.json, on all three captures", async () => {
			const answer = Object.fromEntries(PLANTED_KEYS.map((key) => [key, [row()]]));
			const paths = [`/devices`, `/clients/active`, `/clients/history`].map((tail) => `/proxy/network/v2/api/site/${SITE}${tail}`);
			const send = async (url, init = {}) => {
				const path = new URL(String(url)).pathname;
				if ((init.method ?? "GET") === "POST")
					return new Response("{}", { status: 200, headers: { "x-csrf-token": "planted-csrf-token" } });
				if (paths.includes(path)) return new Response(JSON.stringify(answer), { status: 200 });
				return new Response("not found", { status: 404 });
			};
			const outDir = join(scratch, "out");
			await recorder.record({
				fetch: send,
				baseUrl: BASE,
				site: SITE,
				credentials: { username: "planted-login-user", password: "planted-password-0001", apiKey: null },
				outDir,
				log: () => {}
			});
			for (const file of ["legacy-v2-devices.json", "legacy-v2-clients-active.json", "legacy-v2-clients-history.json", "index.json"]) {
				const text = readFileSync(join(outDir, file), "utf8");
				for (const key of PLANTED_KEYS) expect(text.includes(key), `${file} wrote ${key}`).toBe(false);
			}
			const written = JSON.parse(readFileSync(join(outDir, "legacy-v2-devices.json"), "utf8"));
			expect(Object.keys(written)).toEqual(["_source", "group_1", "group_2", "group_3", "group_4", "group_5"]);
		});
	});
});

describe("default shape: a string under a kept device key with no rule of its own", () => {
	const DEVICE_ENDPOINTS = ["legacy-devices", "legacy-v2-devices", "official-devices", "legacy-device-detail", "official-device-detail"];
	const FREE = {
		media: "Planted free text media",
		uplink_remote_port: "planted port words",
		netmask: "planted mask words",
		speedtest_status: "planted speedtest words",
		interfaces: "planted interfaces words"
	};

	test.each(DEVICE_ENDPOINTS)("%s: free text under keys without a rule is replaced", (endpoint) => {
		const out = scrub({ data: [FREE, { config_network: { ...FREE } }] }, createScrubber(), endpoint);
		const text = JSON.stringify(out);
		for (const value of Object.values(FREE)) expect(text.includes(value), `${endpoint} kept ${value}`).toBe(false);
	});

	test.each(["legacy-devices", "legacy-v2-devices", "legacy-device-detail"])(
		"%s: the replaced key stays, a number, flag, enum word, IPv4 and netmask come through",
		(endpoint) => {
			const free = scrub({ data: [{ media: "Planted free text media" }] }, createScrubber(), endpoint).data[0];
			expect(free).toHaveProperty("media");
			const real = scrub(
				{ data: [{ media: "GE", uplink_remote_port: 5, netmask: "255.255.255.0", full_duplex: true, speed: "1000", latency: 12 }] },
				createScrubber(),
				endpoint
			).data[0];
			expect(real.media).toBe("GE");
			expect(real.uplink_remote_port).toBe(5);
			expect(real.netmask).toBe("255.255.255.0");
		}
	);

	test("a numeric string, a boolean string and an IPv4 under a key without a rule are kept in shape", () => {
		const out = scrub({ data: [{ media: "1000", uplink_remote_port: "7", netmask: "192.0.2.9" }] }, createScrubber(), "legacy-devices")
			.data[0];
		expect(out.media).toBe("1000");
		expect(out.uplink_remote_port).toBe("7");
		expect(out.netmask).toMatch(/^(192\.0\.2|198\.51\.100|203\.0\.113)\./);
	});
});
