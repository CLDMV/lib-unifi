/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/login-failure-texts.test.vitest.mjs
 *	@Date: 2026-12-23T00:00:00-08:00 (1798012800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1798012800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview An answer that is not JSON and a login that fails name the request, the class and the code, and quote nothing that came from
 * outside: not in the message, `attempts`, `toString()`, the stack, `util.inspect` or JSON. One row per place that builds such a text,
 * and rows for a batch's own message, which quotes a transport failure the library words and never a refusal by the console.
 * Made-up secrets and documentation addresses only.
 */

import { inspect } from "node:util";
import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { createLegacyAuth } from "../src/lib/auth-client.mjs";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { officialRoutes, legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const SECRET = "made-up-secret-2b9c44";
const PAGE = `<html><body>${SECRET}</body></html>`;
const MAC = "00:00:5e:00:53:31";

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

/** The secret is in no printed form of the error. */
function expectClean(err) {
	expect(err.message).not.toContain(SECRET);
	expect(JSON.stringify(err.attempts ?? [])).not.toContain(SECRET);
	expect(String(err)).not.toContain(SECRET);
	expect(err.toString()).not.toContain(SECRET);
	expect(err.stack).not.toContain(SECRET);
	expect(inspect(err, { showHidden: true, depth: null })).not.toContain(SECRET);
	expect(JSON.stringify(err)).not.toContain(SECRET);
}

/** A fetch failure that quotes the secret, with a system code below it. */
const failure = () =>
	Object.assign(new TypeError(`request failed, token ${SECRET}`), {
		cause: Object.assign(new Error(`connect failed ${SECRET}`), { code: "ECONNREFUSED" })
	});

/** The error a promise rejects with; a promise that resolves fails the row. */
const rejection = (promise) =>
	promise.then(
		() => {
			throw new Error("expected a rejection");
		},
		(err) => err
	);

/**
 * Logs in against a console whose two login paths answer as given.
 * @param {() => Response} consoleAnswer the UniFi OS login's answer (or throws)
 * @param {() => Response} standaloneAnswer the standalone login's answer (or throws)
 * @returns {Promise<Error>} the login's error
 */
function failedLogin(consoleAnswer, standaloneAnswer) {
	const fetch = async (url) => (new URL(url).pathname === "/api/auth/login" ? consoleAnswer() : standaloneAnswer());
	const auth = createLegacyAuth({
		fetch,
		credentials: { username: "digby", password: "doc-password" },
		baseUrl: CONTROLLER,
		site: "default",
		timeoutMs: 1000,
		loginTimeoutMs: 1000,
		userAgent: "ua"
	});
	return rejection(auth.call("session.login"));
}

const refused = () => new Response("", { status: 401 });
const throwing = () => {
	throw failure();
};

describe("an answer that is not JSON", () => {
	test("on a legacy request: the request and the status, none of the answer", async () => {
		const record = { _id: "u9a2b3c4d5e64f7a8b9c0d1e2f3a4b5c", mac: MAC, name: "doc-client" };
		const base = mockFetch([{ path: /\/rest\/user$/, body: { meta: { rc: "ok" }, data: [record] } }, ...legacyRoutes()]);
		const fetch = (url, init = {}) =>
			(init.method ?? "GET") === "PUT" ? Promise.resolve(new Response(PAGE, { status: 502 })) : base(url, init);
		const unifi = await createUnifi({
			baseUrl: CONTROLLER,
			fetch,
			credentials: { legacy: { username: "digby", password: "doc-password" } }
		});
		let found = await rejection(unifi.clients.fixed.ip.set(MAC, "198.51.100.71"));
		while (found && found.code !== "TRANSPORT_BODY_UNPARSEABLE") found = found.cause;
		expect(found?.message).toMatch(/^PUT \/\S* answered 502, response body is not JSON: a web page, \d+ characters \(not shown\)$/);
		expectClean(found);
		await unifi.slothlet.shutdown();
	});

	test("on an official request: the request and the status, none of the answer", async () => {
		const base = mockFetch(officialRoutes());
		const fetch = (url, init = {}) =>
			(init.method ?? "GET") === "POST" ? Promise.resolve(new Response(PAGE, { status: 201 })) : base(url, init);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "made-up-key-0002" } });
		const err = await rejection(unifi.networks.create({ name: "Example" }));
		expect(err.message).toMatch(/^POST \/\S* answered 201, response body is not JSON: a web page, \d+ characters \(not shown\)$/);
		expectClean(err);
		await unifi.slothlet.shutdown();
	});
});

