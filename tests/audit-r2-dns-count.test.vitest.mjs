/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/audit-r2-dns-count.test.vitest.mjs
 *	@Date: 2026-12-09T08:30:00-08:00 (1796833800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T08:30:00-08:00 (1796833800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { legacyRoutes, officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const LEGACY_CREDS = { legacy: { username: "digby", password: "doc-password" } };
const API_KEY = { apiKey: "doc-api-key" };

// N-7: the legacy body has four dhcpd_dns_N slots; a fifth was dropped silently while
// `changed.dns` reported all of them. The official body copies the whole array, so the official
// lane keeps origin/dev behaviour (round 3, S-1).
const FIVE = ["192.0.2.1", "192.0.2.2", "192.0.2.3", "192.0.2.4", "192.0.2.5"];

describe("networks.update refuses more than four DNS servers on the legacy lane only", () => {
	test("legacy", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		await expect(unifi.networks.update("66666666777748888999000000000000", { dns: FIVE }, { dryRun: true })).rejects.toMatchObject({
			code: "VALIDATION_DNS_LIST"
		});
		await unifi.slothlet.shutdown();
	});

	test("official: five servers go out as given", async () => {
		const fetch = mockFetch(officialRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: API_KEY });
		const plan = await unifi.networks.update("11111111-2222-4333-8444-555555555555", { dns: FIVE }, { dryRun: true });
		expect(plan.request.body.ipv4Configuration.dhcpConfiguration.dnsServerIpAddressesOverride).toEqual(FIVE);
		await unifi.slothlet.shutdown();
	});

	test("four servers still pass", async () => {
		const fetch = mockFetch(legacyRoutes());
		const unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: LEGACY_CREDS });
		const plan = await unifi.networks.update("66666666777748888999000000000000", { dns: FIVE.slice(0, 4) }, { dryRun: true });
		expect(plan.request.body.dhcpd_dns_4).toBe("192.0.2.4");
		await unifi.slothlet.shutdown();
	});
});
