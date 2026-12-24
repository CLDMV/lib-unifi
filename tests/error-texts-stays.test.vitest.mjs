/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/error-texts-stays.test.vitest.mjs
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
import tls from "node:tls";
import { inspect } from "node:util";
import { createUnifi, createPinnedFetch, identifyController } from "@cldmv/lib-unifi";
import { normalizeConfig } from "../src/lib/config.mjs";
import { TlsPinError } from "../src/lib/errors.mjs";
import { officialList } from "../src/lib/transport/official.mjs";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { officialRoutes, legacyRoutes, mockFetch, CONTROLLER, OFFICIAL_ROOT } from "./helpers/routes.mjs";
import { makeCert } from "./helpers/tls-cert.mjs";
import { startTlsServer } from "./helpers/tls-server.mjs";

/**
 * @fileoverview What the error-text change keeps as it is: the status, the code, the kind of failure and the console's own error
 * text stay in the errors, a pin error still passes through a body read, a key with blanks at its ends is still trimmed, and the
 * refusals that already name only a scheme or a path still do. These rows pass on the sources before the change as well as after it.
 * Made-up secrets and documentation addresses only.
 */

const KEY = "made-up-key-0001";
const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const MAC = "00:00:5e:00:53:21";
const RECORD_ID = "u9a2b3c4d5e64f7a8b9c0d1e2f3a4b5c";

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

const outcome = (promise) =>
	Promise.resolve(promise).then(
		(value) => value,
		(err) => err
	);

function guard(base, hook) {
	const wrapped = async (url, init = {}) => {
		const hit = await hook(String(url), init);
		return hit === undefined ? base(url, init) : hit;
	};
	wrapped.calls = base.calls;
	return wrapped;
}

async function withUnifi(config, run) {
	const unifi = await createUnifi({ baseUrl: CONTROLLER, ...config });
	try {
		return await run(unifi);
	} finally {
		await unifi.slothlet.shutdown();
	}
}

const recordRoute = {
	path: /\/rest\/user$/,
	body: { meta: { rc: "ok" }, data: [{ _id: RECORD_ID, mac: MAC, name: "doc-client" }] }
};
const setIp = (unifi) => unifi.clients.fixed.ip.set(MAC, "198.51.100.71");

describe("what an error keeps", () => {
	test("a request that fails is still a TransportError with its code and a message that says it failed", async () => {
		const base = mockFetch([recordRoute, ...legacyRoutes()]);
		const fetch = guard(base, (url, init) => {
			if ((init.method ?? "GET") === "PUT") throw new Error("socket hang up");
			return undefined;
		});
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const err = await outcome(setIp(unifi));
			expect(err).toMatchObject({ name: "TransportError", code: "TRANSPORT_REQUEST_FAILED" });
			expect(err.message).toContain("failed");
			expect(err.message).toContain("/rest/user/");
		});
	});

	test("an official answer that is not an error object keeps its status and its API_ERROR code", async () => {
		const base = mockFetch(officialRoutes());
		const fetch = guard(base, (url, init) =>
			(init.method ?? "GET") === "POST" ? new Response("<html>502</html>", { status: 502 }) : undefined
		);
		await withUnifi({ fetch, credentials: { apiKey: KEY } }, async (unifi) => {
			const err = await outcome(unifi.networks.create({ name: "Example" }));
			expect(err).toMatchObject({ name: "ApiError", code: "API_ERROR", status: 502, controllerCode: null, method: "POST" });
			expect(err.message).toContain("answered 502");
		});
	});

	test("the console's own error object keeps its code and its sentence", async () => {
		const problem = { statusCode: 404, statusName: "NOT_FOUND", code: "api.not-found", message: "gone" };
		const base = mockFetch(officialRoutes());
		const fetch = guard(base, (url, init) => ((init.method ?? "GET") === "POST" ? Response.json(problem, { status: 404 }) : undefined));
		await withUnifi({ fetch, credentials: { apiKey: KEY } }, async (unifi) => {
			const err = await outcome(unifi.networks.create({ name: "Example" }));
			expect(err).toMatchObject({ name: "ApiError", status: 404, controllerCode: "api.not-found" });
			expect(err.message).toMatch(/ answered 404: gone$/);
		});
	});

	test("a legacy refusal keeps its code and its text", async () => {
		const bad = { meta: { rc: "error", msg: "api.err.Invalid" }, data: [] };
		const base = mockFetch([recordRoute, ...legacyRoutes()]);
		const fetch = guard(base, (url, init) => ((init.method ?? "GET") === "PUT" ? Response.json(bad, { status: 400 }) : undefined));
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const err = await outcome(setIp(unifi));
			expect(err).toMatchObject({ name: "ApiError", status: 400, controllerCode: "api.err.Invalid" });
			expect(err.message).toContain("answered 400: api.err.Invalid");
		});
	});

	test("a legacy answer that is not JSON keeps its code and says so", async () => {
		const base = mockFetch([recordRoute, ...legacyRoutes()]);
		const fetch = guard(base, (url) =>
			/\/rest\/user$/.test(new URL(url).pathname) ? new Response("<html>x</html>", { status: 200 }) : undefined
		);
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const err = await outcome(setIp(unifi));
			const found = [err, err?.cause].find((item) => item?.code === "TRANSPORT_BODY_UNPARSEABLE");
			expect(found).toBeTruthy();
			expect(found.message).toContain("response body is not JSON");
		});
	});

	test("a page that repeats an id keeps its code and the offset", async () => {
		const repeat = {
			path: `${OFFICIAL_ROOT}/sites`,
			body: { offset: 0, limit: 200, count: 2, totalCount: 2, data: [{ id: "a" }, { id: "a" }] }
		};
		await withUnifi({ fetch: mockFetch([repeat]), credentials: { apiKey: KEY } }, async (unifi) => {
			await unifi.slothlet.context.run({}, async () => {
				const err = await outcome(officialList("sites.list"));
				expect(err).toMatchObject({ name: "TransportError", code: "TRANSPORT_PAGE_REPEAT" });
				expect(err.message).toContain("page at offset 0 of sites.list");
			});
		});
	});
});

