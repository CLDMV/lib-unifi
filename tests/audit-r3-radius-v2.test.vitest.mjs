/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/audit-r3-radius-v2.test.vitest.mjs
 *	@Date: 2026-12-09T09:30:00-08:00 (1796837400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T09:30:00-08:00 (1796837400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const ROW_A = { _id: "r1a2b3c4d5e6f7a8b9c0d1e2", name: "device-auth-1", x_password: "doc-radius-pass-1" };
const ROW_B = { _id: "r2a2b3c4d5e6f7a8b9c0d1e3", name: "device-auth-2", x_password: "doc-radius-pass-2" };

// Round 3, M-1: on unifi_os_v2 the batch_update path carries no {id}, so a multi-row batch with
// distinct _ids goes out exactly as it did before the row/_id check existed.
describe("radius.users.update on unifi_os_v2 sends a multi-row batch_update", () => {
	test("two rows with distinct _ids go out as the two-row array", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const caps = await unifi.capabilities();
		expect(caps.endpointVersion).toBe("unifi_os_v2");
		await unifi.radius.users.update(ROW_A._id, [ROW_A, ROW_B]);
		const put = fetch.calls.find((call) => call.method === "PUT" && call.pathname.endsWith("batch_update"));
		expect(JSON.parse(put.body)).toEqual([ROW_A, ROW_B]);
		await unifi.slothlet.shutdown();
	});

	test("where the path carries {id} (unifi_os_v1) a mismatching _id is still refused", async () => {
		const fetch = mockFetch(legacyRoutes({ sysinfo: "sysinfo-7.3" }));
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await unifi.capabilities();
		const before = fetch.calls.length;
		await expect(unifi.radius.users.update(ROW_A._id, [ROW_B])).rejects.toMatchObject({ code: "VALIDATION_BODY" });
		expect(fetch.calls.length).toBe(before);
		await unifi.slothlet.shutdown();
	});
});
