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
import { normalizeBaseUrl } from "../src/lib/config.mjs";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { officialList } from "../src/lib/transport/official.mjs";
import { officialRoutes, legacyRoutes, mockFetch, CONTROLLER, OFFICIAL_ROOT } from "./helpers/routes.mjs";
import { makeCert } from "./helpers/tls-cert.mjs";
import { startTlsServer } from "./helpers/tls-server.mjs";

/**
 * @fileoverview No error, report, result or plan the library hands back quotes text that came from outside: a failure of the
 * fetch is named by its class and its code, an answer body is described by its kind and its length, and a configuration value
 * that is refused shows no secret (a refused address shows its query and fragment, with the values of secret names masked). Every row puts a made-up secret into the outside text and then looks for it in every way a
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

describe("a configuration value that is refused shows no secret", () => {
	const fetch = () => new Response("", { status: 500 });

	test("baseUrl with a query: the query is shown, the value of a secret variable in it is not", async () => {
		const baseUrl = `https://10.0.0.5/?a=1&token=${SECRET}`;
		const err = await outcome(createUnifi({ baseUrl, fetch }));
		expect(err).toMatchObject({ name: "ConfigError", code: "CONFIG_BASE_URL_QUERY" });
		expect(err.message).toContain(`"https://10.0.0.5/?a=1&token=[redacted]"`);
		expectClean(err);
		const identify = await outcome(identifyController({ baseUrl, fetch }));
		expect(identify).toMatchObject({ code: "CONFIG_BASE_URL_QUERY" });
		expect(identify.message).toContain(`?a=1&token=[redacted]`);
		expectClean(identify);
	});

	test("baseUrl with a fragment: the fragment is shown, the value of a secret variable in it is not", async () => {
		const err = await outcome(createUnifi({ baseUrl: `https://10.0.0.5/#a=1&token=${SECRET}`, fetch }));
		expect(err).toMatchObject({ name: "ConfigError", code: "CONFIG_BASE_URL_FRAGMENT" });
		expect(err.message).toContain(`"https://10.0.0.5/#a=1&token=[redacted]"`);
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

	test("officialBase that carries a query: the value is shown, the value of a secret variable in it is not", async () => {
		const err = await outcome(createUnifi({ baseUrl: CONTROLLER, fetch, officialBase: `/integration/v1?a=1&key=${SECRET}` }));
		expect(err).toMatchObject({ name: "ConfigError", code: "CONFIG_OFFICIAL_BASE_INVALID" });
		expect(err.message).toContain(`"/integration/v1?a=1&key=[redacted]"`);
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

describe("a refused address shows its query and fragment, with the values of secret names masked", () => {
	const fetch = () => new Response("", { status: 500 });
	const S = SECRET;
	const BASE = "https://10.0.0.5";

	/** Refuses `baseUrl` through createUnifi and checks the code, the quoted text and that nothing secret is in any printed form. */
	async function expectShown(baseUrl, code, shownText) {
		const err = await outcome(createUnifi({ baseUrl, fetch }));
		expect(err).toMatchObject({ name: "ConfigError", code });
		expect(err.message).toContain(`: ${JSON.stringify(shownText)}`);
		expectClean(err);
		return err;
	}

	const NAMES = [
		"key",
		"token",
		"secret",
		"pass",
		"pwd",
		"auth",
		"session",
		"sig",
		"cred",
		"cookie",
		"jwt",
		"bearer",
		"otp",
		"hmac",
		"psk",
		"unifises",
		"csrf",
		"kennwort",
		"sid",
		"apikey",
		"api_key",
		"X-API-KEY",
		"password",
		"passphrase",
		"authorization",
		"signature",
		"credentials"
	];

	test("a harmless variable stays readable beside a masked one", async () => {
		await expectShown(`${BASE}/?a=1&token=${S}&b=2`, "CONFIG_BASE_URL_QUERY", `${BASE}/?a=1&token=[redacted]&b=2`);
		await expectShown(`${BASE}/#a=1&token=${S}&b=2`, "CONFIG_BASE_URL_FRAGMENT", `${BASE}/#a=1&token=[redacted]&b=2`);
	});

	test("every name on the list is masked, in every message that shows an address", async () => {
		for (const name of NAMES) {
			await expectShown(`${BASE}/?${name}=${S}&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?${name}=[redacted]&ok=1`);
			await expectShown(`${BASE}/#${name}=${S}&ok=1`, "CONFIG_BASE_URL_FRAGMENT", `${BASE}/#${name}=[redacted]&ok=1`);
		}
	});

	test("a name keeps its spelling, whatever its case", async () => {
		for (const name of ["ToKeN", "API_Key", "X-Api-Key", "SID", "Sid", "PASSWORD"]) {
			await expectShown(`${BASE}/?${name}=${S}`, "CONFIG_BASE_URL_QUERY", `${BASE}/?${name}=[redacted]`);
		}
	});

	test("a name that only starts with sid is harmless: the whole name has to be sid", async () => {
		const err = await outcome(createUnifi({ baseUrl: `${BASE}/?sidebar=plain-value&page=2`, fetch }));
		expect(err).toMatchObject({ name: "ConfigError", code: "CONFIG_BASE_URL_QUERY" });
		expect(err.message).toContain(`: "${BASE}/?sidebar=plain-value&page=2"`);
	});

	test("an encoded name is masked", async () => {
		for (const name of ["to%6Ben", "%74oken", "%54OKEN", "t%6fk%65n", "%EF%BD%94%EF%BD%8F%EF%BD%8B%EF%BD%85%EF%BD%8E"]) {
			await expectShown(`${BASE}/?${name}=${S}&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?${name}=[redacted]&ok=1`);
		}
	});

	test("a name encoded twice or more is masked", async () => {
		for (const name of ["to%256Ben", "to%25256Ben", "%2574oken", "%252574oken"]) {
			await expectShown(`${BASE}/?${name}=${S}&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?${name}=[redacted]&ok=1`);
		}
	});

	test("a name in full-width letters is masked", async () => {
		await expectShown(`${BASE}/?ｔｏｋｅｎ=${S}&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?ｔｏｋｅｎ=[redacted]&ok=1`);
	});

	test("a name with separators between its letters is masked", async () => {
		for (const name of ["to-ken", "to_ken", "to+ken", "to.ken", "to%20ken", "to%2Bken", "pass-word", "t.o.k.e.n"]) {
			await expectShown(`${BASE}/?${name}=${S}&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?${name}=[redacted]&ok=1`);
		}
	});

	test("tabs and line breaks are dropped before the name is read and before the length is counted", async () => {
		await expectShown(`${BASE}/?to\tken=${S}&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?token=[redacted]&ok=1`);
		await expectShown(`${BASE}/?to\r\nken=${S}`, "CONFIG_BASE_URL_QUERY", `${BASE}/?token=[redacted]`);
		await expectShown(`${BASE}/?abcdefghi\tjklmnopqrs`, "CONFIG_BASE_URL_QUERY", `${BASE}/?abcdefghijklmnopqrs`);
	});

	test("a name that cannot be decoded has its value masked", async () => {
		for (const name of ["%E0%A4%A", "to%zzken", "%ff", "100%", "%C3%28"]) {
			await expectShown(`${BASE}/?${name}=${S}&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?${name}=[redacted]&ok=1`);
		}
	});

	test("a harmless variable whose value carries a secret one has its whole value masked", async () => {
		const inner = `https://example.com/?token=${S}`;
		await expectShown(`${BASE}/?next=${encodeURIComponent(inner)}&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?next=[redacted]&ok=1`);
		await expectShown(
			`${BASE}/?next=${encodeURIComponent(encodeURIComponent(inner))}&ok=1`,
			"CONFIG_BASE_URL_QUERY",
			`${BASE}/?next=[redacted]&ok=1`
		);
		await expectShown(`${BASE}/?next=${inner}&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?next=https://example.com/?token=[redacted]&ok=1`);
		await expectShown(`${BASE}/?next=a%26token%3D${S}&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?next=[redacted]&ok=1`);
		await expectShown(`${BASE}/#next=${encodeURIComponent(inner)}`, "CONFIG_BASE_URL_FRAGMENT", `${BASE}/#next=[redacted]`);
	});

	test("a value runs from the first = to the next separator, and every repeat is masked", async () => {
		await expectShown(`${BASE}/?token=a=b&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?token=[redacted]&ok=1`);
		await expectShown(`${BASE}/?token=a%26b%3Dc&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?token=[redacted]&ok=1`);
		await expectShown(
			`${BASE}/?token=${S}1&token=${S}2&ok=1&token=${S}3`,
			"CONFIG_BASE_URL_QUERY",
			`${BASE}/?token=[redacted]&token=[redacted]&ok=1&token=[redacted]`
		);
		await expectShown(`${BASE}/?token=&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?token=&ok=1`);
		await expectShown(`${BASE}/?token%3D${S}=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?[redacted]`);
		await expectShown(`${BASE}/%3Ftoken%3D${S}=1`, "CONFIG_BASE_URL_PATH", `${BASE}/[redacted]`);
	});

	test("& ; ? and # all separate variables", async () => {
		await expectShown(`${BASE}/?a=1;token=${S}`, "CONFIG_BASE_URL_QUERY", `${BASE}/?a=1;token=[redacted]`);
		await expectShown(`${BASE}/?a=1?token=${S}`, "CONFIG_BASE_URL_QUERY", `${BASE}/?a=1?token=[redacted]`);
		await expectShown(`${BASE}/?a=1#token=${S}`, "CONFIG_BASE_URL_QUERY", `${BASE}/?a=1#token=[redacted]`);
		await expectShown(`${BASE}/#token=${S}`, "CONFIG_BASE_URL_FRAGMENT", `${BASE}/#token=[redacted]`);
		await expectShown(`${BASE}/#/page?token=${S}`, "CONFIG_BASE_URL_FRAGMENT", `${BASE}/#/page?token=[redacted]`);
		await expectShown(`${BASE}/#a=1;token=${S}&ok=2`, "CONFIG_BASE_URL_FRAGMENT", `${BASE}/#a=1;token=[redacted]&ok=2`);
	});

	test("an encoded = or separator in the name part masks the whole part", async () => {
		await expectShown(`${BASE}/?token%3D${S}&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?[redacted]&ok=1`);
		await expectShown(`${BASE}/?token%3Dabc&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?[redacted]&ok=1`);
		await expectShown(`${BASE}/?to%6Ben%3D${S}&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?[redacted]&ok=1`);
		await expectShown(`${BASE}/?a%26token%3D${S}&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?[redacted]&ok=1`);
		await expectShown(`${BASE}/?a%3D1&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?a%3D1&ok=1`);
	});

	test("an encoded ? or # in the path starts a part of its own, in the path and the scheme messages", async () => {
		await expectShown(`${BASE}/%3Ftoken%3D${S}`, "CONFIG_BASE_URL_PATH", `${BASE}/[redacted]`);
		await expectShown(`${BASE}/%253Ftoken%253D${S}`, "CONFIG_BASE_URL_PATH", `${BASE}/[redacted]`);
		await expectShown(`${BASE}/%23token%3D${S}`, "CONFIG_BASE_URL_PATH", `${BASE}/[redacted]`);
		await expectShown(`${BASE}/some/path`, "CONFIG_BASE_URL_PATH", `${BASE}/some/path`);
		await expectShown(`${BASE}/%3Fa%3D1`, "CONFIG_BASE_URL_PATH", `${BASE}/%3Fa%3D1`);
		await expectShown(`http://10.0.0.5/%3Ftoken%3D${S}`, "CONFIG_BASE_URL_SCHEME", "http://10.0.0.5/[redacted]");
		await expectShown("http://10.0.0.5", "CONFIG_BASE_URL_SCHEME", "http://10.0.0.5");
	});

	test("an encoded ? or # in a mix of encodings is found in the path, and a full-width = is read as an =", async () => {
		await expectShown(`${BASE}/%25%33Ftoken=${S}`, "CONFIG_BASE_URL_PATH", `${BASE}/[redacted]`);
		await expectShown(`${BASE}/%25%32%33token%3D${S}`, "CONFIG_BASE_URL_PATH", `${BASE}/[redacted]`);
		await expectShown(`${BASE}/?token\uFF1D${S}&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?[redacted]&ok=1`);
		await expectShown(`${BASE}/?a=token\uFF1D${S}&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?a=[redacted]&ok=1`);
		await expectShown(`${BASE}/?a=token%EF%BC%9D${S}`, "CONFIG_BASE_URL_QUERY", `${BASE}/?a=[redacted]`);
	});

	test("a full-width ? or # in the path starts a part, and an = inside an encoded name part is looked at", async () => {
		await expectShown(`${BASE}/p%EF%BC%9Ftoken=${S}`, "CONFIG_BASE_URL_PATH", `${BASE}/p[redacted]`);
		await expectShown(`${BASE}/p\uFF1Ftoken=${S}`, "CONFIG_BASE_URL_PATH", `${BASE}/p[redacted]`);
		await expectShown(`${BASE}/p\u2047token=${S}`, "CONFIG_BASE_URL_PATH", `${BASE}/p[redacted]`);
		await expectShown(`${BASE}/p\u2049token=${S}`, "CONFIG_BASE_URL_PATH", `${BASE}/p[redacted]`);
		await expectShown(`${BASE}/%E2%81%89token=${S}`, "CONFIG_BASE_URL_PATH", `${BASE}/[redacted]`);
		await expectShown(`${BASE}/%252525EF%252525BC%2525259Ftoken=${S}`, "CONFIG_BASE_URL_PATH", `${BASE}/[redacted]`);
		await expectShown(`${BASE}/p\uFF03token=${S}`, "CONFIG_BASE_URL_PATH", `${BASE}/p[redacted]`);
		// With the = encoded too, only the search for the hidden start finds the variable.
		await expectShown(`${BASE}/%E2%81%89token%3D${S}`, "CONFIG_BASE_URL_PATH", `${BASE}/[redacted]`);
		await expectShown(`${BASE}/%252525EF%252525BC%2525259Ftoken%3D${S}`, "CONFIG_BASE_URL_PATH", `${BASE}/[redacted]`);
		await expectShown(`${BASE}/?a%3Dtoken%3D${S}`, "CONFIG_BASE_URL_QUERY", `${BASE}/?[redacted]`);
		await expectShown(`${BASE}/?a=1%3Dtoken%3D${S}`, "CONFIG_BASE_URL_QUERY", `${BASE}/?a=[redacted]`);
	});

	test("a separator or an = hidden inside a name part masks the value, also for the exact names", async () => {
		for (const name of ["x%26sid", "x%3Fcode", "x%23pin", "x%3Bpw", "x%2526sid", "x\uFF06sid", "x%3Dsid", "x%26ticket", "x%26assertion"]) {
			await expectShown(`${BASE}/?${name}=sk8x&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?[redacted]&ok=1`);
		}
		await expectShown(`${BASE}/#x%26sid=sk8x`, "CONFIG_BASE_URL_FRAGMENT", `${BASE}/#[redacted]`);
	});

	test("a name that hides a separator is masked even when the part ends in its =", async () => {
		await expectShown(`${BASE}/?token%3D${S}=`, "CONFIG_BASE_URL_QUERY", `${BASE}/?[redacted]`);
		await expectShown(`${BASE}/?a%26token%3D${S}=&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?[redacted]&ok=1`);
		await expectShown(`${BASE}/#token\uFF1D${S}=`, "CONFIG_BASE_URL_FRAGMENT", `${BASE}/#[redacted]`);
		await expectShown(`${BASE}/?token=&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?token=&ok=1`);
	});

	test("an = that is followed by a combining slash is still an =", async () => {
		await expectShown(`${BASE}/?token%3D%CC%B8sk8x`, "CONFIG_BASE_URL_QUERY", `${BASE}/?[redacted]`);
		await expectShown(`${BASE}/?token\uFF1D\u0338sk8x`, "CONFIG_BASE_URL_QUERY", `${BASE}/?[redacted]`);
		await expectShown(`${BASE}/?a=x%26token%3D%CC%B8sk8x`, "CONFIG_BASE_URL_QUERY", `${BASE}/?a=[redacted]`);
	});

	test("a long path that hides a ? is masked from its first character that is not plain", async () => {
		const err = await outcome(createUnifi({ baseUrl: `${BASE}/${"a".repeat(3000)}%3Ftoken=${S}`, fetch }));
		expect(err).toMatchObject({ code: "CONFIG_BASE_URL_PATH" });
		expectClean(err);
		expect(err.message).toContain("[redacted]");
		const early = `${BASE}/${"a".repeat(3000)}`;
		await expectShown(`${early}!x%3Ftoken%3D${S}`, "CONFIG_BASE_URL_PATH", `${early}[redacted]`);
	});

	test("an at sign whose digits are escaped again still hides the whole address", async () => {
		const err = await outcome(createUnifi({ baseUrl: `${BASE}/?a=1&who=p%25%34%30q`, fetch }));
		expect(err).toMatchObject({ code: "CONFIG_BASE_URL_QUERY" });
		expect(err.message).toContain(": the address is not shown");
	});

	test("an empty name is no name: the part follows the rule for a part without one", async () => {
		const short = "sk_live_made_1";
		const long = "sk_live_made_up_value_long";
		expect(short.length).toBeLessThan(20);
		expect(long.length).toBeGreaterThanOrEqual(20);
		await expectShown(`${BASE}/?=${short}`, "CONFIG_BASE_URL_QUERY", `${BASE}/?=${short}`);
		await expectShown(`${BASE}/?=${long}`, "CONFIG_BASE_URL_QUERY", `${BASE}/?[redacted]`);
		await expectShown(`${BASE}/?a=1&=${long}`, "CONFIG_BASE_URL_QUERY", `${BASE}/?a=1&[redacted]`);
		await expectShown(`${BASE}/#=${short}`, "CONFIG_BASE_URL_FRAGMENT", `${BASE}/#=${short}`);
		await expectShown(`${BASE}/#=${long}`, "CONFIG_BASE_URL_FRAGMENT", `${BASE}/#[redacted]`);
		await expectShown(`${BASE}/?%3D${long}`, "CONFIG_BASE_URL_QUERY", `${BASE}/?[redacted]`);
		await expectShown(`${BASE}/?%3D${short}`, "CONFIG_BASE_URL_QUERY", `${BASE}/?%3D${short}`);
		await expectShown(`${BASE}/?=a=token=${S}`, "CONFIG_BASE_URL_QUERY", `${BASE}/?[redacted]`);
	});

	test("the exact names sid, pw, code, ticket, assertion and pin are secret only when they are the whole name", async () => {
		for (const name of ["sid", "pw", "code", "ticket", "assertion", "pin", "PW", "Code"]) {
			await expectShown(`${BASE}/?${name}=${S}&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?${name}=[redacted]&ok=1`);
		}
		for (const name of ["pwned", "codec", "pinned", "state", "nonce", "hash"]) {
			await expectShown(`${BASE}/?${name}=plain-value&ok=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?${name}=plain-value&ok=1`);
		}
	});

	test("a part with no name of 19 characters is shown, in the query and in the fragment", async () => {
		const part = "abcdefghijklmnopqrs";
		expect(part).toHaveLength(19);
		await expectShown(`${BASE}/?${part}`, "CONFIG_BASE_URL_QUERY", `${BASE}/?${part}`);
		await expectShown(`${BASE}/?debug&x=1`, "CONFIG_BASE_URL_QUERY", `${BASE}/?debug&x=1`);
		await expectShown(`${BASE}/#${part}`, "CONFIG_BASE_URL_FRAGMENT", `${BASE}/#${part}`);
	});

	test("a part with no name of 20 characters is masked, in the query and in the fragment", async () => {
		const part = "abcdefghijklmnopqrst";
		expect(part).toHaveLength(20);
		await expectShown(`${BASE}/?${part}`, "CONFIG_BASE_URL_QUERY", `${BASE}/?[redacted]`);
		await expectShown(`${BASE}/?x=1&${part}`, "CONFIG_BASE_URL_QUERY", `${BASE}/?x=1&[redacted]`);
		await expectShown(`${BASE}/#${part}`, "CONFIG_BASE_URL_FRAGMENT", `${BASE}/#[redacted]`);
	});

	test("an at sign in any form still hides the whole address, and that is looked at first", async () => {
		for (const at of ["@", "%40", "%2540", "\uFF20", "\uFE6B", "%4\t0"]) {
			for (const [baseUrl, code] of [
				[`${BASE}/?a=1&token=${S}&x=p${at}q`, "CONFIG_BASE_URL_QUERY"],
				[`${BASE}/#a=1&x=p${at}q`, "CONFIG_BASE_URL_FRAGMENT"]
			]) {
				const err = await outcome(createUnifi({ baseUrl, fetch }));
				expect(err).toMatchObject({ name: "ConfigError", code });
				expect(err.message).toContain(": the address is not shown");
				expect(err.message).not.toContain("a=1");
				expectClean(err);
			}
			const official = await outcome(createUnifi({ baseUrl: CONTROLLER, fetch, officialBase: `/v1?a=1&x=p${at}q` }));
			expect(official).toMatchObject({ code: "CONFIG_OFFICIAL_BASE_INVALID" });
			expect(official.message).toContain(": the address is not shown");
		}
	});

	test("officialBase shows its query with the values of secret names masked, and a value that is not a string by its type", async () => {
		const err = await outcome(
			createUnifi({ baseUrl: CONTROLLER, fetch, officialBase: `/v1?a=1;api_key=${S}&next=${encodeURIComponent(`/x?token=${S}`)}` })
		);
		expect(err).toMatchObject({ name: "ConfigError", code: "CONFIG_OFFICIAL_BASE_INVALID" });
		expect(err.message).toContain(`: "/v1?a=1;api_key=[redacted]&next=[redacted]"`);
		expectClean(err);
		const number = await outcome(createUnifi({ baseUrl: CONTROLLER, fetch, officialBase: 5 }));
		expect(number.message).toMatch(/: a number$/);
	});
});

