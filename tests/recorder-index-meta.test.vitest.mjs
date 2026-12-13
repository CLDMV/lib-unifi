/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/recorder-index-meta.test.vitest.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T16:57:51-08:00 (1797123471)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview What both recorder modes (tests/recorder.mjs) put in `index.json` about the run itself (CLDMV/lib-unifi#69): the
 * Network version, digits and dots only, read by the library's own precedence; the account's role as `view-only`, `admin` or
 * `unknown`, never the role's own name; and the list of files this run wrote, so a run as another account cannot mix silently with
 * older files. Driven by a mock fetch; nothing here touches a network. All planted values are documentation values.
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as recorder from "./recorder.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "https://192.0.2.1";
const SITE = "example-site";
const CREDENTIALS = { username: "planted-login-user", password: "planted-password-0001", apiKey: "planted-apikey-0001" };

const P = {
	mac: "00:00:5e:00:53:a1",
	ip: "192.0.2.77",
	host: "planted-host.home.arpa",
	person: "Planted Person Name",
	role: "planted-role-name",
	hex24: "abcdef0123456789abcdef01"
};

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const row = (extra = {}) => ({ _id: P.hex24, name: "default", role: "admin", desc: P.person, ...extra });

/**
 * The legacy reads the meta comes from, each overridable. Everything else the recorder asks is a 404, so the run is small and the
 * meta's sources are exact.
 */
function mockFetch({
	sysinfo = [{ version: "9.3.43", hostname: P.host }],
	sites = { meta: { rc: "ok" }, data: [row()] },
	status = null,
	info = null,
	overrides = {}
} = {}) {
	const calls = [];
	const fetchMock = async (url, init = {}) => {
		const method = init.method ?? "GET";
		calls.push({ url: String(url), method, init });
		const path = new URL(String(url)).pathname;
		if (method === "POST") return new Response("{}", { status: 200, headers: { "x-csrf-token": "planted-csrf-token" } });
		for (const [needle, body] of Object.entries(overrides)) if (path.includes(needle)) return body;
		if (path.endsWith("/stat/sysinfo") && sysinfo !== null) return json(sysinfo);
		if (path === "/proxy/network/api/stat/sites" && sites !== null) return json(sites);
		if (path === "/proxy/network/status" && status !== null) return json(status);
		if (path === "/proxy/network/integration/v1/info" && info !== null) return json(info);
		return new Response("not found", { status: 404 });
	};
	return { fetch: fetchMock, calls };
}

let scratch;
beforeEach(() => {
	mkdirSync(join(root, "tmp"), { recursive: true });
	scratch = mkdtempSync(join(root, "tmp", "recorder-index-meta-"));
});
afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

const run = async (options = {}) => {
	const { fetch, calls } = mockFetch(options);
	const outDir = join(scratch, "out");
	const requests = await recorder.record({
		fetch,
		baseUrl: BASE,
		site: SITE,
		credentials: { ...CREDENTIALS, ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }) },
		outDir,
		log: () => {}
	});
	return { requests, calls, outDir };
};
const readIndex = (outDir) => JSON.parse(readFileSync(join(outDir, "index.json"), "utf8"));

describe("the Network version in index.json", () => {
	test("digits and dots only, from the library's own precedence (sysinfo first)", async () => {
		const { outDir } = await run();
		expect(readIndex(outDir).network.version).toBe("9.3.43");
	});

	test("sysinfo refusing falls to the sites row, then the status document, then the official info", async () => {
		const { outDir } = await run({ sysinfo: null, sites: { meta: { rc: "ok" }, data: [row({ version: "9.2.10" })] } });
		expect(readIndex(outDir).network.version).toBe("9.2.10");
		const { outDir: outDir2 } = await run({ sysinfo: null, sites: null, status: { meta: { rc: "ok", server_version: "9.1.5" } } });
		expect(readIndex(outDir2).network.version).toBe("9.1.5");
		const { outDir: outDir3 } = await run({ sysinfo: null, sites: null, info: { applicationVersion: "9.0.114" } });
		expect(readIndex(outDir3).network.version).toBe("9.0.114");
	});

	test("no readable version anywhere says unknown", async () => {
		const { outDir } = await run({ sysinfo: [{ hostname: P.host }], sites: null });
		expect(readIndex(outDir).network.version).toBe("unknown");
	});

	test("a version field with no leading dotted number is not read: the next source answers", async () => {
		const { outDir } = await run({ sysinfo: [{ version: P.serial }], sites: { meta: { rc: "ok" }, data: [row({ version: "9.2.10" })] } });
		expect(readIndex(outDir).network.version).toBe("9.2.10");
	});

	test("the official info answers first when there is one", async () => {
		const { outDir } = await run({ info: { applicationVersion: "9.0.114", hostname: P.host } });
		expect(readIndex(outDir).network.version).toBe("9.0.114");
	});

	test("a four-part value looks like an address and is not written (lib-unifi#69 N2)", async () => {
		const { outDir } = await run({ sysinfo: [{ version: "1.2.3.4" }], sites: null });
		expect(readIndex(outDir).network.version).toBe("unknown");
	});

	test("a bare number is not a version (lib-unifi#69 N3)", async () => {
		const { outDir } = await run({ sysinfo: [{ version: "1720000000" }], sites: null });
		expect(readIndex(outDir).network.version).toBe("unknown");
	});

	test("a two-part version is still a version", async () => {
		const { outDir } = await run({ sysinfo: [{ version: "9.3" }], sites: null });
		expect(readIndex(outDir).network.version).toBe("9.3");
	});
});