describe("a login that fails on both paths", () => {
	test("the second login's failure is named by its class and code", async () => {
		const err = await failedLogin(refused, throwing);
		expect(err).toMatchObject({ name: "AuthError", code: "AUTH_LOGIN_FAILED" });
		expect(err.attempts).toHaveLength(2);
		expect(err.attempts[1]).toMatch(/^legacy login to \S+:8443\/api\/login failed: TypeError \(ECONNREFUSED\)$/);
		expectClean(err);
	});

	test("the console login's failure is named by its class and code", async () => {
		const err = await failedLogin(throwing, refused);
		expect(err).toMatchObject({ name: "AuthError", code: "AUTH_LOGIN_FAILED" });
		expect(err.attempts).toHaveLength(2);
		expect(err.attempts[0]).toMatch(/^UniFi OS login to \S+\/api\/auth\/login failed: TypeError \(ECONNREFUSED\)$/);
		expectClean(err);
	});
});

describe("a batch that stops on a failed transport", () => {
	test("the batch's error names the transport failure by class and code", async () => {
		const base = mockFetch(legacyRoutes({ login: "legacy", sysinfo: null, sites: false }));
		let posts = 0;
		const fetch = async (url, init = {}) => {
			if ((init.method ?? "GET") === "POST" && !new URL(url).pathname.endsWith("/login")) {
				posts += 1;
				if (posts === 2) return new Response(new ReadableStream({ start: (controller) => controller.error(failure()) }));
			}
			return base(url, init);
		};
		const unifi = await createUnifi({
			baseUrl: CONTROLLER,
			fetch,
			credentials: { legacy: { username: "digby", password: "doc-password" } }
		});
		const rows = [
			{ name: "doc-user-1", x_password: "example-pass-1" },
			{ name: "doc-user-2", x_password: "example-pass-2" }
		];
		const err = await rejection(unifi.radius.users.create(rows));
		expect(err).toMatchObject({ name: "BatchError", code: "BATCH_PARTIAL", failedIndex: 1 });
		expect(err.message).toMatch(
			/stopped at row 2 of 2 \(POST \S+ answered 200, reading the answer failed: TypeError \(ECONNREFUSED\)\); created before it: doc-user-1$/
		);
		expectClean(err);
		await unifi.slothlet.shutdown();
	});
});

/**
 * Creates two RADIUS users on a standalone console, the second POST answering as given.
 * @param {() => Response} second the second row's answer
 * @returns {Promise<Error>} the batch's error
 */
async function stoppedBatch(second) {
	const base = mockFetch(legacyRoutes({ login: "legacy", sysinfo: null, sites: false }));
	let posts = 0;
	const fetch = async (url, init = {}) => {
		if ((init.method ?? "GET") === "POST" && !new URL(url).pathname.endsWith("/login")) {
			posts += 1;
			if (posts === 2) return second();
		}
		return base(url, init);
	};
	const unifi = await createUnifi({
		baseUrl: CONTROLLER,
		fetch,
		credentials: { legacy: { username: "digby", password: "doc-password" } }
	});
	const err = await rejection(
		unifi.radius.users.create([
			{ name: "doc-user-1", x_password: "example-pass-1" },
			{ name: "doc-user-2", x_password: "example-pass-2" }
		])
	);
	expect(err).toMatchObject({ name: "BatchError", code: "BATCH_PARTIAL", failedIndex: 1 });
	await unifi.slothlet.shutdown();
	return err;
}

describe("what a stopped batch says about why", () => {
	test("an answer over the size limit is named", async () => {
		const err = await stoppedBatch(() => new Response("{}", { status: 200, headers: { "content-length": "999999999999" } }));
		expect(err.message).toMatch(/stopped at row 2 of 2 \(response body is over \d+ bytes\); created before it: doc-user-1$/);
		expectClean(err);
	});

	test("an answer that is not JSON is named by its request, status, kind and length", async () => {
		const err = await stoppedBatch(() => new Response(PAGE, { status: 200 }));
		expect(err.message).toMatch(
			/stopped at row 2 of 2 \(POST \S+ answered 200, response body is not JSON: a web page, \d+ characters \(not shown\)\); created before it: doc-user-1$/
		);
		expect(err.message).not.toContain(SECRET);
	});

	test("a refusal by the console is not quoted", async () => {
		const err = await stoppedBatch(() => new Response(JSON.stringify({ meta: { rc: "error", msg: SECRET }, data: [] }), { status: 403 }));
		expect(err.message).toBe("RADIUS create stopped at row 2 of 2; created before it: doc-user-1");
		expect(err.message).not.toContain(SECRET);
	});
});
