/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/error-texts.test.vitest.mjs
 *	@Date: 2026-12-23T09:30:00-08:00 (1798047000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-23T09:30:00-08:00 (1798047000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { beforeEach, describe, expect, test } from "vitest";
import { inspect } from "node:util";
import tls from "node:tls";
import { createUnifi, createPinnedFetch, identifyController } from "@cldmv/lib-unifi";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { officialList } from "../src/lib/transport/official.mjs";
import { officialRoutes, legacyRoutes, mockFetch, CONTROLLER, OFFICIAL_ROOT } from "./helpers/routes.mjs";
import { makeCert } from "./helpers/tls-cert.mjs";
import { startTlsServer } from "./helpers/tls-server.mjs";

/**
 * @fileoverview No error, report, result or plan the library hands back quotes text that came from outside: a failure of the
 * fetch is named by its class and its code, an answer body is described by its kind and its length, and a configuration value
 * that is refused is not echoed. Every row puts a made-up secret into the outside text and then looks for it in every way a
 * caller can print what comes back: message, String, stack, hint, `util.inspect` (also with `showHidden` and `depth: null`),
 * JSON, the whole cause chain, `attempts`, the capability report, results and dry runs. Hand-written rows, made-up secrets and
 * documentation addresses only. The rows that must keep passing as they are live in `error-texts-stays.test.vitest.mjs`.
 */

const SECRET = "made-up-secret-7f3a91";
const KEY = "made-up-key-0001";
const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const MAC = "00:00:5e:00:53:21";
const RECORD_ID = "u9a2b3c4d5e64f7a8b9c0d1e2f3a4b5c";
const NETWORK_ID = "n1a2b3c4d5e64f7a8b9c0d1e2f3a4b5c";

/** Every string and every byte of a value, reached through all its own properties (hidden ones, symbols and the cause chain too). */
function deepText(value) {
	const out = [];
	const seen = new Set();
	const visit = (item, depth) => {
		if (item === null || item === undefined) return;
		if (typeof item === "string") return void out.push(item);
		if (typeof item !== "object" && typeof item !== "function") return void out.push(String(item));
		if (seen.has(item) || depth > 12) return;
		seen.add(item);
		if (ArrayBuffer.isView(item)) {
			const bytes = Buffer.from(item.buffer, item.byteOffset, item.byteLength);
			out.push(bytes.toString("utf8"), bytes.toString("latin1"));
			return;
		}
		for (const key of Reflect.ownKeys(item)) {
			out.push(String(key));
			try {
				visit(item[key], depth + 1);
			} catch {
				// A getter that throws has nothing to print.
			}
		}
	};
	visit(value, 0);
	return out.join("\n");
}

/** Every way a caller can print a value, joined. */
function printed(value) {
	const parts = [];
	const add = (make) => {
		try {
			parts.push(make());
		} catch {
			// A form that cannot print this value prints nothing.
		}
	};
	add(() => String(value));
	add(() => inspect(value));
	add(() => inspect(value, { depth: null }));
	add(() => inspect(value, { showHidden: true, depth: null }));
	add(() => JSON.stringify(value));
	add(() => JSON.stringify(value, Object.getOwnPropertyNames(value ?? {})));
	add(() => deepText(value));
	return parts.join("\n");
}

const expectClean = (value) => expect(printed(value)).not.toContain(SECRET);

/** The error and every `cause` below it. */
function chainOf(err) {
	const out = [];
	for (let item = err; item && out.length < 10; item = item.cause) out.push(item);
	return out;
}

/** What a promise settles with, whichever way it settles. */
const outcome = (promise) =>
	Promise.resolve(promise).then(
		(value) => value,
		(err) => err
	);

/** A fetch failure that quotes the request and the secret, with a system code below it. */
const leak = (init) =>
	Object.assign(new TypeError(`request failed, body was ${String(init?.body ?? "")} token ${SECRET}`), {
		cause: Object.assign(new Error(`connect failed ${SECRET}`), { code: "ECONNREFUSED" })
	});

/** A body that breaks off the way undici reports it: `terminated`, over a parser error that holds the raw bytes. */
const brokenCause = () =>
	Object.assign(new Error(`Parse Error ${SECRET}`), {
		code: "HPE_INVALID_CHUNK_SIZE",
		data: Buffer.from(`password=${SECRET}`),
		rawPacket: Buffer.from(`password=${SECRET}`)
	});
const brokenResponse = (status = 200) =>
	new Response(
		new ReadableStream({
			start(controller) {
				controller.error(new TypeError("terminated", { cause: brokenCause() }));
			}
		}),
		{ status }
	);

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

const isLogin = (url) => new URL(url).pathname.endsWith("/login");

/** A fetch that asks `hook` first; the hook returns a response, throws, or returns undefined to let the base answer. */
function guard(base, hook) {
	const wrapped = async (url, init = {}) => {
		const hit = await hook(String(url), init);
		return hit === undefined ? base(url, init) : hit;
	};
	wrapped.calls = base.calls;
	return wrapped;
}

/** A fetch that lets the probe's first client read through and hands the next one to `answer`. */
function afterProbe(base, answer) {
	let reads = 0;
	return guard(base, (url, init) => {
		if (!/\/stat\/sta$/.test(new URL(url).pathname)) return undefined;
		reads += 1;
		return reads > 1 ? answer(init) : undefined;
	});
}

/** A response whose body fails with `failure` as soon as it is read. */
const failingBody = (failure, status = 200) =>
	new Response(
		new ReadableStream({
			start(controller) {
				controller.error(failure);
			}
		}),
		{ status }
	);

async function withUnifi(config, run) {
	const unifi = await createUnifi({ baseUrl: CONTROLLER, ...config });
	try {
		return await run(unifi);
	} finally {
		await unifi.slothlet.shutdown();
	}
}

/** A legacy record for MAC, with no network id, so a write is one plain request. */
const recordRoute = {
	path: /\/rest\/user$/,
	body: { meta: { rc: "ok" }, data: [{ _id: RECORD_ID, mac: MAC, name: "doc-client" }] }
};
const legacyFetch = () => mockFetch([recordRoute, ...legacyRoutes()]);
const setIp = (unifi, options) => unifi.clients.fixed.ip.set(MAC, "198.51.100.71", options);

describe("a failure of the fetch is named, never quoted", () => {
	test("the UniFi OS login failing: the attempts and the capability report", async () => {
		const fetch = (url, init) => {
			if (new URL(url).pathname === "/api/auth/login") throw leak(init);
			return new Response("", { status: 401 });
		};
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const caps = await unifi.capabilities();
			expect(caps.authError.attempts).toHaveLength(2);
			expect(caps.authError.attempts[0]).toContain("TypeError");
			expect(caps.authError.attempts[0]).toContain("ECONNREFUSED");
			expectClean(caps);
			expectClean(caps.authError);
		});
	});

	test("the legacy login failing: the attempts and the capability report", async () => {
		const fetch = (url, init) => {
			if (new URL(url).pathname === "/api/login") throw leak(init);
			return new Response("", { status: 401 });
		};
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const caps = await unifi.capabilities();
			expect(caps.authError.attempts).toHaveLength(2);
			expect(caps.authError.attempts[1]).toContain("TypeError");
			expect(caps.authError.attempts[1]).toContain("ECONNREFUSED");
			expectClean(caps);
			expectClean(caps.authError);
		});
	});

	test("a legacy request failing: the error, the dry run and the capability report", async () => {
		const base = legacyFetch();
		const fetch = guard(base, (url, init) => {
			if (!isLogin(url) && (init.method ?? "GET") !== "GET") throw leak(init);
			return undefined;
		});
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const err = await outcome(setIp(unifi));
			expect(err).toMatchObject({ name: "TransportError", code: "TRANSPORT_REQUEST_FAILED" });
			expect(err.message).toContain("failed: TypeError (ECONNREFUSED)");
			expect(err.cause).toBeUndefined();
			expectClean(err);
			expectClean(await outcome(setIp(unifi, { dryRun: true })));
			expectClean(await unifi.capabilities());
		});
	});

	test("a legacy read failing: the error a leaf raises carries none of it either", async () => {
		const fetch = afterProbe(legacyFetch(), (init) => {
			throw leak(init);
		});
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const err = await outcome(unifi.clients.list());
			expect(err).toMatchObject({ name: "TransportError", code: "TRANSPORT_REQUEST_FAILED" });
			expect(err.message).toContain("failed: TypeError (ECONNREFUSED)");
			expectClean(err);
			expectClean(await unifi.capabilities());
		});
	});

	test("a code with a slash, as TLS alerts have, is named; a code that is free text is not", async () => {
		const run = async (code) => {
			const fetch = afterProbe(legacyFetch(), () => {
				throw Object.assign(new TypeError(`fetch failed ${SECRET}`), { cause: Object.assign(new Error(`alert ${SECRET}`), { code }) });
			});
			return withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => outcome(unifi.clients.list()));
		};
		const tls = "ERR_SSL_SSL/TLS_ALERT_HANDSHAKE_FAILURE";
		const named = await run(tls);
		expect(named.message).toContain(`failed: TypeError (${tls})`);
		expectClean(named);
		for (const code of [`password is ${SECRET}`, SECRET, "A".repeat(65), "ERR SSL"]) {
			const err = await run(code);
			expect(err.message).toMatch(/failed: TypeError$/);
			expectClean(err);
		}
	});

	test("a code two links down the cause chain is named", async () => {
		const fetch = afterProbe(legacyFetch(), (init) => {
			throw Object.assign(new Error(`wrapped ${SECRET}`), { cause: leak(init) });
		});
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const err = await outcome(unifi.clients.list());
			expect(err.message).toContain("failed: Error (ECONNREFUSED)");
			expectClean(err);
		});
	});

	test("a BatchError carries none of it, and neither does the dry run of the same batch", async () => {
		const base = mockFetch(legacyRoutes({ login: "legacy", sysinfo: null, sites: false }));
		let posts = 0;
		const fetch = guard(base, (url, init) => {
			if (isLogin(url) || (init.method ?? "GET") !== "POST") return undefined;
			posts += 1;
			if (posts === 2) throw leak(init);
			return undefined;
		});
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const rows = [
				{ name: "device-auth-1", x_password: "doc-radius-pass-1", vlan: 20 },
				{ name: "device-auth-2", x_password: "doc-radius-pass-2", vlan: 30 },
				{ name: "device-auth-3", x_password: "doc-radius-pass-3", vlan: 40 }
			];
			const err = await outcome(unifi.radius.users.create(rows));
			expect(err).toMatchObject({ name: "BatchError", code: "BATCH_PARTIAL", failedIndex: 1 });
			expect(err.message).toContain("TypeError (ECONNREFUSED)");
			expectClean(err);
			expectClean(await outcome(unifi.radius.users.create(rows, { dryRun: true })));
		});
	});

	test("the official request failing: the probe's error, and the hint of an official-only refusal", async () => {
		const fetch = (_url, init) => {
			throw leak(init);
		};
		await withUnifi({ fetch, credentials: { apiKey: KEY } }, async (unifi) => {
			const caps = await unifi.capabilities();
			expect(caps.official).toBe(false);
			expect(caps.officialError.message).toContain("failed: TypeError (ECONNREFUSED)");
			expectClean(caps);
			const err = await outcome(unifi.networks.create({ name: "Example" }));
			expect(err).toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
			expect(err.hint).toContain("ECONNREFUSED");
			expectClean(err);
		});
	});

	test("an API key with a line break inside is refused when the instance is created, and the message never holds the key", async () => {
		for (const apiKey of [`${SECRET}\nsecond line`, `${SECRET}\r\nsecond line`, `first line\n${SECRET}`]) {
			const fetch = () => new Response("", { status: 500 });
			const err = await outcome(createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey } }));
			expect(err).toMatchObject({ name: "ConfigError" });
			expect(err.code).toMatch(/^CONFIG_/);
			expectClean(err);
			expect(printed(err)).not.toContain("second line");
			expect(printed(err)).not.toContain("first line");
		}
		const getter = await outcome(
			createUnifi({ baseUrl: CONTROLLER, fetch: () => null, credentials: async () => ({ apiKey: `${SECRET}\nx` }) })
		);
		expect(getter).toMatchObject({ name: "ConfigError" });
		expectClean(getter);
	});

	test("an API key with a character above 255 is refused, and the message holds neither the key nor the character", async () => {
		const err = await outcome(createUnifi({ baseUrl: CONTROLLER, fetch: () => null, credentials: { apiKey: `${SECRET}\u2026` } }));
		expect(err).toMatchObject({ name: "ConfigError", code: "CONFIG_API_KEY_INVALID" });
		expectClean(err);
		expect(printed(err)).not.toContain("\u2026");
	});

	test("an API key with a control character is refused, and the message holds neither the key nor the character", async () => {
		for (const bad of ["\u0007", "\u0000", "\u007f"]) {
			const err = await outcome(createUnifi({ baseUrl: CONTROLLER, fetch: () => null, credentials: { apiKey: `${SECRET}${bad}tail` } }));
			expect(err).toMatchObject({ name: "ConfigError", code: "CONFIG_API_KEY_INVALID" });
			expectClean(err);
			expect(printed(err)).not.toContain(bad);
		}
	});
});

