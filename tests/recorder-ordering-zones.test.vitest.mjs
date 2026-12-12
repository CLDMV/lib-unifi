/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/recorder-ordering-zones.test.vitest.mjs
 *	@Date: 2026-12-12T06:14:55-08:00 (1797084895)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T06:14:55-08:00 (1797084895)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The recorder's two reads from lib-unifi#56: the v2 `device` read (singular, under its own name) and the firewall policy
 * ordering, which the Integration API serves only for a zone pair taken from the zones read. Driven by a mock fetch; nothing here
 * touches a network. All planted values are documentation values (RFC 2606 / 5737 / 3849 / 7042); zone ids are patterned UUIDs.
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as recorder from "./recorder.mjs";
import { createScrubber, scrub } from "./helpers/scrub.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "https://192.0.2.1";
const SITE = "example-site";
const SITE_UUID = "d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c";
const ZONE_1 = "7a1b2c3d-0000-4000-8000-0000000000a1";
const ZONE_2 = "7a1b2c3d-0000-4000-8000-0000000000a2";
const ZONE_3 = "7a1b2c3d-0000-4000-8000-0000000000a3";
const CREDENTIALS = { username: "planted-login-user", password: "planted-password-0001", apiKey: "planted-apikey-0001" };
const OFFICIAL = "/proxy/network/integration/v1";
const DEVICE_PATH = `/proxy/network/v2/api/site/${SITE}/device`;
const ORDERING_PATH = `${OFFICIAL}/sites/${SITE_UUID}/firewall/policies/ordering`;
const NO_ZONE_REASON = "no usable zone id from the zones read";
const ORDERING_PATTERN =
	"sites/{siteId}/firewall/policies/ordering?sourceFirewallZoneId={sourceZoneId}&destinationFirewallZoneId={destinationZoneId}";

const P = {
	mac: "00:00:5e:00:53:a1",
	ip: "192.0.2.77",
	host: "planted-host.home.arpa",
	person: "Planted Person Name",
	group: "planted_group_zzz"
};
const plantedRow = () => ({ mac: P.mac, ip: P.ip, hostname: P.host, name: P.person, model: "U7PG2", type: "uap" });

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A mock console: the login, the v2 device read, the official sites and zones reads and the ordering read; everything else is a 404. */
function mockFetch({ zones = [ZONE_1, ZONE_2], deviceAnswer, ordering } = {}) {
	const calls = [];
	const fetchMock = async (url, init = {}) => {
		const method = init.method ?? "GET";
		calls.push({ url: String(url), method, init });
		const parsed = new URL(String(url));
		if (method === "POST") {
			return new Response("{}", {
				status: 200,
				headers: { "set-cookie": "TOKEN=planted-session-cookie; path=/; httponly", "x-csrf-token": "planted-csrf-token" }
			});
		}
		if (parsed.pathname === DEVICE_PATH) return json(deviceAnswer ?? [plantedRow()]);
		if (parsed.pathname === `${OFFICIAL}/sites`) return json({ data: [{ id: SITE_UUID, internalReference: SITE, name: "Default" }] });
		if (parsed.pathname === `${OFFICIAL}/sites/${SITE_UUID}/firewall/zones`) {
			return json({ data: zones.map((id) => ({ id, name: P.person, networkIds: [] })) });
		}
		if (parsed.pathname === ORDERING_PATH && ordering === "400") return json({ message: `bad request ${String(url)}` }, 400);
		// A transport failure whose message holds the full URL, as undici's can.
		if (parsed.pathname === ORDERING_PATH && ordering === "throw") throw new TypeError(`fetch failed for ${String(url)}`);
		if (parsed.pathname === ORDERING_PATH) {
			return json({ orderedFirewallPolicyIds: { beforeSystemDefined: [ZONE_3], afterSystemDefined: [] } });
		}
		return new Response("not found", { status: 404 });
	};
	return { fetch: fetchMock, calls };
}

let scratch;
beforeEach(() => {
	mkdirSync(join(root, "tmp"), { recursive: true });
	scratch = mkdtempSync(join(root, "tmp", "recorder-ordering-zones-"));
});
afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