describe("a pin error still gets through a body read", () => {
	const pinBody = () =>
		new Response(
			new ReadableStream({
				start(controller) {
					controller.error(
						new TlsPinError("TLS_PIN_MISMATCH", "the key is not pinned", { observedPin: null, host: "10.0.0.5", port: 443 })
					);
				}
			}),
			{ status: 200 }
		);

	test("legacy", async () => {
		const base = mockFetch([recordRoute, ...legacyRoutes()]);
		const fetch = guard(base, (url, init) => ((init.method ?? "GET") === "PUT" ? pinBody() : undefined));
		await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
			const err = await outcome(setIp(unifi));
			expect(err).toMatchObject({ name: "TlsPinError", code: "TLS_PIN_MISMATCH" });
		});
	});

	test("official", async () => {
		const base = mockFetch(officialRoutes());
		const fetch = guard(base, (url, init) => ((init.method ?? "GET") === "POST" ? pinBody() : undefined));
		await withUnifi({ fetch, credentials: { apiKey: KEY } }, async (unifi) => {
			const err = await outcome(unifi.networks.create({ name: "Example" }));
			expect(err).toMatchObject({ name: "TlsPinError", code: "TLS_PIN_MISMATCH" });
		});
	});
});

describe("configuration", () => {
	test("an API key with blanks or a trailing line break at its ends is trimmed and sent", async () => {
		const base = mockFetch(officialRoutes());
		await withUnifi({ fetch: base, credentials: { apiKey: `  ${KEY}\n` } }, async (unifi) => {
			const caps = await unifi.capabilities();
			expect(caps.official).toBe(true);
		});
		const keyed = base.calls.filter((call) => call.headers["X-API-KEY"] !== undefined);
		expect(keyed.length).toBeGreaterThan(0);
		for (const call of keyed) expect(call.headers["X-API-KEY"]).toBe(KEY);
	});

	test("a scheme that is not https and a path are still named in the message", async () => {
		const fetch = () => new Response("", { status: 500 });
		const scheme = await outcome(createUnifi({ baseUrl: "http://10.0.0.5", fetch }));
		expect(scheme).toMatchObject({ code: "CONFIG_BASE_URL_SCHEME" });
		expect(scheme.message).toContain("10.0.0.5");
		const path = await outcome(createUnifi({ baseUrl: "https://10.0.0.5/some/path", fetch }));
		expect(path).toMatchObject({ code: "CONFIG_BASE_URL_PATH" });
		expect(path.message).toContain("https://10.0.0.5/some/path");
	});

	/** Everything a caller can print of a refusal. */
	const shown = (err) => `${err.message}\n${err.stack}\n${inspect(err, { depth: null, showHidden: true })}\n${JSON.stringify(err)}`;

	test("baseUrl that holds a login: a query is refused without any part of it", async () => {
		const fetch = () => new Response("", { status: 500 });
		for (const baseUrl of [
			"https://opname:1234?rest@console.example.com",
			"https://opname:1234?x=1#rest@console.example.com",
			"https://opname:1234/?rest@console.example.com"
		]) {
			const err = await outcome(createUnifi({ baseUrl, fetch }));
			expect(err).toMatchObject({ name: "ConfigError", code: "CONFIG_BASE_URL_QUERY" });
			expect(shown(err)).not.toContain("opname");
			expect(shown(err)).not.toContain("1234");
			const identify = await outcome(identifyController({ baseUrl, fetch }));
			expect(shown(identify)).not.toContain("opname");
			expect(shown(identify)).not.toContain("1234");
		}
	});

	test("baseUrl that holds a login: a fragment is refused without any part of it", async () => {
		const fetch = () => new Response("", { status: 500 });
		for (const baseUrl of [
			"https://opname:1234#rest@console.example.com",
			"https://opname:1234/#rest@console.example.com",
			"https://opname:1234?#rest@console.example.com"
		]) {
			const err = await outcome(createUnifi({ baseUrl, fetch }));
			expect(err).toMatchObject({ name: "ConfigError" });
			expect(shown(err)).not.toContain("opname");
			expect(shown(err)).not.toContain("1234");
		}
	});

	test("a baseUrl that holds a login is refused without the login, whatever else it holds", async () => {
		const fetch = () => new Response("", { status: 500 });
		for (const baseUrl of [
			"https://opname:1234/rest@console.example.com",
			"https://opname:1234\\rest@console.example.com",
			"https://opname:1234%23rest@console.example.com"
		]) {
			const err = await outcome(createUnifi({ baseUrl, fetch }));
			expect(err).toMatchObject({ name: "ConfigError" });
			expect(err.message).not.toContain("opname");
			expect(err.message).not.toContain("1234");
		}
	});

	test("an address of 100000 characters is read in time", async () => {
		const fetch = () => new Response("", { status: 500 });
		const limit = 5000;
		for (const query of [
			"a&".repeat(50000),
			`token=${"x".repeat(100000)}`,
			`a=${"%25".repeat(33000)}`,
			"%2525".repeat(20000),
			"a".repeat(100000),
			`a=${"token=".repeat(16000)}`,
			`${"%".repeat(100000)}`,
			`a=${"%E0%A4".repeat(20000)}`
		]) {
			const started = performance.now();
			const err = await outcome(createUnifi({ baseUrl: `${CONTROLLER}/?${query}`, fetch }));
			expect(err).toMatchObject({ name: "ConfigError" });
			expect(performance.now() - started).toBeLessThan(limit);
			const pathStarted = performance.now();
			const pathErr = await outcome(createUnifi({ baseUrl: `${CONTROLLER}/p${query}%3F`, fetch }));
			expect(pathErr).toMatchObject({ name: "ConfigError" });
			expect(performance.now() - pathStarted).toBeLessThan(limit);
		}
	});

	test("a refused configuration never calls the credentials function or a getter, and never throws because of one", async () => {
		const fetch = () => new Response("", { status: 500 });
		const calls = [];
		const credentialsFunction = () => {
			calls.push("function");
			return { apiKey: "made-up-key-77aa11" };
		};
		const withGetters = {
			get apiKey() {
				calls.push("apiKey");
				return "made-up-key-77aa11";
			},
			get legacy() {
				calls.push("legacy");
				return { password: "Abc#12345" };
			}
		};
		const legacyGetter = {
			apiKey: 5,
			legacy: {
				get password() {
					calls.push("password");
					return "Abc#12345";
				}
			}
		};
		const options = { fetch, baseUrl: `${CONTROLLER}/?a=1` };
		for (const credentials of [credentialsFunction, withGetters, legacyGetter, null, "text", 5, { apiKey: {}, legacy: null }]) {
			const err = await outcome(createUnifi({ ...options, credentials }));
			expect(err).toMatchObject({ name: "ConfigError", code: "CONFIG_BASE_URL_QUERY" });
		}
		const accessor = { fetch, baseUrl: `${CONTROLLER}/?a=1` };
		Object.defineProperty(accessor, "credentials", {
			enumerable: true,
			get() {
				calls.push("credentials");
				return { apiKey: "made-up-key-77aa11" };
			}
		});
		// The credentials as a getter property: asked of the validation itself, because createUnifi looks at the property once
		// after a refusal (to mark a promise that rejects as handled).
		expect(() => normalizeConfig(accessor)).toThrow(expect.objectContaining({ name: "ConfigError", code: "CONFIG_BASE_URL_QUERY" }));
		expect(calls).toEqual([]);
	});

	test("a failure code that is free text is not shown", async () => {
		const base = mockFetch([recordRoute, ...legacyRoutes()]);
		for (const code of ["password is made-up-secret", "made-up-secret", "A".repeat(65), "Q"]) {
			const fetch = guard(base, (url, init) => {
				if ((init.method ?? "GET") !== "PUT") return undefined;
				throw Object.assign(new TypeError("fetch failed"), { code });
			});
			await withUnifi({ fetch, credentials: LEGACY_CREDS }, async (unifi) => {
				const err = await outcome(setIp(unifi));
				expect(err.message).not.toContain(code);
			});
		}
	});

	test("a pin that is not a pin is still refused by index", async () => {
		const err = await outcome(createUnifi({ baseUrl: CONTROLLER, tls: { spkiPins: ["not-a-pin"] } }));
		expect(err).toMatchObject({ name: "ConfigError", code: "CONFIG_TLS_PIN_INVALID" });
		expect(err.message).toContain("spkiPins[0]");
	});
});