describe("a body that breaks off is a TransportError with fixed text", () => {
	test("legacy: a write whose answer breaks off, with no raw cause", async () => {
		const base = legacyFetch();
		const fetch = guard(base, (url, init) => ((init.method ?? "GET") === "PUT" ? brokenResponse() : undefined));
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const err = await outcome(setIp(unifi));
			expect(err).toMatchObject({ name: "TransportError", code: "TRANSPORT_BODY_READ_FAILED" });
			expect(err.message).toContain("TypeError (HPE_INVALID_CHUNK_SIZE)");
			expect(err.cause).toBeUndefined();
			expectClean(err);
		});
	});

	test("official: a write whose answer breaks off, with no raw cause", async () => {
		const base = mockFetch(officialRoutes());
		const fetch = guard(base, (url, init) => ((init.method ?? "GET") === "POST" ? brokenResponse() : undefined));
		await withUnifi({ fetch, credentials: { apiKey: KEY } }, async (unifi) => {
			const err = await outcome(unifi.networks.create({ name: "Example" }));
			expect(err).toMatchObject({ name: "TransportError", code: "TRANSPORT_BODY_READ_FAILED" });
			expect(err.message).toContain("TypeError (HPE_INVALID_CHUNK_SIZE)");
			expect(err.cause).toBeUndefined();
			expectClean(err);
		});
	});

	test("legacy: a write whose answer breaks off names the request and the status", async () => {
		const base = legacyFetch();
		const fetch = guard(base, (url, init) => ((init.method ?? "GET") === "PUT" ? brokenResponse() : undefined));
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const err = await outcome(setIp(unifi));
			expect(err.message).toMatch(/^PUT \/\S* answered 200, reading the answer failed: TypeError \(HPE_INVALID_CHUNK_SIZE\)$/);
		});
	});

	test("official: a write whose answer breaks off names the request and the status", async () => {
		const base = mockFetch(officialRoutes());
		const fetch = guard(base, (url, init) => ((init.method ?? "GET") === "POST" ? brokenResponse() : undefined));
		await withUnifi({ fetch, credentials: { apiKey: KEY } }, async (unifi) => {
			const err = await outcome(unifi.networks.create({ name: "Example" }));
			expect(err.message).toMatch(/^POST \/\S* answered 200, reading the answer failed: TypeError \(HPE_INVALID_CHUNK_SIZE\)$/);
		});
	});

	test("a read whose answer breaks off is a TransportError with fixed text, with no raw cause", async () => {
		const fetch = afterProbe(legacyFetch(), () => brokenResponse());
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const err = await outcome(unifi.clients.list());
			expect(err).toMatchObject({ name: "TransportError", code: "TRANSPORT_BODY_READ_FAILED" });
			expect(err.cause).toBeUndefined();
			expectClean(err);
			expectClean(await unifi.capabilities());
		});
	});

	test("the RADIUS user list whose body breaks off: plan and apply show nothing of it", async () => {
		const listPath = /\/(radius\/users|rest\/(radiususer|account))$/;
		const base = mockFetch([{ method: "GET", path: listPath, body: { meta: { rc: "ok" }, data: [] } }, ...legacyRoutes({})]);
		let cut = false;
		const fetch = guard(base, (url, init) =>
			cut && (init.method ?? "GET") === "GET" && listPath.test(new URL(url).pathname) ? brokenResponse() : undefined
		);
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const users = [{ name: "user-t", password: "example-pass-t" }];
			const plan = await unifi.radius.users.sync.plan(users);
			cut = true;
			for (const err of [await outcome(unifi.radius.users.sync.plan(users)), await outcome(unifi.radius.users.sync.apply(plan, users))]) {
				expect(err).toMatchObject({ name: "TransportError", code: "TRANSPORT_BODY_READ_FAILED" });
				expect(err.cause).toBeUndefined();
				expectClean(err);
			}
		});
	});

	test("an answer whose body read times out: the class is named, the text is not", async () => {
		const failure = new DOMException(`The operation timed out ${SECRET}`, "TimeoutError");
		const base = legacyFetch();
		const fetch = guard(base, (url, init) => ((init.method ?? "GET") === "PUT" ? failingBody(failure) : undefined));
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const err = await outcome(setIp(unifi));
			expect(err).toMatchObject({ name: "TransportError", code: "TRANSPORT_BODY_READ_FAILED" });
			expect(err.message).toContain("reading the answer failed: TimeoutError");
			expectClean(err);
		});
	});

	test("an error from another package that has a library error's name does not pass as it is", async () => {
		const foreign = Object.assign(new Error(`body was {"x_password":"${SECRET}"}`), { name: "ValidationError", code: "E_BODY" });
		const base = legacyFetch();
		const fetch = guard(base, (url, init) => ((init.method ?? "GET") === "PUT" ? failingBody(foreign) : undefined));
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const err = await outcome(setIp(unifi));
			expect(err).toMatchObject({ name: "TransportError", code: "TRANSPORT_BODY_READ_FAILED" });
			expectClean(err);
		});
	});

	test("devices.ip.apply reports such a write as unknown, not failed", async () => {
		const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
		const T = (n) => `198.51.100.${n}`;
		const idOf = (n) => `b1a2b3c4d5e6f7a8b9c0d1${n.toString(16).padStart(2, "0")}`;
		const network = { type: "static", netmask: "255.255.255.0", gateway: T(1), dns1: T(2), bonding_enabled: false };
		const device = (n) => ({
			_id: idOf(n),
			mac: mac(n),
			ip: T(200 + n),
			name: `R0${n} doc ap`,
			type: "uap",
			model: "U7PG2",
			adopted: true,
			config_network: { ...network, ip: T(200 + n) }
		});
		const rules = {
			sections: [
				{ id: "room", pattern: "\\bR(?<n>\\d{2})\\b", flags: "i", second: "n", ip: { third: 100, fourth: "second", fourthOffset: 40 } }
			],
			ip: { prefix: "198.51" }
		};
		const base = mockFetch([
			{ path: /\/stat\/device$/, body: { meta: { rc: "ok" }, data: [device(1), device(2)] } },
			{
				path: /\/rest\/user$/,
				body: { meta: { rc: "ok" }, data: [1, 2].map((n) => ({ _id: idOf(n), mac: mac(n), name: `doc-client-${n}` })) }
			},
			{ path: /\/stat\/sta$/, body: { meta: { rc: "ok" }, data: [] } },
			{ method: "PUT", path: /\/rest\/user\/[^/]+$/, body: { meta: { rc: "ok" }, data: [] } },
			...legacyRoutes({ devices: false, userRecords: false, sta: false })
		]);
		const fetch = guard(base, (url, init) => ((init.method ?? "GET") === "PUT" && url.endsWith(idOf(1)) ? brokenResponse() : undefined));
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const plan = await unifi.devices.ip.plan(rules);
			const result = await unifi.devices.ip.apply(plan, { batchSize: 1, continueOnError: true });
			const first = result.results.find((entry) => entry.mac === mac(1));
			expect(first).toMatchObject({ status: "unknown", error: { code: "TRANSPORT_BODY_READ_FAILED" } });
			expect(result).toMatchObject({ failed: 0, unknown: 1 });
			expectClean(result);
		});
	});

	test("radius.users.sync.apply reports such a write as unknown, not failed", async () => {
		const base = mockFetch([
			{ method: "GET", path: /\/(radius\/users|rest\/(radiususer|account))$/, body: { meta: { rc: "ok" }, data: [] } },
			...legacyRoutes({})
		]);
		const fetch = guard(base, (url, init) =>
			(init.method ?? "GET") === "POST" && url.includes("/batch_add") ? brokenResponse() : undefined
		);
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const users = [{ name: "user-t", password: "example-pass-t" }];
			const result = await unifi.radius.users.sync.apply(await unifi.radius.users.sync.plan(users), users);
			expect(result).toMatchObject({ failed: 0, unknown: 1 });
			expectClean(result);
		});
	});
});