const run = async (options = {}) => {
	const { fetch, calls } = mockFetch(options);
	const outDir = join(scratch, "out");
	const lines = [];
	const requests = await recorder.record({
		fetch,
		baseUrl: BASE,
		site: SITE,
		credentials: CREDENTIALS,
		outDir,
		log: (line) => lines.push(String(line))
	});
	return { requests, calls, outDir, lines };
};
const readJson = (outDir, file) => JSON.parse(readFileSync(join(outDir, file), "utf8"));
const orderingRequests = (requests) => requests.filter((r) => r.pattern === ORDERING_PATTERN);
/** Every file the run wrote, as [name, text]. */
const written = (outDir) => readdirSync(outDir).map((file) => [file, readFileSync(join(outDir, file), "utf8")]);

describe("the v2 device read (singular)", () => {
	test("is one GET on the legacy lane, under its own pattern, with no query and no body", async () => {
		const { requests, calls } = await run();
		const mine = requests.filter((r) => r.pattern === "v2/api/site/{site}/device");
		expect(mine).toHaveLength(1);
		expect(mine[0]).toMatchObject({ method: "GET", lane: "legacy" });
		expect(new URL(mine[0].url).pathname).toBe(DEVICE_PATH);
		expect(new URL(mine[0].url).search).toBe("");
		const call = calls.find((c) => new URL(c.url).pathname === DEVICE_PATH);
		expect(call.method).toBe("GET");
		expect(call.init.body).toBeUndefined();
		expect(
			Object.keys(call.init.headers)
				.map((k) => k.toLowerCase())
				.sort()
		).toEqual(["accept", "cookie", "x-csrf-token"]);
	});

	test("is recorded as legacy-v2-device and the plural read stays its own", async () => {
		const { outDir } = await run();
		const index = readJson(outDir, "index.json");
		expect(index.reads.filter((r) => r.name === "legacy-v2-device")).toEqual([
			expect.objectContaining({ method: "GET", lane: "legacy", pattern: "v2/api/site/{site}/device", status: "recorded" })
		]);
		expect(index.reads.find((r) => r.name === "legacy-v2-devices")).toMatchObject({ pattern: "v2/api/site/{site}/devices" });
		expect(readJson(outDir, "legacy-v2-device.json")).toHaveLength(1);
	});

	test("is scrubbed as legacy-v2-devices is: no planted identifier, keys kept", async () => {
		const { outDir } = await run();
		const text = readFileSync(join(outDir, "legacy-v2-device.json"), "utf8");
		for (const value of [P.mac, P.ip, P.host, P.person]) expect(text.includes(value), `kept ${value}`).toBe(false);
		const [row] = JSON.parse(text);
		for (const key of ["mac", "ip", "hostname", "name", "model", "type"]) expect(row, key).toHaveProperty(key);
	});

	test("a grouped answer keeps known group names and renames the others group_N", async () => {
		const { outDir } = await run({ deviceAnswer: { network_devices: [plantedRow()], [P.group]: [plantedRow()] } });
		const out = readJson(outDir, "legacy-v2-device.json");
		expect(Object.keys(out).filter((k) => k !== "_source")).toEqual(["network_devices", "group_1"]);
		expect(JSON.stringify(out).includes(P.group)).toBe(false);
	});

	test("a refused read is recorded as failed and the run goes on", async () => {
		const { fetch } = mockFetch();
		const outDir = join(scratch, "out");
		const refusing = async (url, init) =>
			new URL(String(url)).pathname === DEVICE_PATH ? new Response("{}", { status: 404 }) : fetch(url, init);
		await recorder.record({ fetch: refusing, baseUrl: BASE, site: SITE, credentials: CREDENTIALS, outDir, log: () => {} });
		const index = readJson(outDir, "index.json");
		expect(index.reads.find((r) => r.name === "legacy-v2-device")).toMatchObject({ status: "failed", reason: "http 404" });
		expect(index.reads.find((r) => r.name === "official-firewall-policy-ordering")).toMatchObject({ status: "recorded" });
	});
});

