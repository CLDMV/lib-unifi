/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/recorder-groups-shapes.test.vitest.mjs
 *	@Date: 2026-12-11T20:51:59-08:00 (1797051119)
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
 * @fileoverview The recorder's grouped v2 answers, the device-key shape rules and the login error line (lib-unifi#49 round 3).
 * Mock fetch only; every planted value is a documentation value (RFC 2606 / 5737 / 7042).
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as recorder from "./recorder.mjs";
import { createScrubber, scrub } from "./helpers/scrub.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "https://192.0.2.1";
const SITE = "example-site";
const CREDENTIALS = { username: "planted-login-user", password: "planted-password-0001", apiKey: null };
const P = {
	mac: "00:00:5e:00:53:a1",
	ip: "192.0.2.77",
	host: "planted-host.home.arpa",
	person: "Planted Person Name",
	serial: "PLANTEDSERIAL9"
};
const GROUPED = ["legacy-v2-devices", "legacy-v2-clients-active", "legacy-v2-clients-history"];

/** One device row in the shape a grouped answer would carry, with identifiers planted into every identifying field. */
const deviceRow = () => ({
	mac: P.mac,
	ip: P.ip,
	name: P.person,
	hostname: P.host,
	model: "U7PG2",
	type: "uap",
	state: "ONLINE",
	note: P.person,
	serial_no: P.serial,
	x_secret: "planted-secret-value"
});

describe("grouped answers: top-level keys holding arrays of objects pass as groups", () => {
	test.each(GROUPED)("%s: both groups keep their devices, scrubbed, and unknown fields inside are dropped", (endpoint) => {
		const stats = {};
		const out = scrub({ network_devices: [deviceRow()], protect_devices: [deviceRow(), deviceRow()] }, createScrubber(), endpoint, stats);
		expect(Object.keys(out)).toEqual(["network_devices", "protect_devices"]);
		expect(out.network_devices).toHaveLength(1);
		expect(out.protect_devices).toHaveLength(2);
		const text = JSON.stringify(out);
		for (const planted of [P.mac, P.ip, P.person, P.host, P.serial, "planted-secret-value"]) {
			expect(text.includes(planted), `${endpoint} kept ${planted}`).toBe(false);
		}
		expect(out.network_devices[0]).not.toHaveProperty("serial_no");
		expect(out.network_devices[0]).not.toHaveProperty("x_secret");
		expect(out.network_devices[0].mac).toMatch(/^00:00:5e:00:53:/);
		expect(stats.droppedTopLevelKeys).toBe(0);
	});

	test.each(GROUPED)("%s: other top-level keys are dropped and counted, never named; unknown group names are renamed", (endpoint) => {
		const stats = {};
		const out = scrub(
			{
				network_devices: [deviceRow()],
				site_hostname: P.host,
				totals: { count: 3 },
				names: [P.person, "another planted name"],
				[P.mac]: [deviceRow()],
				"Planted Group Name": [deviceRow()]
			},
			createScrubber(),
			endpoint,
			stats
		);
		expect(Object.keys(out)).toEqual(["network_devices", "group_1", "group_2"]);
		expect(stats.droppedTopLevelKeys).toBe(3);
		expect(JSON.stringify(out)).not.toContain("site_hostname");
		expect(JSON.stringify(out)).not.toContain("Planted Group Name");
	});

	test("a bare array and a data envelope drop no top-level key", () => {
		const bare = {};
		scrub([deviceRow()], createScrubber(), "legacy-v2-devices", bare);
		const wrapped = {};
		scrub({ data: [deviceRow()], totalCount: 1 }, createScrubber(), "legacy-v2-devices", wrapped);
		expect(bare.droppedTopLevelKeys).toBe(0);
		expect(wrapped.droppedTopLevelKeys).toBe(0);
	});

	test("the other captures do not take groups: their unknown top-level keys are dropped and counted", () => {
		const stats = {};
		const out = scrub({ network_devices: [deviceRow()] }, createScrubber(), "legacy-clients-alluser", stats);
		expect(out).toEqual({});
		expect(stats.droppedTopLevelKeys).toBe(1);
	});
});

