/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/write-state-shutdown.test.vitest.mjs
 *	@Date: 2026-12-10T04:00:00-08:00 (1796904000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T04:00:00-08:00 (1796904000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview `writeState` after a shutdown (lib-unifi#44). A shutdown refusal raised before a request was dispatched wrote nothing
 * (`not-applied`). A shutdown that lands after the request was handed to fetch may follow a write that landed, so the refusal that
 * answers it is `unknown`. Covered on the classifier, and end to end on a fixed-IP write and a RADIUS update.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { TransportError } from "../src/lib/errors.mjs";
import { classify } from "../src/lib/classify.mjs";
import { shutdownRefusal } from "../src/lib/auth-client.mjs";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const MAC = "00:00:5e:00:53:44";
const NETWORK_ID = "n1a2b3c4d5e64f7a8b9c0d1e2f3a4b5c";
const RECORD_ID = "u9a2b3c4d5e64f7a8b9c0d1e2f3a4b5c";
const RADIUS_ID = "r1a2b3c4d5e6f7a8b9c0d1e2";

const WRITE_ROW = { id: "doc-row", lane: "legacy", kind: "update" };
const recordRoute = {
	path: /\/rest\/user$/,
	body: { meta: { rc: "ok" }, data: [{ _id: RECORD_ID, mac: MAC, name: "doc-client", network_id: NETWORK_ID }] }
};

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

const isWrite = (call) => call.method !== "GET" && !call.pathname.includes("/login");
const isLogin = (call) => call.method === "POST" && call.pathname.endsWith("/login");
const answer401 = () =>
	new Response('{"meta":{"rc":"error","msg":"api.err.LoginRequired"}}', { status: 401, headers: { "content-type": "application/json" } });

/**
 * A mock fetch with one-shot gates: a request matching a gate is held on the wire until the test releases it, and is then answered by the
 * gate's override (or by the routes when it has none). Every other request is served at once.
 */
function gatedFetch(routes) {
	const base = mockFetch(routes);
	const gates = [];
	// Every request the library dispatched, including the ones a gate answered itself.
	const calls = [];
	const gated = (url, init = {}) => {
		const { pathname } = new URL(String(url));
		const call = { method: (init.method ?? "GET").toUpperCase(), pathname };
		calls.push(call);
		const at = gates.findIndex((gate) => gate.pred(call));
		if (at < 0) return base(url, init);
		const [gate] = gates.splice(at, 1);
		gate.hit();
		return gate.respond.then(() => (gate.override ? gate.override() : base(url, init)));
	};
	gated.calls = calls;
	gated.gate = (pred, override = null) => {
		let hit;
		let release;
		const hitPromise = new Promise((resolve) => (hit = resolve));
		const respond = new Promise((resolve) => (release = resolve));
		gates.push({ pred, hit, respond, override });
		return { hit: hitPromise, release };
	};
	gated.once = (pred, override) => gates.push({ pred, hit: () => {}, respond: Promise.resolve(), override });
	return gated;
}

async function open(routes) {
	const fetch = gatedFetch([...routes, ...legacyRoutes()]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	await unifi.capabilities();
	return { unifi, fetch };
}

/**
 * Starts a write and shuts the instance down while `gate` holds a request on the wire, then lets the held answer arrive and returns what
 * the write threw.
 */
async function shutDownDuring(unifi, gate, start) {
	const pending = start();
	await gate.hit;
	await unifi.slothlet.shutdown();
	gate.release();
	return pending.catch((error) => error);
}

describe("the classifier", () => {
	const shutdown = (options) => classify({ error: shutdownRefusal(options) }, { row: WRITE_ROW });

	test("a shutdown refusal before the request was dispatched is not-applied", () => {
		expect(shutdown()).toMatchObject({ outcome: "terminal", writeState: "not-applied", errorCode: "TRANSPORT_NOT_REGISTERED" });
	});

	test("a shutdown refusal after the request was dispatched is unknown", () => {
		expect(shutdown({ dispatchedRoute: WRITE_ROW.id })).toMatchObject({
			outcome: "terminal",
			writeState: "unknown",
			errorCode: "TRANSPORT_NOT_REGISTERED"
		});
	});

	test("a refusal after another row's request was dispatched (a read made to build the body) is not-applied", () => {
		expect(shutdown({ dispatchedRoute: "doc-read-row" })).toMatchObject({ outcome: "terminal", writeState: "not-applied" });
	});

	test("an untagged TRANSPORT_NOT_REGISTERED error stays not-applied", () => {
		const bare = new TransportError("TRANSPORT_NOT_REGISTERED", "no transports are registered for this instance");
		expect(classify({ error: bare }, { row: WRITE_ROW })).toMatchObject({ writeState: "not-applied" });
	});
});

const fixedIp = (unifi) => () => unifi.clients.fixed.ip.set(MAC, "192.0.2.94");
const radiusUpdate = (unifi) => () => unifi.radius.users.update(RADIUS_ID, { _id: RADIUS_ID, name: "device-auth-1" });

describe.each([
	["a fixed-IP write", [recordRoute], fixedIp],
	["a RADIUS update", [], radiusUpdate]
])("%s", (_name, routes, write) => {
	test("a shutdown that lands after the write was dispatched reports unknown", async () => {
		const { unifi, fetch } = await open(routes);
		const err = await shutDownDuring(unifi, fetch.gate(isWrite), write(unifi));
		expect(err).toMatchObject({ name: "TransportError", code: "TRANSPORT_NOT_REGISTERED", writeState: "unknown" });
		expect(fetch.calls.filter(isWrite)).toHaveLength(1);
	});

	test("a shutdown that lands before the write is dispatched again (after a 401, during the re-login) reports not-applied", async () => {
		const { unifi, fetch } = await open(routes);
		// The first write answers 401, so nothing was written; the re-login is held, the shutdown lands, and the retry is never sent.
		fetch.once(isWrite, answer401);
		const err = await shutDownDuring(unifi, fetch.gate(isLogin), write(unifi));
		expect(err).toMatchObject({ name: "TransportError", code: "TRANSPORT_NOT_REGISTERED", writeState: "not-applied" });
		expect(fetch.calls.filter(isWrite)).toHaveLength(1);
	});
});

describe("an official network update", () => {
	const NETWORK = "11111111-2222-4333-8444-555555555555";
	const isNetworkGet = (call) => call.method === "GET" && call.pathname.endsWith(`/networks/${NETWORK}`);

	test("a shutdown during the read that builds the body reports not-applied: the PUT was never sent", async () => {
		const fetch = gatedFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
		await unifi.capabilities();
		const err = await shutDownDuring(unifi, fetch.gate(isNetworkGet), () => unifi.networks.update(NETWORK, { dns: ["192.0.2.166"] }));
		expect(err).toMatchObject({ name: "TransportError", code: "TRANSPORT_NOT_REGISTERED", writeState: "not-applied" });
		expect(fetch.calls.filter((call) => call.method === "PUT")).toHaveLength(0);
	});

	test("a shutdown after the PUT was dispatched reports unknown", async () => {
		const fetch = gatedFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
		await unifi.capabilities();
		const err = await shutDownDuring(unifi, fetch.gate(isWrite), () => unifi.networks.update(NETWORK, { dns: ["192.0.2.166"] }));
		expect(err).toMatchObject({ name: "TransportError", code: "TRANSPORT_NOT_REGISTERED", writeState: "unknown" });
		expect(fetch.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
	});
});