describe("the v2 device capture is scrubbed as the plural one is", () => {
	const PLANT = "planted free text zzz";
	/** One hostile row: free text under enum, flag, id and unruled keys, an unknown key, and a secret. */
	const hostileRow = () => ({
		_id: PLANT,
		mac: P.mac,
		ip: P.ip,
		hostname: P.host,
		name: P.person,
		type: PLANT,
		state: PLANT,
		blocked: PLANT,
		media: PLANT,
		latency: PLANT,
		version: PLANT,
		x_unknown_key: PLANT,
		x_secret: PLANT
	});
	const answers = () => [
		[hostileRow()],
		{ network_devices: [hostileRow()], "Planted Group Name Zzz": [hostileRow()], site_hostname: PLANT }
	];

	test.each([0, 1])("answer %i: both names give equal output with none of the planted text", (n) => {
		const single = scrub(answers()[n], createScrubber(), "legacy-v2-device");
		const plural = scrub(answers()[n], createScrubber(), "legacy-v2-devices");
		expect(single).toEqual(plural);
		const text = JSON.stringify(single);
		for (const planted of [PLANT, P.mac, P.ip, P.host, P.person, "Planted Group Name"]) expect(text.includes(planted), planted).toBe(false);
		expect(text).not.toContain("x_unknown_key");
		expect(text).not.toContain("site_hostname");
	});

	test("an unknown group name is renamed group_1 and a known one is kept", () => {
		const out = scrub(answers()[1], createScrubber(), "legacy-v2-device");
		expect(Object.keys(out)).toEqual(["network_devices", "group_1"]);
		expect(out.group_1).toHaveLength(1);
	});
});