describe("grouped answers through the recorder", () => {
	let scratch;
	beforeEach(() => {
		mkdirSync(join(root, "tmp"), { recursive: true });
		scratch = mkdtempSync(join(root, "tmp", "recorder-groups-"));
	});
	afterEach(() => {
		rmSync(scratch, { recursive: true, force: true });
	});

	const run = async (bodies) => {
		const send = async (url, init = {}) => {
			const path = new URL(String(url)).pathname;
			if ((init.method ?? "GET") === "POST") return new Response("{}", { status: 200, headers: { "x-csrf-token": "planted-csrf-token" } });
			if (path in bodies) return new Response(JSON.stringify(bodies[path]), { status: 200 });
			return new Response("not found", { status: 404 });
		};
		const outDir = join(scratch, "out");
		await recorder.record({ fetch: send, baseUrl: BASE, site: SITE, credentials: { ...CREDENTIALS }, outDir, log: () => {} });
		return outDir;
	};
	const readJson = (outDir, file) => JSON.parse(readFileSync(join(outDir, file), "utf8"));
	const DEVICES = `/proxy/network/v2/api/site/${SITE}/devices`;
	const ACTIVE = `/proxy/network/v2/api/site/${SITE}/clients/active`;

	test("a grouped devices answer is recorded with its groups and its dropped-key count", async () => {
		const outDir = await run({ [DEVICES]: { network_devices: [deviceRow()], protect_devices: [deviceRow()], total: 2, site: P.host } });
		const written = readJson(outDir, "legacy-v2-devices.json");
		expect(Object.keys(written).sort()).toEqual(["_source", "network_devices", "protect_devices"]);
		const text = JSON.stringify(written);
		for (const planted of [P.mac, P.ip, P.person, P.host, P.serial]) expect(text.includes(planted), `kept ${planted}`).toBe(false);
		const index = readJson(outDir, "index.json");
		expect(index.reads.find((r) => r.name === "legacy-v2-devices")).toMatchObject({ status: "recorded", droppedTopLevelKeys: 2 });
	});

	test("an answer whose keys are all unknown comes out empty and says why in index.json", async () => {
		const outDir = await run({ [ACTIVE]: { alpha: 1, beta: "planted-text", gamma: { x: 1 } } });
		const written = readJson(outDir, "legacy-v2-clients-active.json");
		expect(Object.keys(written)).toEqual(["_source"]);
		const index = readJson(outDir, "index.json");
		const entry = index.reads.find((r) => r.name === "legacy-v2-clients-active");
		expect(entry.droppedTopLevelKeys).toBe(3);
		expect(JSON.stringify(index).includes("alpha")).toBe(false);
		expect(JSON.stringify(index).includes("planted-text")).toBe(false);
	});

	test("every recorded capture carries the count, a bare array answer carries 0", async () => {
		const outDir = await run({ [ACTIVE]: [deviceRow()] });
		const index = readJson(outDir, "index.json");
		expect(index.reads.find((r) => r.name === "legacy-v2-clients-active")).toMatchObject({ droppedTopLevelKeys: 0 });
		for (const entry of index.reads.filter((r) => r.status === "recorded"))
			expect(typeof entry.droppedTopLevelKeys, entry.name).toBe("number");
		for (const entry of index.reads.filter((r) => r.status !== "recorded"))
			expect(entry, entry.name).not.toHaveProperty("droppedTopLevelKeys");
	});
});