describe("an answer is described by its kind and its length, not quoted", () => {
	const page = `<html><body>${SECRET}</body></html>`;

	test("legacy: a 200 answer that is not JSON", async () => {
		const base = legacyFetch();
		const fetch = guard(base, (url) => (/\/rest\/user$/.test(new URL(url).pathname) ? new Response(page, { status: 200 }) : undefined));
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const err = await outcome(setIp(unifi));
			const found = chainOf(err).find((item) => item.code === "TRANSPORT_BODY_UNPARSEABLE");
			expect(found).toBeTruthy();
			expect(found.message).toContain(`a web page, ${page.length} characters`);
			expectClean(err);
		});
	});

	test("official: a 200 answer that is not JSON", async () => {
		const text = `not json ${SECRET}`;
		const base = mockFetch(officialRoutes());
		const fetch = guard(base, (url, init) => ((init.method ?? "GET") === "POST" ? new Response(text, { status: 200 }) : undefined));
		await withUnifi({ fetch, credentials: { apiKey: KEY } }, async (unifi) => {
			const err = await outcome(unifi.networks.create({ name: "Example" }));
			expect(err).toMatchObject({ code: "TRANSPORT_BODY_UNPARSEABLE" });
			expect(err.message).toContain(`text, ${text.length} characters`);
			expectClean(err);
		});
	});

	test("legacy: an answer that is not JSON names the method, the path and the status", async () => {
		const page = `<html><body>${SECRET}</body></html>`;
		const base = legacyFetch();
		const fetch = guard(base, (url, init) => ((init.method ?? "GET") === "PUT" ? new Response(page, { status: 502 }) : undefined));
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const err = await outcome(setIp(unifi));
			const found = chainOf(err).find((item) => item.code === "TRANSPORT_BODY_UNPARSEABLE");
			expect(found.message).toMatch(/^PUT \/\S* answered 502, response body is not JSON: a web page, \d+ characters \(not shown\)$/);
			expect(found.message).toContain(`${page.length} characters`);
			expectClean(err);
		});
	});

	test("official: a 2xx answer that is not JSON names the method, the path and the status", async () => {
		const text = `not json ${SECRET}`;
		const base = mockFetch(officialRoutes());
		const fetch = guard(base, (url, init) => ((init.method ?? "GET") === "POST" ? new Response(text, { status: 201 }) : undefined));
		await withUnifi({ fetch, credentials: { apiKey: KEY } }, async (unifi) => {
			const err = await outcome(unifi.networks.create({ name: "Example" }));
			expect(err.message).toMatch(/^POST \/\S* answered 201, response body is not JSON: text, \d+ characters \(not shown\)$/);
		});
	});

	test("legacy error: a JSON body of another shape is described, not reduced to the status", async () => {
		const body = JSON.stringify({ x_password: SECRET, other: 1 });
		const base = legacyFetch();
		const fetch = guard(base, (url, init) => ((init.method ?? "GET") === "PUT" ? new Response(body, { status: 400 }) : undefined));
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const err = await outcome(setIp(unifi));
			expect(err).toMatchObject({ code: "API_ERROR", status: 400 });
			expect(err.message).toContain(`answered 400: JSON of another shape, ${body.length} characters (not shown)`);
			expectClean(err);
		});
	});

	/** Runs an official write that the console answers with `status` and `body`. */
	async function officialRefusal(status, body) {
		const base = mockFetch(officialRoutes());
		const fetch = guard(base, (url, init) => ((init.method ?? "GET") === "POST" ? new Response(body, { status }) : undefined));
		return withUnifi({ fetch, credentials: { apiKey: KEY } }, async (unifi) => outcome(unifi.networks.create({ name: "Example" })));
	}

	test("official error: a web page", async () => {
		const err = await officialRefusal(502, page);
		expect(err).toMatchObject({ name: "ApiError", status: 502 });
		expect(err.message).toContain(`answered 502: a web page, ${page.length} characters (not shown)`);
		expectClean(err);
	});

	test("official error: JSON of another shape", async () => {
		const body = JSON.stringify({ detail: SECRET });
		const err = await officialRefusal(400, body);
		expect(err).toMatchObject({ name: "ApiError", status: 400 });
		expect(err.message).toContain(`answered 400: JSON of another shape, ${body.length} characters (not shown)`);
		expectClean(err);
	});

	test("official error: text", async () => {
		const body = `upstream said ${SECRET}`;
		const err = await officialRefusal(500, body);
		expect(err.message).toContain(`answered 500: text, ${body.length} characters (not shown)`);
		expectClean(err);
	});

	test("official error: an empty body", async () => {
		const err = await officialRefusal(503, "");
		expect(err).toMatchObject({ name: "ApiError", status: 503 });
		expect(err.message).toContain("answered 503: an empty body");
		expectClean(err);
	});

	test("legacy error: the reason phrase of the status line is not used", async () => {
		const reply = () => new Response("{}", { status: 400, statusText: `bad ${SECRET}` });
		const base = legacyFetch();
		const fetch = guard(base, (url, init) => ((init.method ?? "GET") === "PUT" ? reply() : undefined));
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const err = await outcome(setIp(unifi));
			expect(err).toMatchObject({ name: "ApiError", status: 400 });
			expect(err.message).toContain("answered 400");
			expectClean(err);
		});
	});

	test("both write forms refused with such a reason phrase: the attempts of the FixedIpWriteError", async () => {
		const withNetwork = {
			path: /\/rest\/user$/,
			body: { meta: { rc: "ok" }, data: [{ _id: RECORD_ID, mac: MAC, name: "doc-client", network_id: NETWORK_ID }] }
		};
		const base = mockFetch([withNetwork, ...legacyRoutes()]);
		const fetch = guard(base, (url, init) =>
			(init.method ?? "GET") === "PUT" ? new Response("{}", { status: 400, statusText: `bad ${SECRET}` }) : undefined
		);
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const err = await outcome(setIp(unifi));
			expect(err).toMatchObject({ code: "FIXED_IP_WRITE_FAILED" });
			expect(err.attempts).toHaveLength(2);
			expectClean(err);
		});
	});

	test("a page that repeats an id: the message names the position, not the id", async () => {
		const repeat = {
			path: `${OFFICIAL_ROOT}/sites`,
			body: { offset: 0, limit: 200, count: 2, totalCount: 2, data: [{ id: SECRET }, { id: SECRET }] }
		};
		await withUnifi({ fetch: mockFetch([repeat]), credentials: { apiKey: KEY } }, async (unifi) => {
			await unifi.slothlet.context.run({}, async () => {
				const err = await outcome(officialList("sites.list"));
				expect(err).toMatchObject({ code: "TRANSPORT_PAGE_REPEAT" });
				expect(err.message).toContain("item 2");
				expectClean(err);
			});
		});
	});
});