describe("the firewall policy ordering read", () => {
	test("is asked for with the first two zones of the zones read", async () => {
		const { requests, calls } = await run({ zones: [ZONE_1, ZONE_2, ZONE_3] });
		const mine = orderingRequests(requests);
		expect(mine).toHaveLength(1);
		expect(mine[0]).toMatchObject({ method: "GET", lane: "official" });
		const url = new URL(mine[0].url);
		expect(url.pathname).toBe(ORDERING_PATH);
		expect([...url.searchParams.entries()]).toEqual([
			["sourceFirewallZoneId", ZONE_1],
			["destinationFirewallZoneId", ZONE_2]
		]);
		const call = calls.find((c) => new URL(c.url).pathname === ORDERING_PATH);
		expect(call.method).toBe("GET");
		expect(call.init.body).toBeUndefined();
		expect(Object.keys(call.init.headers).map((k) => k.toLowerCase())).toContain("x-api-key");
	});

	test("with one zone, the same zone is asked for twice", async () => {
		const { requests } = await run({ zones: [ZONE_1] });
		const [mine] = orderingRequests(requests);
		expect([...new URL(mine.url).searchParams.entries()]).toEqual([
			["sourceFirewallZoneId", ZONE_1],
			["destinationFirewallZoneId", ZONE_1]
		]);
	});

	test("is read after the zones read and is recorded with the pattern, never the ids", async () => {
		const { requests, outDir } = await run();
		const patterns = requests.map((r) => r.pattern);
		expect(patterns.indexOf(ORDERING_PATTERN)).toBeGreaterThan(patterns.indexOf("sites/{siteId}/firewall/zones"));
		const index = readJson(outDir, "index.json");
		expect(index.reads.find((r) => r.name === "official-firewall-policy-ordering")).toMatchObject({
			method: "GET",
			lane: "official",
			pattern: ORDERING_PATTERN,
			status: "recorded"
		});
		expect(readJson(outDir, "official-firewall-policy-ordering.json")).toHaveProperty("orderedFirewallPolicyIds");
	});

	test("with no zones the read is skipped with a reason and nothing is sent for it", async () => {
		const { requests, calls, outDir, lines } = await run({ zones: [] });
		expect(orderingRequests(requests)).toEqual([]);
		expect(calls.some((c) => new URL(c.url).pathname === ORDERING_PATH)).toBe(false);
		const index = readJson(outDir, "index.json");
		const entry = index.reads.find((r) => r.name === "official-firewall-policy-ordering");
		expect(entry).toMatchObject({ method: "GET", lane: "official", pattern: ORDERING_PATTERN, status: "skipped" });
		expect(entry.reason).toBe(NO_ZONE_REASON);
		expect(lines.join("\n")).toContain(`${NO_ZONE_REASON}: the firewall policy ordering read is skipped`);
		// The run still reaches the reads after it.
		expect(index.reads.find((r) => r.name === "official-wans")).toBeTruthy();
	});

	test("a failed zones read also skips it", async () => {
		const { fetch } = mockFetch();
		const outDir = join(scratch, "out");
		const refusing = async (url, init) =>
			new URL(String(url)).pathname.endsWith("/firewall/zones") ? new Response("{}", { status: 500 }) : fetch(url, init);
		await recorder.record({ fetch: refusing, baseUrl: BASE, site: SITE, credentials: CREDENTIALS, outDir, log: () => {} });
		const index = readJson(outDir, "index.json");
		expect(index.reads.find((r) => r.name === "official-firewall-zones")).toMatchObject({ status: "failed" });
		expect(index.reads.find((r) => r.name === "official-firewall-policy-ordering")).toMatchObject({
			status: "skipped",
			reason: NO_ZONE_REASON
		});
	});

	test("zone rows with no usable id also skip it, with the same reason", async () => {
		const { requests, outDir } = await run({ zones: ["bad/zone?x=1", "also bad"] });
		expect(orderingRequests(requests)).toEqual([]);
		expect(readJson(outDir, "index.json").reads.find((r) => r.name === "official-firewall-policy-ordering")).toMatchObject({
			status: "skipped",
			reason: NO_ZONE_REASON
		});
	});

	test("a zone id that is not a plain segment is never put on the wire", async () => {
		const { requests } = await run({ zones: ["bad/zone?x=1", ZONE_2] });
		const [mine] = orderingRequests(requests);
		expect([...new URL(mine.url).searchParams.entries()]).toEqual([
			["sourceFirewallZoneId", ZONE_2],
			["destinationFirewallZoneId", ZONE_2]
		]);
	});

	test.each([
		["a 400", "400"],
		["a thrown error whose message holds the URL", "throw"]
	])(
		"the ordering read answering with %s is one failed read: no zone id, site id or host in index.json or the console",
		async (_label, ordering) => {
			const { requests, outDir, lines } = await run({ ordering });
			expect(orderingRequests(requests)).toHaveLength(1);
			const index = readJson(outDir, "index.json");
			const entry = index.reads.find((r) => r.name === "official-firewall-policy-ordering");
			expect(entry).toMatchObject({ status: "failed", pattern: ORDERING_PATTERN });
			expect(entry.reason).toBe(ordering === "400" ? "http 400" : "error TypeError");
			// The run went on.
			expect(index.reads.find((r) => r.name === "official-wans")).toBeTruthy();
			const output = [
				["index.json", JSON.stringify(index)],
				["console", lines.join("\n")]
			];
			expect(lines.some((line) => line.startsWith("read failed"))).toBe(true);
			for (const [name, text] of output) {
				for (const secret of [ZONE_1, ZONE_2, ZONE_3, SITE_UUID, "192.0.2.1"])
					expect(text.includes(secret), `${name} carries ${secret}`).toBe(false);
			}
		}
	);

	test.each([
		["two zones", [ZONE_1, ZONE_2]],
		["one zone", [ZONE_1]],
		["no zones", []]
	])("%s: no raw zone id is in index.json, a console line or any written file", async (_label, zones) => {
		const { requests, outDir, lines } = await run({ zones });
		// The ids did go out in the request (or, with no zones, the read was skipped), so the files below are checked against a real run.
		const sent = orderingRequests(requests);
		if (zones.length > 0) {
			expect(sent).toHaveLength(1);
			expect(sent[0].url).toContain(zones[0]);
		} else {
			expect(sent).toEqual([]);
			expect(readJson(outDir, "index.json").reads.find((r) => r.name === "official-firewall-policy-ordering")).toMatchObject({
				status: "skipped"
			});
		}
		const output = [...written(outDir).map(([name, text]) => [name, text]), ["console", lines.join("\n")]];
		expect(output.length).toBeGreaterThan(2);
		for (const [name, text] of output) {
			for (const id of [ZONE_1, ZONE_2, ZONE_3]) expect(text.includes(id), `${name} carries ${id}`).toBe(false);
			expect(text.includes("sourceFirewallZoneId=7a"), `${name} carries a query`).toBe(false);
		}
	});

	test("the recorder stays GET-only: the login POST and nothing else that writes", async () => {
		const { calls } = await run();
		expect(calls.filter((c) => c.method !== "GET")).toHaveLength(1);
		expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
	});
});
