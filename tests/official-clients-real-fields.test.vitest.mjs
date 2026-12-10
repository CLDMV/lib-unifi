/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/official-clients-real-fields.test.vitest.mjs
 *	@Date: 2026-12-10T06:27:35-08:00 (1796912855)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T06:27:35-08:00 (1796912855)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Official client rows read the Integration API's own fields (`type`, `access`, `uplinkDeviceId`, `connectedAt`) and
 * nothing the API does not send (CLDMV/lib-unifi#31): no `hostname`, no `networkId`, no MAC on the overview.
 */

import { describe, expect, test } from "vitest";
import { officialClientFromRow } from "../src/lib/normalize/client.mjs";
import { buildTopology } from "../src/lib/topology/build.mjs";
import { fixture } from "./helpers/mock-fetch.mjs";

const rows = fixture("official/clients-page").data;
const [wired, wireless] = rows.map((row) => officialClientFromRow(row));

describe("officialClientFromRow: the real overview fields", () => {
	test("type maps to wired / wireless", () => {
		expect(wired.type).toBe("wired");
		expect(wireless.type).toBe("wireless");
	});

	test("a type the spec does not name is null, not guessed", () => {
		expect(officialClientFromRow({ id: "x", type: "SOMETHING_ELSE" }).type).toBeNull();
		expect(officialClientFromRow({ id: "x" }).type).toBeNull();
	});

	test("access, uplinkDeviceId and connectedAt carry through", () => {
		expect(wired.access).toEqual({ type: "DEFAULT" });
		expect(wired.uplinkDeviceId).toBe("c2b3c4d5-e6f7-4a8b-9c0d-2b3c4d5e6f7a");
		expect(wired.connectedAt).toBe("2026-11-27T00:00:00Z");
		expect(officialClientFromRow({ id: "x" })).toMatchObject({ access: null, uplinkDeviceId: null, connectedAt: null });
	});

	test("the overview carries no MAC, hostname or network: they are null, and derived later", () => {
		expect(wired).toMatchObject({
			mac: null,
			hostname: null,
			network: null,
			networkId: null,
			ip: "192.0.2.10",
			id: "c1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c",
			active: true
		});
	});

	test("the made-up fields are not read", () => {
		const out = officialClientFromRow({ id: "x", name: "n", hostname: "made-up", networkId: "made-up", isWired: true, online: false });
		expect(out).toMatchObject({ hostname: null, networkId: null, type: null, active: true });
	});

	test("the detail's macAddress is read when the row has one", () => {
		expect(officialClientFromRow(fixture("official/clients-detail-printer")).mac).toBe("00:00:5e:00:53:01");
	});
});

describe("topology clientAttachment on official rows", () => {
	const net = { id: "n-1", name: "Default", vlan: 1, cidr: "192.0.2.0/24" };
	const build = (client) =>
		buildTopology({
			devices: [],
			clients: [client],
			networks: [net],
			sources: { devices: "official", clients: "official", networks: "official" }
		});
	const unattached = (client) => build(client).unattachedClients[0];

	test("type decides wired / wireless", () => {
		expect(unattached({ id: "c1", macAddress: "00:00:5e:00:53:05", ipAddress: "192.0.2.5", type: "WIRELESS" }).type).toBe("wireless");
		expect(unattached({ id: "c2", macAddress: "00:00:5e:00:53:06", ipAddress: "192.0.2.6", type: "WIRED" }).type).toBe("wired");
	});
});