describe("a configuration value that is refused is not echoed", () => {
	const fetch = () => new Response("", { status: 500 });

	test("baseUrl with a query: the origin is shown, the query is not", async () => {
		const err = await outcome(createUnifi({ baseUrl: `https://10.0.0.5/?token=${SECRET}`, fetch }));
		expect(err).toMatchObject({ name: "ConfigError", code: "CONFIG_BASE_URL_QUERY" });
		expect(err.message).toContain("https://10.0.0.5");
		expectClean(err);
		const identify = await outcome(identifyController({ baseUrl: `https://10.0.0.5/?token=${SECRET}`, fetch }));
		expect(identify).toMatchObject({ code: "CONFIG_BASE_URL_QUERY" });
		expectClean(identify);
	});

	test("baseUrl with a fragment: the origin is shown, the fragment is not", async () => {
		const err = await outcome(createUnifi({ baseUrl: `https://10.0.0.5/#token=${SECRET}`, fetch }));
		expect(err).toMatchObject({ name: "ConfigError", code: "CONFIG_BASE_URL_FRAGMENT" });
		expect(err.message).toContain("https://10.0.0.5");
		expectClean(err);
	});

	/** The at sign in every form an address may carry it. */
	const AT_FORMS = ["@", "%40", "%2540", "%252540", "\uFF20", "\uFE6B", "%EF%BC%A0", "%EF%B9%AB", "%4\t0"];
	const expectNoLogin = (err) => {
		for (const part of ["opname", "1234", "pwtail"]) expect(printed(err)).not.toContain(part);
	};

	test("a scheme refusal shows no part of an address that holds an at sign, in any form", async () => {
		for (const at of AT_FORMS) {
			for (const baseUrl of [`http://opname:1234/pwtail${at}console.example.com`, `http://console.example.com/x${at}opname:1234pwtail`]) {
				const err = await outcome(createUnifi({ baseUrl, fetch }));
				expect(err).toMatchObject({ name: "ConfigError", code: "CONFIG_BASE_URL_SCHEME" });
				expectNoLogin(err);
			}
		}
	});

	test("a path refusal shows no part of an address that holds an at sign, in any form", async () => {
		for (const at of AT_FORMS) {
			for (const baseUrl of [`https://opname:1234/pwtail${at}console.example.com`, `https://console.example.com/x${at}opname:1234pwtail`]) {
				const err = await outcome(createUnifi({ baseUrl, fetch }));
				expect(err).toMatchObject({ name: "ConfigError", code: "CONFIG_BASE_URL_PATH" });
				expectNoLogin(err);
			}
		}
	});

	test("a query refusal shows no part of an address that holds an at sign, in any form", async () => {
		for (const at of AT_FORMS) {
			for (const baseUrl of [`https://opname:1234?pwtail${at}console.example.com`, `https://console.example.com?x${at}opname:1234pwtail`]) {
				const err = await outcome(createUnifi({ baseUrl, fetch }));
				expect(err).toMatchObject({ name: "ConfigError", code: "CONFIG_BASE_URL_QUERY" });
				expectNoLogin(err);
			}
		}
	});

	test("a fragment refusal shows no part of an address that holds an at sign, in any form", async () => {
		for (const at of AT_FORMS) {
			for (const baseUrl of [`https://opname:1234#pwtail${at}console.example.com`, `https://console.example.com#x${at}opname:1234pwtail`]) {
				const err = await outcome(createUnifi({ baseUrl, fetch }));
				expect(err).toMatchObject({ name: "ConfigError", code: "CONFIG_BASE_URL_FRAGMENT" });
				expectNoLogin(err);
			}
		}
	});

	test("officialBase that carries a query: the rule is named, the value is not", async () => {
		const err = await outcome(createUnifi({ baseUrl: CONTROLLER, fetch, officialBase: `/integration/v1?key=${SECRET}` }));
		expect(err).toMatchObject({ name: "ConfigError", code: "CONFIG_OFFICIAL_BASE_INVALID" });
		expectClean(err);
	});

	test("an SPKI pin that is not a pin: the index and the length are shown, the value is not", async () => {
		const err = await outcome(createUnifi({ baseUrl: CONTROLLER, tls: { spkiPins: [SECRET] } }));
		expect(err).toMatchObject({ name: "ConfigError", code: "CONFIG_TLS_PIN_INVALID" });
		expect(err.message).toContain("spkiPins[0]");
		expect(err.message).toContain(`${SECRET.length} characters`);
		expectClean(err);
	});
});