describe("the pinned fetch keeps its error shapes", () => {
	let own;
	const withClient = async (run) => {
		own ??= makeCert({ cn: "controller.example", sans: ["127.0.0.1", "localhost"] });
		const client = createPinnedFetch({ spkiPins: [own.pin] });
		try {
			return await run(client.fetch);
		} finally {
			client.close();
		}
	};

	test("an address that does not parse is a TypeError", async () => {
		await withClient(async (fetch) => {
			const err = await outcome(fetch("https//10.0.0.1"));
			expect(err).toBeInstanceOf(TypeError);
			expect(err.message).toBe("Failed to parse URL");
		});
	});

	test("a header value HTTP refuses is a TypeError", async () => {
		await withClient(async (fetch) => {
			const err = await outcome(fetch("https://10.0.0.1/", { headers: { "X-Doc": "first\nsecond" } }));
			expect(err).toBeInstanceOf(TypeError);
		});
	});

	test("an encoding it cannot decode is fetch failed over a TypeError", async () => {
		own ??= makeCert({ cn: "controller.example", sans: ["127.0.0.1", "localhost"] });
		const server = await startTlsServer({
			cert: own.cert,
			key: own.key,
			handler: (_req, res) => {
				res.setHeader("content-encoding", "made-up-codec");
				res.end("x");
			}
		});
		try {
			await withClient(async (fetch) => {
				const err = await outcome(fetch(`${server.url}/`));
				expect(err).toBeInstanceOf(TypeError);
				expect(err.message).toBe("fetch failed");
				expect(err.cause).toBeInstanceOf(TypeError);
				expect(err.cause.message).toContain("unsupported content-encoding");
			});
		} finally {
			await server.close();
		}
	});

	test("an answer that is not HTTP is fetch failed over an Error that keeps its code", async () => {
		own ??= makeCert({ cn: "controller.example", sans: ["127.0.0.1", "localhost"] });
		const server = tls.createServer({ cert: own.cert, key: own.key }, (socket) => {
			socket.on("error", () => {});
			socket.once("data", () => socket.end("NOT-HTTP\r\n\r\n"));
		});
		await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
		try {
			await withClient(async (fetch) => {
				const err = await outcome(fetch(`https://127.0.0.1:${server.address().port}/`));
				expect(err).toBeInstanceOf(TypeError);
				expect(err.message).toBe("fetch failed");
				expect(err.cause).toBeInstanceOf(Error);
				expect(err.cause.code).toMatch(/^HPE_/);
			});
		} finally {
			await new Promise((resolve) => server.close(resolve));
		}
	});
});
