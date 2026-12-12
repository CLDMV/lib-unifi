/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/dns-forward-refusal.test.vitest.mjs
 *	@Date: 2026-12-12T16:00:00-08:00 (1797117600)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-12T16:00:00-08:00 (1797117600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview `dns.forward.list`'s refusal says why the probe could not read a Forward Domain store (lib-unifi#66): the `reason` tells
 * "couldn't read" (`version-unread` when no Network version was read, `dns-unread` when the DNS store could not be read) from "not
 * supported by this version" (`version-too-old`). Hand-written fixtures; no page text beyond the start-page marks.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { legacyRoutes, mockFetch, CONTROLLER, LEGACY_ROOT } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const V2 = "/proxy/network/v2/api/site/default/static-dns";
const REST = `${LEGACY_ROOT}/s/default/rest/static-dns`;
const GONE = { statusCode: 404, statusName: "NOT_FOUND", code: "api.not-found", message: "gone" };
const BAD_REQUEST = { meta: { rc: "error", msg: "api.err.Invalid" } };

/** The static-DNS collection `path` answering every verb the leaves use. */
const collection = (path) => [
	{ method: "GET", path, body: fixture("legacy/static-dns") },
	{ method: "POST", path, body: fixture("legacy/static-dns-created") },
	{ method: "PUT", path: new RegExp(`${path}/[^/]+$`), body: fixture("legacy/static-dns-updated") }
];
/** The static-DNS collection `path` refusing every verb with `status`. */
const refused = (path, status = 404, body = GONE) => [
	{ method: "GET", path, status, body },
	{ method: "POST", path, status, body },
	{ method: "PUT", path: new RegExp(`${path}/[^/]+$`), status, body }
];

/** The controllers: what the probe can read of the version, and which collection answers. */
const CONTROLLERS = {
	unknown: {
		legacy: { sysinfo: null, sites: false, staticDns: false, staticDnsWrite: false },
		routes: () => [...refused(V2, 404), ...collection(REST)]
	},
	"7.3": { legacy: { sysinfo: "sysinfo-7.3" }, routes: () => [] }
};

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

/**
 * Opens an instance and lets the probe finish, then forgets what the probe cached, so the leaf's own requests start from the controller
 * block alone.
 */
async function open(kind) {
	const { legacy, routes } = CONTROLLERS[kind];
	const fetch = mockFetch([...routes(), ...legacyRoutes(legacy)]);
	const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
	await unifi.capabilities();
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
	return { unifi };
}

describe("dns.forward.list's refusal says why", () => {
	test("on an unread version it says the version could not be read", async () => {
		const { unifi } = await open("unknown");
		await expect(unifi.dns.forward.list()).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE",
			capability: "dns.forward",
			reason: "version-unread"
		});
		await unifi.slothlet.shutdown();
	});

	test("on Network 7.3 it says the version is too old", async () => {
		const { unifi } = await open("7.3");
		await expect(unifi.dns.forward.list()).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE",
			capability: "dns.forward",
			reason: "version-too-old"
		});
		await unifi.slothlet.shutdown();
	});

	test("when the DNS store could not be read it says so", async () => {
		const legacy = { sysinfo: null, sites: false, staticDns: false, staticDnsWrite: false };
		const fetch = mockFetch([...refused(REST, 400, BAD_REQUEST), ...refused(V2), ...legacyRoutes(legacy)]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		await expect(unifi.dns.forward.list()).rejects.toMatchObject({
			code: "CAPABILITY_UNAVAILABLE",
			capability: "dns.forward",
			reason: "dns-unread"
		});
		await unifi.slothlet.shutdown();
	});
});
