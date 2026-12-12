/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/dns-record-legacy-fields.test.vitest.mjs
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
 * @fileoverview The legacy static-DNS row's `data`: the port, priority and weight an MX or SRV row carries go through as the controller
 * sent them (lib-unifi#65), and an absent one is not added as null. Hand-written rows; no page text beyond the field names.
 */

import { describe, expect, test } from "vitest";
import { legacyStaticDnsFromRow } from "../src/lib/normalize/dns-record.mjs";

describe("dns.records.list: the legacy row's data", () => {
	test("carries the port, priority and weight the controller sent", () => {
		const srv = legacyStaticDnsFromRow({
			_id: "s2",
			enabled: true,
			key: "_sip._tcp.example.com",
			record_type: "SRV",
			value: "sip.example.com",
			port: 5060,
			priority: 10,
			weight: 5
		});
		expect(srv.data).toEqual({ value: "sip.example.com", port: 5060, priority: 10, weight: 5 });
		// Absent ones are not added.
		const txt = legacyStaticDnsFromRow({ _id: "s3", enabled: true, key: "a.test", record_type: "TXT", value: "t" });
		expect(txt.data).toEqual({ value: "t" });
	});
});
