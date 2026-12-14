/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui-mask.test.vitest.mjs
 *	@Date: 2026-12-13T00:00:00-08:00 (1765622400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-13T00:00:00-08:00 (1765622400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview What the capture tool's page gets (DESIGN-70, "What the page gets"): secrets replaced keeping the type, made-up rows
 * that replace all real rows on the named list paths, client-shaped rows in unknown answers handed over empty, and the made-up
 * client whose fixed address sits inside its real network's subnet. All planted values are documentation values (RFC 2606 / 5737 /
 * 3849 / 7042); nothing here reaches a console or a browser.
 */

import { describe, expect, test } from "vitest";
import { maskForPage, buildMadeUpRows, replacedListPaths, isReplacedListPath } from "./capture-ui/mask.mjs";

const P = {
	mac: "00:00:5e:00:53:a1",
	mac2: "00:00:5e:00:53:a2",
	ip: "192.0.2.77",
	host: "planted-host.home.arpa",
	person: "Planted Person Name",
	token: "planted-token-0001",
	cookieToken: "planted-session-cookie-0001",
	csrf: "planted-csrf-token-0001",
	passphrase: "planted-wifi-passphrase-0001",
	hex24: "abcdef0123456789abcdef01",
	uuid: "9f8e7d6c-5b4a-4321-8abc-0123456789ab"
};

describe("secrets never reach the page", () => {
	test("strings under secret-looking keys are replaced, numbers under pin and password, the type kept", () => {
		const { body } = maskForPage(
			{
				data: [
					{
						name: P.person,
						x_password: P.passphrase,
						x_authkey: P.token,
						private_key: "planted-private-key",
						wpsPin: "1234567",
						pin: 4321,
						password: 987654
					}
				]
			},
			{ isSessionValue: (text) => [P.cookieToken, P.csrf].includes(text) }
		);
		const row = body.data[0];
		expect(row.x_password).not.toBe(P.passphrase);
		expect(typeof row.x_password).toBe("string");
		expect(row.x_authkey).not.toBe(P.token);
		expect(row.private_key).not.toBe("planted-private-key");
		expect(row.wpsPin).not.toBe("1234567");
		// Numbers under pin and password keep the type, replaced.
		expect(row.pin).not.toBe(4321);
		expect(typeof row.pin).toBe("number");
		expect(row.password).not.toBe(987654);
		expect(typeof row.password).toBe("number");
		// Names are not secret-looking here, but they are in a made-up row's path; the mask itself only hides secrets.
		expect(row.name).toBe(P.person);
	});

	test("the bare cookie value after the = is replaced too (lib-unifi#70 r1 should-fix 7)", () => {
		const isSessionValue = (text) => text === "TOKEN=made-up-session-cookie-0001" || text === "made-up-session-cookie-0001";
		const { body } = maskForPage(
			{ data: [{ note: "made-up-session-cookie-0001", other: "TOKEN=made-up-session-cookie-0001" }] },
			{ isSessionValue }
		);
		expect(body.data[0].note).not.toBe("made-up-session-cookie-0001");
		expect(body.data[0].other).not.toBe("TOKEN=made-up-session-cookie-0001");
	});

	test("a text equal to the session cookie, its token or the csrf token is replaced wherever it sits", () => {
		const { body } = maskForPage(
			{ data: [{ note: P.cookieToken, other: P.csrf, deep: { value: P.cookieToken } }] },
			{ isSessionValue: (text) => [P.cookieToken, P.csrf].includes(text) }
		);
		const row = body.data[0];
		expect(row.note).not.toBe(P.cookieToken);
		expect(row.other).not.toBe(P.csrf);
		expect(row.deep.value).not.toBe(P.cookieToken);
	});

	test("a session value inside a longer string is replaced in place (lib-unifi#70 r2 L6)", () => {
		const scrubSession = (text) => text.split(P.cookieToken).join("replaced-secret").split(P.csrf).join("replaced-secret");
		const { body } = maskForPage(
			{ data: [{ note: `before ${P.csrf} after`, deep: { value: `x ${P.cookieToken} y` } }] },
			{ isSessionValue: () => false, scrubSession }
		);
		expect(body.data[0].note).toBe("before replaced-secret after");
		expect(body.data[0].deep.value).toBe("x replaced-secret y");
	});
});

describe("made-up rows replace all real rows on the named list paths", () => {
	test("the paths named in the data file", () => {
		expect(replacedListPaths()).toEqual(
			expect.arrayContaining([
				"/proxy/network/api/s/{site}/stat/sta",
				"/proxy/network/api/s/{site}/stat/alluser",
				"/proxy/network/api/s/{site}/rest/user",
				"/proxy/network/api/s/{site}/stat/user/{id}",
				"/proxy/network/v2/api/site/{site}/clients/active",
				"/proxy/network/v2/api/site/{site}/clients/history",
				"/proxy/network/v2/api/site/{site}/radius/users",
				"/proxy/network/api/s/{site}/rest/radiususer",
				"/proxy/network/api/s/{site}/rest/account",
				"/proxy/network/v2/api/site/{site}/static-dns",
				"/proxy/network/api/s/{site}/rest/static-dns"
			])
		);
		expect(isReplacedListPath("/proxy/network/api/s/example-site/stat/sta", "example-site")).toBe(true);
		expect(isReplacedListPath("/proxy/network/api/s/example-site/stat/device", "example-site")).toBe(false);
	});

	test("a client list is replaced by two made-up clients: no real MAC, name, host or id anywhere", () => {
		const real = {
			meta: { rc: "ok" },
			data: [
				{
					_id: P.hex24,
					mac: P.mac,
					ip: P.ip,
					hostname: P.host,
					name: P.person,
					oui: "Planted Vendor Corp",
					use_fixedip: true,
					fixed_ip: P.ip,
					network_id: "network-1",
					blocked: false,
					last_seen: "2026-12-12T00:00:00Z"
				}
			]
		};
		const { body, rows } = maskForPage(real, {
			path: "/proxy/network/api/s/example-site/stat/sta",
			site: "example-site",
			networks: [{ _id: "network-1", ip_subnet: "192.0.2.0/24" }]
		});
		expect(rows).toHaveLength(2);
		expect(body.data).toHaveLength(2);
		expect(body.meta).toEqual({ rc: "ok" });
		const rendered = JSON.stringify(body);
		for (const value of [P.mac, P.mac2, P.ip, P.host, P.person, P.hex24]) expect(rendered.includes(value), value).toBe(false);
		// The made-up rows are the design's own: the MACs, the names, one with a fixed IP.
		expect(rows.map((row) => row.mac).sort()).toEqual(["00:00:5e:00:53:01", "00:00:5e:00:53:02"]);
		expect(rows[0].name).toMatch(/^lib-unifi-capture-[0-9a-f]{8}$/);
		const withFixed = rows.find((row) => row.mac === "00:00:5e:00:53:02");
		const withoutFixed = rows.find((row) => row.mac === "00:00:5e:00:53:01");
		expect(withoutFixed.use_fixedip).toBe(false);
		expect(withFixed.use_fixedip).toBe(true);
		// The fixed address sits inside the real network's subnet, and the network's real id is kept.
		expect(withFixed.fixed_ip).toMatch(/^192\.0\.2\./);
		expect(withFixed.network_id).toBe("network-1");
		// Times are now.
		expect(Number.isNaN(Date.parse(rows[0].last_seen))).toBe(false);
	});

	test("a RADIUS and a DNS list are replaced by one made-up row each; a list the shape of which is not recognised is handed over empty", () => {
		const radius = { data: [{ _id: P.hex24, name: P.person, x_password: P.token, vlan: 10 }] };
		const { rows: radiusRows } = maskForPage(radius, {
			path: "/proxy/network/v2/api/site/example-site/radius/users",
			site: "example-site"
		});
		expect(radiusRows).toHaveLength(1);
		expect(radiusRows[0].name).toMatch(/^lib-unifi-capture-[0-9a-f]{8}$/);
		expect(JSON.stringify(radiusRows)).not.toContain(P.person);

		const dns = { data: [{ _id: P.hex24, key: P.host, record_type: "forward", value: P.ip, enabled: true }] };
		const { rows: dnsRows, body: dnsBody } = maskForPage(dns, {
			path: "/proxy/network/v2/api/site/example-site/static-dns",
			site: "example-site"
		});
		expect(dnsRows).toHaveLength(1);
		expect(dnsRows[0].key).toMatch(/^lib-unifi-capture-[0-9a-f]{8}$/);
		expect(dnsRows[0].record_type).toBe("forward");
		expect(JSON.stringify(dnsBody)).not.toContain(P.host);

		const unknown = { data: [{ _id: P.hex24, mac: P.mac, hostname: P.host, oui: "Planted Vendor Corp" }] };
		const { rows: emptyRows } = maskForPage(unknown, { path: "/proxy/network/api/s/example-site/some/unknown/list", site: "example-site" });
		expect(emptyRows).toEqual([]);
	});

	test("the path's own letter case does not matter: discovery accepts any case after the prefix, so the list match does too (M1)", () => {
		// Discovery's own path check folds the letter case after the proxy prefix (rules.mjs), so the mask must match the same way:
		// a list that arrives as SITE/…/RADIUS/users or S/…/rest/static-dns is still a replaced list, or the real rows reach the page.
		const radius = { data: [{ _id: P.hex24, name: P.person, x_password: P.token, vlan: 10 }] };
		for (const path of [
			"/proxy/network/v2/api/SITE/example-site/radius/users",
			"/proxy/network/v2/api/site/example-site/RADIUS/users",
			"/proxy/network/api/S/example-site/rest/radiususer",
			"/proxy/network/api/site/example-site/rest/radiususer"
		]) {
			expect(isReplacedListPath(path, "example-site"), path).toBe(true);
			const { rows, body } = maskForPage(radius, { path, site: "example-site" });
			expect(rows, path).toHaveLength(1);
			expect(JSON.stringify(rows), path).not.toContain(P.person);
			expect(JSON.stringify(body), path).not.toContain(P.person);
		}
		const dns = { data: [{ _id: P.hex24, key: P.host, record_type: "forward", value: P.ip, enabled: true }] };
		for (const path of [
			"/proxy/network/api/S/example-site/rest/static-dns",
			"/proxy/network/api/site/example-site/rest/static-dns",
			"/proxy/network/v2/api/SITE/example-site/STATIC-DNS"
		]) {
			expect(isReplacedListPath(path, "example-site"), path).toBe(true);
			const { rows } = maskForPage(dns, { path, site: "example-site" });
			expect(rows, path).toHaveLength(1);
			expect(JSON.stringify(rows), path).not.toContain(P.host);
		}
	});

	test("a single-record request for a real id on a replaced list path is refused, and a made-up id is answered by the tool", () => {
		expect(() =>
			maskForPage(
				{ data: { _id: P.hex24, mac: P.mac } },
				{ path: "/proxy/network/api/s/example-site/stat/user/abcdef0123456789abcdef01", site: "example-site" }
			)
		).toThrow(/real id/);
		const madeUp = maskForPage(
			{ data: { _id: P.hex24, mac: "00:00:5e:00:53:01", name: P.person } },
			{ path: "/proxy/network/api/s/example-site/stat/user/00:00:5e:00:53:01", site: "example-site", madeUpIds: ["00:00:5e:00:53:01"] }
		);
		expect(JSON.stringify(madeUp.body)).not.toContain(P.person);
		expect(madeUp.body.data.mac).toBe("00:00:5e:00:53:01");
	});

	test("a client-shaped row in an unknown answer is handed over empty, but a device read keeps its shape", () => {
		const clientRow = { mac: P.mac, hostname: P.host, oui: "Planted Vendor Corp", is_wired: true };
		const unknownList = { data: [clientRow] };
		const { body: emptied } = maskForPage(unknownList, { path: "/proxy/network/api/s/example-site/events", site: "example-site" });
		expect(emptied.data).toEqual([]);
		// In a known device read the row stays as it is: the promise is about the lists the tool clicks in, not the device reads.
		const deviceList = { data: [{ mac: P.mac, name: P.person, type: "udm" }] };
		const { body: kept } = maskForPage(deviceList, { path: "/proxy/network/api/s/example-site/stat/device", site: "example-site" });
		expect(kept.data).toHaveLength(1);
		expect(kept.data[0].mac).toBe(P.mac);
		expect(kept.data[0].name).toBe(P.person);
		// A secret in a device row is still replaced.
		const secretDevice = { data: [{ mac: P.mac, x_password: P.passphrase }] };
		const { body: masked } = maskForPage(secretDevice, { path: "/proxy/network/api/s/example-site/stat/device", site: "example-site" });
		expect(masked.data[0].x_password).not.toBe(P.passphrase);
	});
});

describe("the made-up rows are built the same way with or without a real row", () => {
	test("from the fixture shape when the list was empty", () => {
		const { rows } = buildMadeUpRows({ kind: "clients", real: [], networks: [{ _id: "network-1", ip_subnet: "198.51.100.0/24" }] });
		expect(rows).toHaveLength(2);
		expect(rows[1].fixed_ip).toMatch(/^198\.51\.100\./);
	});

	test("the second client differs only in the fixed-IP fields", () => {
		const { rows } = buildMadeUpRows({
			kind: "clients",
			real: [{ use_fixedip: true, fixed_ip: "192.0.2.50", network_id: "network-1" }],
			networks: [{ _id: "network-1", ip_subnet: "192.0.2.0/24" }]
		});
		const [first, second] = rows;
		const diff = Object.keys({ ...first, ...second }).filter((key) => JSON.stringify(first[key]) !== JSON.stringify(second[key]));
		expect(diff.sort()).toEqual(["fixed_ip", "mac", "name", "use_fixedip"]);
	});
});
