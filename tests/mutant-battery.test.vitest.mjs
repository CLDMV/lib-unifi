/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/mutant-battery.test.vitest.mjs
 *	@Date: 2026-12-13T00:00:00-08:00 (1797139200)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-13T00:00:00-08:00 (1797139200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The tests REVIEW-68's S10 asks for beyond the RADIUS and Forward Domain files: the #65 record fields that go through as
 * sent (a zero weight, a null port), the body `envelopeError` carries, the legacy `dns-unread` reason on the report itself, and the
 * `version-too-old` refusal message being its own. Each one kills a mutant in `scripts/mutants-68.mjs`. Hand-written rows; documentation
 * addresses only.
 */

import { beforeEach, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { envelopeError } from "../src/lib/drivers/controller.mjs";
import { legacyStaticDnsFromRow } from "../src/lib/normalize/dns-record.mjs";
import { idLanes, rowCache, walkLog } from "../src/lib/session.mjs";
import { legacyRoutes, mockFetch, CONTROLLER, LEGACY_ROOT } from "./helpers/routes.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const V2 = "/proxy/network/v2/api/site/default/static-dns";
const REST = `${LEGACY_ROOT}/s/default/rest/static-dns`;
const GONE = { statusCode: 404, statusName: "NOT_FOUND", code: "api.not-found", message: "gone" };
const BAD_REQUEST = { meta: { rc: "error", msg: "api.err.Invalid" } };
const refused = (path, status = 404, body = GONE) => [
	{ method: "GET", path, status, body },
	{ method: "POST", path, status, body },
	{ method: "PUT", path: new RegExp(`${path}/[^/]+$`), status, body }
];
const SYSINFO_PATHS = [`${LEGACY_ROOT}/s/default/stat/sysinfo`, "/api/s/default/stat/sysinfo"];
function consoleSysinfo(patch = {}) {
	const body = fixture("legacy/sysinfo-console");
	body.data = [{ ...body.data[0], ...patch }];
	return SYSINFO_PATHS.map((path) => ({ path, body }));
}

beforeEach(() => {
	rowCache.clear();
	walkLog.clear();
	idLanes.clear();
});

describe("the #65 record fields go through as sent (lib-unifi#65)", () => {
	test("a zero weight and a null port are kept, not dropped", () => {
		const record = legacyStaticDnsFromRow({
			_id: "r1a2b3c4d5e6f7a8b9c0d1aa",
			record_type: "SRV",
			key: "_sip._tcp.example.com",
			value: "5 5060 sip.example.com",
			enabled: true,
			port: null,
			priority: 5,
			weight: 0
		});
		expect(record.data).toEqual({ value: "5 5060 sip.example.com", port: null, priority: 5, weight: 0 });
	});

	test("an absent field is not added as null", () => {
		const record = legacyStaticDnsFromRow({
			_id: "r1a2b3c4d5e6f7a8b9c0d1ab",
			record_type: "A",
			key: "host.example.com",
			value: "192.0.2.7",
			enabled: true
		});
		expect(record.data).toEqual({ value: "192.0.2.7" });
	});
});

describe("the error envelope's ApiError carries its body (lib-unifi#68)", () => {
	test("a meta.rc error envelope rides the error's non-enumerable body", () => {
		const body = { meta: { rc: "error", msg: "api.err.NoPermission" }, data: [] };
		const error = envelopeError(body, { id: "radius.users.create@legacy:v2-batch-add", lane: "legacy" });
		expect(error.code).toBe("API_ERROR");
		expect(error.status).toBe(200);
		expect(error.body).toEqual(body);
	});

	test("a v2 errorCode body rides it too", () => {
		const body = { errorCode: 400, message: "no" };
		const error = envelopeError(body, {
			id: "radius.users.create@legacy:v2-batch-add",
			lane: "legacy",
			path: "v2/api/site/x/radius/users/batch_add"
		});
		expect(error.code).toBe("API_ERROR");
		expect(error.body).toEqual(body);
	});
});

describe("the Forward Domain reasons the report itself carries (lib-unifi#66)", () => {
	test("a version at 9 or later with an unreadable store is dns-unread on the report", async () => {
		const fetch = mockFetch([
			...consoleSysinfo({ version: "10.0.160" }),
			...refused(V2),
			...refused(REST, 400, BAD_REQUEST),
			...legacyRoutes({ sysinfo: null, staticDns: false, staticDnsWrite: false })
		]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const caps = await unifi.capabilities();
		expect(caps.version).toBe("10.0.160");
		expect(caps.dns.forward).toBe("none");
		expect(caps.dns.forwardReason).toBe("dns-unread");
		await unifi.slothlet.shutdown();
	});

	test("the version-too-old refusal message is its own, not the dns-unread one", async () => {
		const fetch = mockFetch([...legacyRoutes({ sysinfo: "sysinfo-7.3" })]);
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const err = await unifi.dns.forward.list().catch((caught) => caught);
		expect(err.reason).toBe("version-too-old");
		expect(err.message).toBe("the Network version the probe read is older than the 9 the Forward Domain record type needs");
		await unifi.slothlet.shutdown();
	});
});