describe("the pinned fetch", () => {
	let own;
	const pinned = () => createPinnedFetch({ spkiPins: [own.pin] });
	const withServer = async (handler, run, raw = false) => {
		own ??= makeCert({ cn: "controller.example", sans: ["127.0.0.1", "localhost"] });
		let url;
		let close;
		if (raw) {
			const server = tls.createServer({ cert: own.cert, key: own.key }, (socket) => {
				socket.on("error", () => {});
				socket.once("data", () => socket.end(handler));
			});
			await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
			url = `https://127.0.0.1:${server.address().port}/`;
			close = () => new Promise((resolve) => server.close(resolve));
		} else {
			const server = await startTlsServer({ cert: own.cert, key: own.key, handler });
			url = `${server.url}/`;
			close = () => server.close();
		}
		const client = pinned();
		try {
			return await run(client.fetch, url);
		} finally {
			client.close();
			await close();
		}
	};

	test("an address that does not parse: no cause that holds the address", async () => {
		own ??= makeCert({ cn: "controller.example", sans: ["127.0.0.1", "localhost"] });
		const client = pinned();
		try {
			const err = await outcome(client.fetch(`https//op:${SECRET}@10.0.0.1`));
			expect(err).toBeInstanceOf(TypeError);
			expect(err.message).toBe("Failed to parse URL");
			expectClean(err);
		} finally {
			client.close();
		}
	});

	test("a header value HTTP refuses: a TypeError that does not quote it", async () => {
		own ??= makeCert({ cn: "controller.example", sans: ["127.0.0.1", "localhost"] });
		const client = pinned();
		try {
			const err = await outcome(client.fetch("https://10.0.0.1/", { headers: { "X-Doc": `first\n${SECRET}` } }));
			expect(err).toBeInstanceOf(TypeError);
			expectClean(err);
		} finally {
			client.close();
		}
	});

	test("an encoding it cannot decode: fixed text, not the header value", async () => {
		const handler = (_req, res) => {
			res.setHeader("content-encoding", "made-up-codec-7f3a91");
			res.end("x");
		};
		await withServer(handler, async (fetch, url) => {
			const err = await outcome(fetch(url));
			expect(err).toBeInstanceOf(TypeError);
			expect(err.message).toBe("fetch failed");
			expect(err.cause).toBeInstanceOf(TypeError);
			expect(err.cause.message).toContain("unsupported content-encoding");
			expect(printed(err)).not.toContain("made-up-codec-7f3a91");
		});
	});

	test("an answer that is not HTTP: the cause keeps its code and drops the raw bytes", async () => {
		await withServer(
			`NOT-HTTP password=${SECRET}\r\n\r\n`,
			async (fetch, url) => {
				const err = await outcome(fetch(url));
				expect(err).toBeInstanceOf(TypeError);
				expect(err.message).toBe("fetch failed");
				expect(err.cause).toBeInstanceOf(Error);
				expect(err.cause.code).toMatch(/^HPE_/);
				expect(err.cause.rawPacket).toBeUndefined();
				expectClean(err);
			},
			true
		);
	});

	test("a pin that is not valid: the value is not quoted", () => {
		const attempt = () => createPinnedFetch({ spkiPins: [SECRET] });
		let err;
		try {
			attempt();
		} catch (caught) {
			err = caught;
		}
		expect(err).toMatchObject({ code: "CONFIG_TLS_PIN_INVALID" });
		expectClean(err);
	});
});
