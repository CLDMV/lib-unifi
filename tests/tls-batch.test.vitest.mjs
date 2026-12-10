/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/tls-batch.test.vitest.mjs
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

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { TlsPinError } from "../src/lib/errors.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

/**
 * @fileoverview A pin mismatch in the middle of a batch halts it (CLDMV/lib-unifi#29): `devices.ip.apply`,
 * `radius.users.sync.apply` and `topology.build` stop on a `TlsPinError` whatever `continueOnError` says, report the
 * rows that were not sent as plain failures (not `unknown`) and the rest as not attempted. The mismatch is raised by a
 * wrapper around a mock fetch: the library treats a `TlsPinError` the same wherever it comes from.
 */

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const T = (n) => `198.51.100.${n}`;
const RULES = {
	sections: [
		{ id: "room", pattern: "\\bR(?<n>\\d{2})\\b", flags: "i", second: "n", ip: { third: 100, fourth: "second", fourthOffset: 40 } }
	],
	ip: { prefix: "198.51" }
};
const ok = { meta: { rc: "ok" }, data: [] };

/** A fetch wrapper that raises a pin mismatch for every request `isWrite` accepts. */
function pinMismatchOn(isWrite) {
	return (base) => {
		const wrapped = async (url, init = {}) => {
			if (isWrite(new URL(String(url)), init)) {
				throw new TlsPinError(
					"TLS_PIN_MISMATCH",
					"the TLS key at 192.0.2.1:443 matches none of the 1 configured SPKI pins (observed sha256/doc)",
					{
						observedPin: "sha256/doc",
						host: "192.0.2.1",
						port: 443
					}
				);
			}
			return base(url, init);
		};
		wrapped.calls = base.calls;
		return wrapped;
	};
}

describe("devices.ip.apply", () => {
	const device = (n, name) => ({
		_id: `b1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`,
		mac: mac(n),
		ip: `192.0.2.${n % 250}`,
		name,
		type: "uap",
		model: "U7PG2",
		adopted: true
	});
	const record = (n) => ({ _id: `u1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`, mac: mac(n), name: `doc-client-${n}` });

	async function open(wrap) {
		const base = mockFetch([
			{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: [device(201, "R05 a"), device(202, "R06 b"), device(203, "R07 c")] } },
			{ path: /\/rest\/user$/, body: { meta: { rc: "ok" }, data: [record(201), record(202), record(203)] } },
			{ path: /\/stat\/sta$/, body: { meta: { rc: "ok" }, data: [] } },
			{ method: "PUT", path: /\/rest\/user\/[^/]+$/, body: ok },
			...legacyRoutes({ devices: false, userRecords: false, sta: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch: wrap(base), credentials: LEGACY_CREDS });
		return { unifi, fetch: base };
	}

	test("with continueOnError, the first mismatch still halts: the row failed (not unknown), the rest were not attempted", async () => {
		const { unifi, fetch } = await open(pinMismatchOn((url, init) => init.method === "PUT"));
		const plan = await unifi.devices.ip.plan(RULES);
		const result = await unifi.devices.ip.apply(plan, { batchSize: 1, continueOnError: true });
		expect(result).toMatchObject({ ok: false, applied: 0, failed: 1, unknown: 0, notAttempted: 2 });
		expect(result.results.map((entry) => [entry.mac, entry.status, entry.reason ?? null])).toEqual([
			[mac(201), "failed", null],
			[mac(202), "not-attempted", "halted"],
			[mac(203), "not-attempted", "halted"]
		]);
		expect(result.results[0].error).toMatchObject({ name: "TlsPinError", code: "TLS_PIN_MISMATCH" });
		// No PUT reached the wire: the wrapper refused every one, and nothing retried it.
		expect(fetch.calls.filter((call) => call.method === "PUT")).toHaveLength(0);
		expect(result.results[0].target).toBe(T(45));
		await unifi.slothlet.shutdown();
	});
});

describe("radius.users.sync.apply", () => {
	const existing = {
		_id: "r1a2b3c4d5e6f7a8b9c0d101",
		name: "user-b",
		x_password: "example-pass-b",
		tunnel_type: 13,
		tunnel_medium_type: 6,
		vlan: 30
	};
	const wanted = (name, extra = {}) => ({
		name,
		password: `example-pass-${name.split("-")[1]}`,
		vlan: 20,
		tunnelType: 13,
		tunnelMediumType: 6,
		...extra
	});

	test("with continueOnError, a mismatch on the create batch halts the update that follows", async () => {
		const base = mockFetch([
			{ method: "GET", path: /\/radius\/users$/, body: { meta: { rc: "ok" }, data: [existing] } },
			...legacyRoutes()
		]);
		const wrap = pinMismatchOn((url, init) => init.method === "POST" && /\/radius\/users\/batch_add$/.test(url.pathname));
		const fetch = wrap(base);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const list = [wanted("user-new"), wanted("user-b", { vlan: 40 })];
		const plan = await unifi.radius.users.sync.plan(list);
		const result = await unifi.radius.users.sync.apply(plan, list, { continueOnError: true });
		expect(result.results.map((entry) => [entry.name, entry.status, entry.reason ?? null])).toEqual([
			["user-new", "failed", null],
			["user-b", "not-attempted", "halted"]
		]);
		expect(result.results[0].error).toMatchObject({ name: "TlsPinError", code: "TLS_PIN_MISMATCH" });
		expect(base.calls.filter((call) => call.method === "PUT")).toHaveLength(0);
		await unifi.slothlet.shutdown();
	});
});

describe("topology.build", () => {
	test("a mismatch on a read fails the build instead of leaving a partial tree", async () => {
		const base = mockFetch([...legacyRoutes()]);
		// Armed only after the probe has run and cached, so the mismatch lands on the build's own networks read.
		let armed = false;
		const fetch = pinMismatchOn((url) => armed && /\/rest\/networkconf$/.test(url.pathname))(base);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		armed = true;
		await expect(unifi.topology.build()).rejects.toMatchObject({ name: "TlsPinError", code: "TLS_PIN_MISMATCH" });
		await unifi.slothlet.shutdown();
	});
});