/** The random generator the rows below use: 32-bit state, one step per draw. */
function mulberry32(seed) {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

describe("random addresses: a secret value never shows, a harmless one does", () => {
	const HIDDEN = [
		"token",
		"apikey",
		"api_key",
		"password",
		"X-API-KEY",
		"session",
		"signature",
		"credentials",
		"cookie",
		"jwt",
		"bearer",
		"otp",
		"sid",
		"auth",
		"secret",
		"pwd",
		"pass",
		"key",
		"sig",
		"cred"
	];
	const HARMLESS = ["a", "page", "next", "debug", "view", "redirect", "lang", "sidebar"];
	const MARK = "plain-marker-48c1";
	const AT = ["@", "%40", "%2540", "\uFF20", "\uFE6B"];

	/** One spelling of a name: case, separators between letters, percent-encoding once or twice, full-width letters. */
	function spell(name, rand) {
		let chars = [...name];
		const pick = (list) => list[Math.floor(rand() * list.length)];
		if (rand() < 0.3) chars = chars.map((ch) => (rand() < 0.5 ? ch.toUpperCase() : ch));
		if (rand() < 0.25) chars = chars.flatMap((ch, i) => (i > 0 && rand() < 0.4 ? [pick(["-", "_", "+", ".", "%20"]), ch] : [ch]));
		if (rand() < 0.2) chars = chars.map((ch) => (/[a-z]/i.test(ch) ? String.fromCodePoint(ch.charCodeAt(0) + 0xfee0) : ch));
		const rounds = pick([0, 0, 1, 1, 2]);
		for (let round = 0; round < rounds; round++) {
			chars = chars.map((ch) => (/^[A-Za-z]$/.test(ch) && rand() < 0.5 ? `%${ch.charCodeAt(0).toString(16).toUpperCase()}` : ch));
			if (round > 0) chars = chars.map((ch) => ch.replace(/%(?=[0-9A-F]{2})/g, "%25"));
		}
		return chars.join("");
	}

	function build(rand) {
		const pick = (list) => list[Math.floor(rand() * list.length)];
		const count = 1 + Math.floor(rand() * 4);
		const parts = [];
		let harmless = 0;
		for (let i = 0; i < count; i++) {
			const kind = rand();
			if (kind < 0.4) parts.push(`${spell(pick(HIDDEN), rand)}=${SECRET}${i}`);
			else if (kind < 0.55) {
				const inner = `https://example.com/?${spell(pick(HIDDEN), rand)}=${SECRET}${i}`;
				const times = Math.floor(rand() * 3);
				let value = inner;
				for (let t = 0; t < times; t++) value = encodeURIComponent(value);
				parts.push(`${pick(HARMLESS)}=${value}`);
			} else {
				parts.push(`${pick(HARMLESS)}=${MARK}${i}`);
				harmless++;
			}
		}
		const joined = parts.map((part, i) => (i === 0 ? part : pick(["&", "&", ";"]) + part)).join("");
		const start = pick(["?", "#"]);
		const at = rand() < 0.15 ? pick(AT) : null;
		const tail = at === null ? "" : `&who=p${at}q`;
		return { url: `https://10.0.0.5/${start}${joined}${tail}`, at, harmless };
	}

	test("the generator does not repeat within the draws, and the addresses are many different ones", async () => {
		const probe = mulberry32(20261223);
		const draws = new Set();
		for (let i = 0; i < 20000; i++) draws.add(probe());
		expect(draws.size).toBeGreaterThan(19990);

		const rand = mulberry32(48151623);
		const seen = new Set();
		let hiddenCases = 0;
		let leaks = 0;
		let missing = 0;
		for (let i = 0; i < 4000; i++) {
			const { url, at, harmless } = build(rand);
			seen.add(url);
			let err;
			try {
				normalizeBaseUrl(url);
			} catch (caught) {
				err = caught;
			}
			expect(err).toBeInstanceOf(Error);
			expect(["CONFIG_BASE_URL_QUERY", "CONFIG_BASE_URL_FRAGMENT"]).toContain(err.code);
			expect(printed(err)).not.toContain(SECRET);
			if (at !== null) {
				hiddenCases++;
				expect(err.message).toContain(": the address is not shown");
				expect(printed(err)).not.toContain(MARK);
			} else if (harmless > 0) {
				expect(err.message).toContain(MARK);
			}
			// The same cases through a masker that only looks for plain names: it must be seen to fail, or this run proves nothing.
			const shown = naiveMask(url);
			if (shown.includes(SECRET)) leaks++;
			if (at === null && harmless > 0 && !shown.includes(MARK)) missing++;
		}
		console.log(`address cases: ${seen.size} different, ${hiddenCases} with an at sign, the plain-names-only masker leaked in ${leaks}`);
		expect(seen.size).toBeGreaterThan(3000);
		expect(leaks).toBeGreaterThan(100);
		expect(missing).toBe(0);
	});

	/** A masker with a fault built in: it reads names as they came, with no decoding and no folding. */
	function naiveMask(url) {
		return url.replace(/([?#&;])([^=?#&;]*)=([^?#&;]*)/g, (all, sep, name) =>
			/token|key|secret|pass|auth|session|sig|cred|cookie|jwt|bearer|otp|pwd|^sid$/.test(name) ? `${sep}${name}=[redacted]` : all
		);
	}
});

describe("after a masked part, the parts without a name are masked too, and a path and a page address are read by segment", () => {
	const fetch = () => new Response("", { status: 500 });
	const BASE = "https://10.0.0.5";

	async function expectShown(baseUrl, code, shownText) {
		const err = await outcome(createUnifi({ baseUrl, fetch }));
		expect(err).toMatchObject({ name: "ConfigError", code });
		expect(err.message).toContain(`: ${JSON.stringify(shownText)}`);
		expectClean(err);
	}

	test("a password with an unencoded #, &, ? or ; is masked to its end, in the query and in the fragment", async () => {
		await expectShown(
			`${BASE}/?user=admin&password=Sum#mer1`,
			"CONFIG_BASE_URL_QUERY",
			`${BASE}/?user=admin&password=[redacted]#[redacted]`
		);
		await expectShown(`${BASE}/?password=Sum&mer1&lang=en`, "CONFIG_BASE_URL_QUERY", `${BASE}/?password=[redacted]&[redacted]&lang=en`);
		await expectShown(`${BASE}/?password=a?b;c`, "CONFIG_BASE_URL_QUERY", `${BASE}/?password=[redacted]?[redacted];[redacted]`);
		await expectShown(
			`${BASE}/#user=admin&password=Sum#mer1`,
			"CONFIG_BASE_URL_FRAGMENT",
			`${BASE}/#user=admin&password=[redacted]#[redacted]`
		);
		await expectShown(
			`${BASE}/#password=Sum&mer1;x2&lang=en`,
			"CONFIG_BASE_URL_FRAGMENT",
			`${BASE}/#password=[redacted]&[redacted];[redacted]&lang=en`
		);
	});

	test("a part without a name that does not follow a masked part stays, and so does one after an empty value", async () => {
		await expectShown(`${BASE}/?a=1&debug`, "CONFIG_BASE_URL_QUERY", `${BASE}/?a=1&debug`);
		await expectShown(`${BASE}/#/login`, "CONFIG_BASE_URL_FRAGMENT", `${BASE}/#/login`);
		await expectShown(`${BASE}/?token=&debug`, "CONFIG_BASE_URL_QUERY", `${BASE}/?token=&debug`);
		await expectShown(`${BASE}/?token=abc#dashboard`, "CONFIG_BASE_URL_QUERY", `${BASE}/?token=[redacted]#[redacted]`);
	});

	test("a password in a path segment with an unencoded # is masked to its end", async () => {
		await expectShown(`${BASE}/password=Sum#mer1`, "CONFIG_BASE_URL_FRAGMENT", `${BASE}/password=[redacted]#[redacted]`);
	});

	test("a secret in a path segment is masked, a harmless one and a plain path stay", async () => {
		await expectShown(`${BASE}/token=abc1`, "CONFIG_BASE_URL_PATH", `${BASE}/token=[redacted]`);
		await expectShown(`${BASE}/apikey=abc1/x`, "CONFIG_BASE_URL_PATH", `${BASE}/apikey=[redacted]/x`);
		await expectShown(`${BASE}/site=default/x`, "CONFIG_BASE_URL_PATH", `${BASE}/site=default/x`);
		await expectShown(`${BASE}/some/path`, "CONFIG_BASE_URL_PATH", `${BASE}/some/path`);
	});

	test("a part that starts with a slash is counted per segment: shown under 20, masked from 20", async () => {
		const nineteen = "a".repeat(19);
		const twenty = "a".repeat(20);
		await expectShown(`${BASE}/#/manage/default/dashboard`, "CONFIG_BASE_URL_FRAGMENT", `${BASE}/#/manage/default/dashboard`);
		await expectShown(`${BASE}/#/manage/${nineteen}/x`, "CONFIG_BASE_URL_FRAGMENT", `${BASE}/#/manage/${nineteen}/x`);
		await expectShown(`${BASE}/#/manage/${twenty}/x`, "CONFIG_BASE_URL_FRAGMENT", `${BASE}/#/manage/[redacted]/x`);
		await expectShown(`${BASE}/?/${nineteen}`, "CONFIG_BASE_URL_QUERY", `${BASE}/?/${nineteen}`);
		await expectShown(`${BASE}/?/${twenty}`, "CONFIG_BASE_URL_QUERY", `${BASE}/?/[redacted]`);
		// a part without a leading slash still counts as a whole, however many slashes it holds
		await expectShown(`${BASE}/#manage/default/dashboard`, "CONFIG_BASE_URL_FRAGMENT", `${BASE}/#[redacted]`);
	});

	test("a name behind a page address is masked, also behind a fragment that is shown per segment", async () => {
		await expectShown(`${BASE}/#/x?token=abc1`, "CONFIG_BASE_URL_FRAGMENT", `${BASE}/#/x?token=[redacted]`);
		await expectShown(
			`${BASE}/#/manage/default/dashboard?token=abc1&x=1`,
			"CONFIG_BASE_URL_FRAGMENT",
			`${BASE}/#/manage/default/dashboard?token=[redacted]&x=1`
		);
	});
});

describe("secrets the caller handed over are masked by value, before the address is split", () => {
	const fetch = () => new Response("", { status: 500 });
	const BASE = "https://10.0.0.5";
	const PASSWORD = "Abc#12345";
	const credentials = (password = PASSWORD, apiKey = "made-up-key-77aa11") => ({ apiKey, legacy: { username: "digby", password } });

	async function refused(config, code) {
		const err = await outcome(createUnifi({ fetch, ...config }));
		expect(err).toMatchObject({ name: "ConfigError", code });
		return err;
	}

	test("a password as a short part without a name, as a path segment, and holding &x=y", async () => {
		let err = await refused({ baseUrl: `${BASE}/?${PASSWORD}`, credentials: credentials() }, "CONFIG_BASE_URL_QUERY");
		expect(err.message).toContain(`: "${BASE}/?[redacted]"`);
		expect(printed(err)).not.toContain("12345");
		err = await refused({ baseUrl: `${BASE}/Pw12345x/seg`, credentials: credentials("Pw12345x") }, "CONFIG_BASE_URL_PATH");
		expect(err.message).toContain(`: "${BASE}/[redacted]/seg"`);
		err = await refused({ baseUrl: `${BASE}/?lang=en&Pw&x=y77`, credentials: credentials("Pw&x=y77") }, "CONFIG_BASE_URL_QUERY");
		expect(err.message).toContain(`: "${BASE}/?lang=en&[redacted]"`);
		expect(printed(err)).not.toContain("y77");
	});

	test("a password percent-encoded, in either case of the hex digits", async () => {
		const password = "Ab/c#12 45";
		const upper = encodeURIComponent(password);
		const lower = upper.replace(/%[0-9A-F]{2}/g, (hex) => hex.toLowerCase());
		for (const encoded of [upper, lower]) {
			const err = await refused(
				{ baseUrl: `${BASE}/?note=${encoded}&lang=en`, credentials: credentials(password) },
				"CONFIG_BASE_URL_QUERY"
			);
			expect(err.message).toContain(`: "${BASE}/?note=[redacted]&lang=en"`);
			expect(printed(err)).not.toContain("c%2312");
			expect(printed(err)).not.toContain("c#12");
		}
	});

	test("the API key under a harmless name, and in officialBase", async () => {
		const apiKey = "made-up-key-77aa11";
		let err = await refused(
			{ baseUrl: `${BASE}/?note=${apiKey}&lang=en`, credentials: credentials(PASSWORD, apiKey) },
			"CONFIG_BASE_URL_QUERY"
		);
		expect(err.message).toContain(`: "${BASE}/?note=[redacted]&lang=en"`);
		err = await refused({ baseUrl: BASE, officialBase: `/v1?x=${PASSWORD}`, credentials: credentials() }, "CONFIG_OFFICIAL_BASE_INVALID");
		expect(err.message).toContain(`: "/v1?x=[redacted]"`);
		expect(printed(err)).not.toContain("12345");
	});

	test("a value under four characters is not looked for, and an address without the secret stays the same", async () => {
		let err = await refused({ baseUrl: `${BASE}/?note=abc&lang=en`, credentials: credentials("abc") }, "CONFIG_BASE_URL_QUERY");
		expect(err.message).toContain(`: "${BASE}/?note=abc&lang=en"`);
		err = await refused({ baseUrl: `${BASE}/?a=1&debug`, credentials: credentials() }, "CONFIG_BASE_URL_QUERY");
		expect(err.message).toContain(`: "${BASE}/?a=1&debug"`);
	});

	test("a known secret that is itself a word like token does not take the protection off another value", async () => {
		for (const [query, password, shown] of [
			["password=OtherPw1", "password", "[redacted]=[redacted]"],
			["access_token=abc123", "token", "access_[redacted]=[redacted]"],
			["next=%2Fx%3Ftoken%3Dabc123", "token", "next=[redacted]"]
		]) {
			const err = await refused({ baseUrl: `${BASE}/?${query}`, credentials: credentials(password) }, "CONFIG_BASE_URL_QUERY");
			expect(err.message).toContain(`: "${BASE}/?${shown}"`);
		}
	});

	test("a password the configuration holds only the first half of is masked to its end", async () => {
		const err = await refused({ baseUrl: `${BASE}/?password=Summer#2024`, credentials: credentials("Summer") }, "CONFIG_BASE_URL_QUERY");
		expect(err.message).toContain(`: "${BASE}/?password=[redacted]#[redacted]"`);
	});

	test("a password with half a surrogate pair still gives the ConfigError", async () => {
		const err = await refused({ baseUrl: `${BASE}/?a=1&token=abc1`, credentials: credentials("ab\ud800cd") }, "CONFIG_BASE_URL_QUERY");
		expect(err.message).toContain(`: "${BASE}/?a=1&token=[redacted]"`);
	});

	test("an at sign still hides the whole address, and that is looked at first", async () => {
		const err = await refused({ baseUrl: `${BASE}/?${PASSWORD}&who=p%40q`, credentials: credentials() }, "CONFIG_BASE_URL_QUERY");
		expect(err.message).toContain(": the address is not shown");
	});
});

/** A password built from pieces that can be told apart, joined by the characters an address splits at. */
function passwordFrom(rand, id) {
	const joins = ["#", "&", "?", ";", "!", "x"];
	const pieces = 2 + Math.floor(rand() * 3);
	let password = `mark${id}p0`;
	for (let i = 1; i < pieces; i++) password += `${joins[Math.floor(rand() * joins.length)]}mark${id}p${i}`;
	return password;
}

describe("random addresses with a password that holds separators", () => {
	test("no piece of the password shows, by name or by value, and a harmless variable after it still does", async () => {
		const probe = mulberry32(777001);
		const draws = new Set();
		for (let i = 0; i < 20000; i++) draws.add(probe());
		expect(draws.size).toBeGreaterThan(19990);

		const rand = mulberry32(90210);
		const pick = (list) => list[Math.floor(rand() * list.length)];
		const seen = new Set();
		let oldNameLeaks = 0;
		let plainOnlyLeaks = 0;
		let byName = 0;
		let byValue = 0;
		for (let i = 0; i < 3000; i++) {
			const password = passwordFrom(rand, i);
			const pieces = password.split(/[#&?;!x]/).filter((piece) => piece.startsWith("mark"));
			const start = pick(["?", "#"]);
			if (rand() < 0.5) {
				// by name: an unencoded password under a secret name, a harmless named variable after it
				const url = `https://10.0.0.5/${start}user=admin&password=${password}&lang=en${i}`;
				seen.add(url);
				byName++;
				let err;
				try {
					normalizeBaseUrl(url);
				} catch (caught) {
					err = caught;
				}
				expect(err).toBeInstanceOf(Error);
				for (const piece of pieces) expect(printed(err)).not.toContain(piece);
				expect(err.message).toContain(`lang=en${i}`);
				// the masker that stops at the first separator, as the code did before: it must leak
				const shown = url.replace(/(password=)([^?#&;]*)/, "$1[redacted]");
				if (pieces.some((piece) => shown.includes(piece))) oldNameLeaks++;
			} else {
				// by value: a known password as a part, a path segment or a value, plain or encoded
				const form = pick(["plain", "upper", "lower"]);
				const upper = encodeURIComponent(password);
				const written = form === "plain" ? password : form === "upper" ? upper : upper.replace(/%[0-9A-F]{2}/g, (hex) => hex.toLowerCase());
				const where = pick(["part", "value", "segment"]);
				const url =
					where === "part"
						? `https://10.0.0.5/${start}${written}`
						: where === "value"
							? `https://10.0.0.5/${start}note=${written}&lang=en${i}`
							: `https://10.0.0.5/${written}/seg${i}`;
				seen.add(url);
				byValue++;
				let err;
				try {
					normalizeBaseUrl(url, [password]);
				} catch (caught) {
					err = caught;
				}
				expect(err).toBeInstanceOf(Error);
				expect(err.code).toMatch(/^CONFIG_BASE_URL_/);
				for (const piece of pieces) expect(printed(err)).not.toContain(piece);
				if (where === "value") expect(err.message).toContain(`lang=en${i}`);
				// the masker that looks for the plain value only: it must leak on the encoded forms
				const shown = url.split(password).join("[redacted]");
				if (form !== "plain" && /[#&?;]/.test(password) && pieces.some((piece) => shown.includes(piece))) plainOnlyLeaks++;
			}
		}
		console.log(
			`password cases: ${seen.size} different (${byName} by name, ${byValue} by value), the old masker leaked in ${oldNameLeaks}, the plain-value masker in ${plainOnlyLeaks}`
		);
		expect(seen.size).toBeGreaterThan(2900);
		expect(oldNameLeaks).toBeGreaterThan(100);
		expect(plainOnlyLeaks).toBeGreaterThan(100);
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