describe("the account's role in index.json", () => {
	test("the sites read shows it: admin stays admin, view-only spellings map, and the role's own name is never written", async () => {
		const { outDir } = await run({ sites: { meta: { rc: "ok" }, data: [row({ role: "admin" })] } });
		expect(readIndex(outDir).role).toBe("admin");
		const { outDir: outDir2 } = await run({ sites: { meta: { rc: "ok" }, data: [row({ role: "read only" })] } });
		expect(readIndex(outDir2).role).toBe("view-only");
		const { outDir: outDir3 } = await run({ sites: { meta: { rc: "ok" }, data: [row({ role: "view only" })] } });
		expect(readIndex(outDir3).role).toBe("view-only");
	});

	test("a role the mapping does not know is unknown, and its name is not what index.json says", async () => {
		const { outDir } = await run({ sites: { meta: { rc: "ok" }, data: [row({ role: P.role })] } });
		const index = readIndex(outDir);
		expect(index.role).toBe("unknown");
		// The scrubbed answer file keeps its own allow-listed fields as before; the run's own record of the role is the fixed word.
		expect(readFileSync(join(outDir, "index.json"), "utf8").includes(P.role)).toBe(false);
	});

	test("no sites answer means unknown", async () => {
		const { outDir } = await run({ sites: null });
		expect(readIndex(outDir).role).toBe("unknown");
	});

	test("a role of __proto__ or constructor is unknown, not the map's prototype (lib-unifi#69 r2 N-a)", async () => {
		// Own-property lookup: a planted role word that names Object.prototype's own properties must not reach the ROLES map.
		const { outDir } = await run({ sites: { meta: { rc: "ok" }, data: [row({ role: "__proto__" })] } });
		expect(readIndex(outDir).role).toBe("unknown");
		const { outDir: outDir2 } = await run({ sites: { meta: { rc: "ok" }, data: [row({ role: "constructor" })] } });
		expect(readIndex(outDir2).role).toBe("unknown");
	});

	test("the meta is there when the official lane is skipped for want of an API key", async () => {
		const { outDir } = await run({ apiKey: null });
		const index = readIndex(outDir);
		expect(index.network.version).toBe("9.3.43");
		expect(index.role).toBe("admin");
		expect(index.files).toContain("index.json");
	});
});

describe("the files this run wrote", () => {
	test("index.json lists exactly the files of this run, not older ones in the same directory", async () => {
		const outDir = join(scratch, "out");
		mkdirSync(outDir, { recursive: true });
		writeFileSync(join(outDir, "stale-older-run.json"), "{}\n");
		await run();
		const index = readIndex(outDir);
		const thisRun = readdirSync(outDir).filter((file) => file !== "stale-older-run.json");
		expect([...index.files].sort()).toEqual([...thisRun].sort());
		expect(index.files).not.toContain("stale-older-run.json");
		expect(index.files).toContain("index.json");
	});
});

describe("the Protect-only mode's index.json carries the same meta", () => {
	test("version, role and files, from the mode's own reads", async () => {
		const { fetch } = mockFetch();
		const outDir = join(scratch, "out-protect");
		await recorder.recordProtectOnly({
			fetch,
			baseUrl: BASE,
			site: SITE,
			credentials: { ...CREDENTIALS },
			outDir,
			log: () => {}
		});
		const index = JSON.parse(readFileSync(join(outDir, "index.json"), "utf8"));
		expect(index.network.version).toBe("9.3.43");
		expect(index.role).toBe("admin");
		expect(index.files).toEqual(["index.json"]);
	});
});