describe("device keys: a value that does not fit its key is replaced, real-shaped ones are kept", () => {
	const DEVICE_ENDPOINTS = ["legacy-devices", "legacy-v2-devices", "official-devices", "legacy-device-detail", "official-device-detail"];
	const BAD = {
		model: "Planted Person Model",
		features: ["planted feature words"],
		connector: "planted conn x",
		gateway: "planted gateway text",
		dns1: "planted dns one",
		dns2: "planted dns two",
		configurationId: "planted-config-id",
		state: "planted state words",
		standard: "planted std words",
		txPowerMode: "planted tx words",
		wlanStandard: "planted wlan words",
		type: "planted type words",
		firmwareVersion: "planted fw words",
		version: "planted ver words",
		deviceId: "planted-device-id",
		ip: "planted ip words",
		ipAddress: "planted ipaddr words",
		mac: "planted mac words",
		macAddress: "planted macaddr words",
		adoptedAt: "planted adopted words",
		provisionedAt: "planted provisioned words"
	};

	test.each(DEVICE_ENDPOINTS)("%s: free text under the shaped device keys never survives", (endpoint) => {
		const out = scrub({ data: [BAD, { config_network: { ...BAD } }] }, createScrubber(), endpoint);
		const text = JSON.stringify(out);
		for (const value of Object.values(BAD).flat()) expect(text.includes(value), `${endpoint} kept ${value}`).toBe(false);
	});

	test.each(DEVICE_ENDPOINTS)("%s: model codes, enums, version strings, flags and addresses come through", (endpoint) => {
		const row = {
			model: "USW-Pro-24-PoE",
			type: "uap",
			state: "ONLINE",
			features: ["accessPoint", "switching"],
			connector: "RJ45",
			standard: "802.11ax",
			wlanStandard: "AX",
			txPowerMode: "AUTO",
			firmwareVersion: "7.1.26",
			version: "7.1.26",
			ip: "192.0.2.10",
			ipAddress: "192.0.2.10",
			gateway: "192.0.2.1",
			dns1: "198.51.100.53",
			dns2: "198.51.100.54"
		};
		const out = scrub({ data: [row] }, createScrubber(), endpoint).data[0];
		for (const key of [
			"model",
			"type",
			"state",
			"features",
			"connector",
			"standard",
			"wlanStandard",
			"txPowerMode",
			"firmwareVersion",
			"version"
		]) {
			if (key in out) expect(out[key], `${endpoint} ${key}`).toEqual(row[key]);
		}
		for (const key of ["ip", "ipAddress", "gateway", "dns1", "dns2"]) {
			if (key in out) expect(out[key], `${endpoint} ${key}`).toMatch(/^(192\.0\.2|198\.51\.100|203\.0\.113)\./);
		}
		expect(Object.keys(out).length).toBeGreaterThan(5);
	});
});

describe("the login error line never names the console (N3)", () => {
	test("describeError gives the name, the code and a fixed reason, never the message", () => {
		const err = Object.assign(new TypeError(`connect ECONNREFUSED ${P.ip}:443 (${P.host})`), { code: "ECONNREFUSED" });
		const line = recorder.describeError(err);
		expect(line).toContain("TypeError");
		expect(line).toContain("ECONNREFUSED");
		expect(line.includes(P.ip)).toBe(false);
		expect(line.includes(P.host)).toBe(false);
	});

	test("describeError reads the code off the cause too, and copes with a non-error", () => {
		const err = new TypeError(`fetch failed for https://${P.host}/api/auth/login`, {
			cause: Object.assign(new Error(P.host), { code: "ENOTFOUND" })
		});
		expect(recorder.describeError(err)).toContain("ENOTFOUND");
		expect(recorder.describeError(err).includes(P.host)).toBe(false);
		expect(recorder.describeError(`raw ${P.host}`).includes(P.host)).toBe(false);
		expect(recorder.describeError(undefined)).toContain("Error");
	});

	test("the recorder's own fixed messages are kept", () => {
		const err = Object.assign(new Error("login failed: 401"), { safe: true });
		expect(recorder.describeError(err)).toBe("login failed: 401");
	});

	test("the CLI prints the line, not the address, when the login connection fails", () => {
		mkdirSync(join(root, "tmp"), { recursive: true });
		const scratch = mkdtempSync(join(root, "tmp", "recorder-login-err-"));
		try {
			const child = spawnSync(
				process.execPath,
				[
					join(root, "tests", "recorder.mjs"),
					"--base-url",
					"https://127.0.0.1:1",
					"--insecure-skip-pin",
					"--out-dir",
					join(scratch, "out")
				],
				{
					env: { PATH: process.env.PATH, UNIFI_USERNAME: CREDENTIALS.username, PASSWORD: CREDENTIALS.password },
					encoding: "utf8",
					timeout: 30000
				}
			);
			const errors = child.stderr.split("\n").filter((line) => !line.startsWith("WARNING"));
			const text = errors.join("\n");
			expect(child.status).toBe(1);
			expect(text.includes("127.0.0.1")).toBe(false);
			expect(text.includes(CREDENTIALS.password)).toBe(false);
			expect(text.trim().length).toBeGreaterThan(0);
		} finally {
			rmSync(scratch, { recursive: true, force: true });
		}
	});
});
