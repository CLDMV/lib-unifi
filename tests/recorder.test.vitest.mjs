/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/recorder.test.vitest.mjs
 *	@Date: 2026-11-28T04:52:28-08:00 (1795870348)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T08:59:44-08:00 (1796835584)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { createScrubber, isIpv6, scrub } from "./helpers/scrub.mjs";

/**
 * @fileoverview The fixture recorder's scrubber (tests/recorder.mjs) on
 * synthetic input, r4 form: an allow-list per recorder endpoint — keys the
 * endpoint's documented shape does not carry are DROPPED, and the r3 review's
 * surviving cases (string voucher codes, camelCase secret keys, bare MACs,
 * numeric secrets, IPv6 prefixes, data-bearing object keys) are all closed.
 * The recorder itself is the maintainer's tool and is never run by the suite —
 * only its scrubber is tested here.
 */

// Scrubber inputs below are generic private-range values (10.0.0.x), generic ULA IPv6 (fd00::/8) and documentation-range MACs on purpose: the scrubber has to
// replace private addresses, and it replaces documentation MACs too. Its stand-ins come from 192.0.2.0/24, 198.51.100.0/24 and 203.0.113.0/24, 2001:db8::/32 and
// 00:00:5e:00:53:00-63, so inputs outside those pools (the ULA, 10.0.0.x, MACs f0 and up) cannot collide with an output.
describe("the recorder's scrubber allow-list", () => {
	test("allowed keys keep their shape and are scrubbed; unknown keys are dropped", () => {
		const out = scrub(
			{
				meta: { rc: "ok" },
				data: [
					{
						_id: "a1b2c3d4e5f6a7b8c9d0e1f2",
						name: "Office AP 1st floor",
						hostname: "gateway.home.arpa",
						mac: "00:00:5e:00:53:f0",
						fixed_ip: "10.0.0.1",
						use_fixedip: true,
						// Not part of the endpoint's documented shape:
						serial: "SERIAL-EXAMPLE-1",
						last_ip: "10.0.0.2",
						attackerNote: "exfil-note"
					}
				]
			},
			createScrubber(),
			"legacy-user-records"
		);
		const rendered = JSON.stringify(out);
		for (const secret of [
			"Office AP 1st floor",
			"gateway.home.arpa",
			"00:00:5e:00:53:f0",
			"10.0.0.1",
			"a1b2c3d4e5f6a7b8c9d0e1f2",
			"SERIAL-EXAMPLE-1",
			"10.0.0.2",
			"exfil-note"
		]) {
			expect(rendered.includes(secret), secret).toBe(false);
		}
		// The dropped keys are gone, not merely scrubbed.
		expect(out.data[0]).not.toHaveProperty("serial");
		expect(out.data[0]).not.toHaveProperty("last_ip");
		expect(out.data[0]).not.toHaveProperty("attackerNote");
		// The allowed keys survived the drop pass.
		expect(out.data[0]).toHaveProperty("mac");
		expect(out.data[0]).toHaveProperty("fixed_ip");
		expect(out.meta).toEqual({ rc: "ok" });
	});

	test("the string voucher code is scrubbed; a camelCase spelling the shape does not carry is dropped", () => {
		const out = scrub(
			{
				data: [{ id: "a2b3c4d5-e6f7-4a8b-9c0d-2e3f4a5b6c7d", code: "ABC-123456", voucherCode: "XY-99-ZZ", name: "guest-24h" }]
			},
			createScrubber(),
			"official-hotspot-vouchers"
		);
		const rendered = JSON.stringify(out);
		for (const secret of ["ABC-123456", "XY-99-ZZ"]) {
			expect(rendered.includes(secret), secret).toBe(false);
		}
		expect(out.data[0]).not.toHaveProperty("voucherCode");
	});

	test("a finite number under an unknown key is dropped too — no numeric exception (review M-3)", () => {
		// The r4 review's surviving keys: the old pass kept a finite number under
		// any unknown key that was not itself a secret word, and the word regex
		// never matched camelCase — every one of these survived verbatim.
		const extras = {
			wpsPin: 12345670,
			pinCode: 4321,
			serialNumber: 987654321,
			accessCode: 99887766,
			guestCode: 55443322,
			latitude: 37.4219983,
			longitude: -122.084,
			gps_lat: 37.4219983,
			phone: 4155550100,
			ip_int: 3232235777,
			mac_int: 264865125549505
		};
		for (const endpoint of ["legacy-devices", "official-hotspot-vouchers", "legacy-clients", "official-wifi-broadcasts"]) {
			const out = scrub({ data: [{ ...extras }] }, createScrubber(), endpoint);
			const rendered = JSON.stringify(out);
			for (const [key, value] of Object.entries(extras)) {
				expect(rendered.includes(String(value)), `${endpoint} kept ${key}=${value}`).toBe(false);
				expect(out.data[0], `${endpoint} kept the key ${key}`).not.toHaveProperty(key);
			}
		}
	});

	test("x_shadow and x_password never survive", () => {
		const out = scrub(
			{
				data: [
					{
						_id: "r1a2b3c4d5e6f7a8b9c0d1e2",
						name: "device-auth-1",
						x_password: "live-radius-password",
						x_shadow: "$6$rounds=4096$salt$hash"
					}
				]
			},
			createScrubber(),
			"legacy-radius-users"
		);
		const rendered = JSON.stringify(out);
		expect(rendered.includes("live-radius-password")).toBe(false);
		expect(rendered.includes("$6$rounds")).toBe(false);
		expect(out.data[0]).not.toHaveProperty("x_shadow");
	});

	test("numeric password/psk and pin values are scrubbed — every value type", () => {
		const numeric = scrub(
			{ data: [{ _id: "r1a2b3c4d5e6f7a8b9c0d1e2", name: "device-auth-1", x_password: 12345678 }] },
			createScrubber(),
			"legacy-radius-users"
		);
		expect(numeric.data[0].x_password).not.toBe(12345678);
		// Keys the endpoint's shape does not carry are dropped whole.
		const dropped = scrub(
			{ data: [{ _id: "a1", name: "n", password: 12345678, psk: 987654, pin: "1234" }] },
			createScrubber(),
			"legacy-admins"
		);
		expect(dropped.data[0]).not.toHaveProperty("password");
		expect(dropped.data[0]).not.toHaveProperty("psk");
		expect(dropped.data[0]).not.toHaveProperty("pin");
	});

	test("bare 12-hex MACs are scrubbed like separated ones", () => {
		const scrubber = createScrubber();
		const out = scrub({ data: [{ mac: "00005e0053f9", hostname: "ap.example.test" }] }, scrubber, "legacy-clients");
		expect(out.data[0].mac).toMatch(/^00:00:5e:00:53:[0-9a-f]{2}$/);
		expect(out.data[0].mac).not.toBe("00005e0053f9");
	});

	test("a 4-group IPv6 prefix is read as an IPv6 and scrubbed", () => {
		expect(isIpv6("2001:db8:abcd:1234")).toBe(true);
		const out = scrub({ data: [{ ipaddr: "2001:db8:abcd:1234", name: "IoT" }] }, createScrubber(), "legacy-networkconf");
		expect(out.data[0].ipaddr).toMatch(/^2001:db8:/);
		expect(out.data[0].ipaddr).not.toBe("2001:db8:abcd:1234");
		// Clock times still do not qualify.
		expect(isIpv6("12:34:56")).toBe(false);
	});

	test("MACs and hostnames used as object keys are dropped", () => {
		const out = scrub(
			{
				data: [
					{
						mac: "00:00:5e:00:53:f1",
						"00:00:5e:00:53:f0": { ip: "10.0.0.3" },
						"router.example.com": { ip: "10.0.0.4" }
					}
				]
			},
			createScrubber(),
			"legacy-clients"
		);
		const rendered = JSON.stringify(out);
		expect(rendered.includes("00:00:5e:00:53:f0")).toBe(false);
		expect(rendered.includes("router.example.com")).toBe(false);
		expect(out.data[0]).not.toHaveProperty("00:00:5e:00:53:f0");
		expect(out.data[0]).not.toHaveProperty("router.example.com");
		// The allowed row keys survived.
		expect(out.data[0].mac).toMatch(/^00:00:5e:00:53:/);
		// A documentation MAC is replaced too, not merely normalised.
		expect(out.data[0].mac).not.toBe("00:00:5e:00:53:f1");
	});

	test("a __proto__ key is dropped and cannot pollute the output", () => {
		const input = JSON.parse('{"meta":{"rc":"ok"},"data":[{"_id":"a1","__proto__":{"polluted":"yes"},"name":"n"}]}');
		const out = scrub(input, createScrubber(), "legacy-user-records");
		expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
		expect(Object.getPrototypeOf(out.data[0])).toBe(Object.prototype);
		expect(Object.getOwnPropertyNames(out.data[0])).not.toContain("__proto__");
		expect(JSON.stringify(out)).not.toContain("polluted");
	});

	test("an endpoint the allow-list does not know is refused, not scrubbed open", () => {
		expect(() => scrub({ a: 1 }, createScrubber(), "made-up-endpoint")).toThrow(/allow-list/);
		expect(() => scrub({ a: 1 }, createScrubber(), "")).toThrow(/allow-list/);
	});

	test("country codes are scrubbed too — the fail-closed reading of `code`", () => {
		const out = scrub({ data: [{ code: "DE", name: "Germany" }] }, createScrubber(), "official-countries");
		expect(JSON.stringify(out)).not.toContain('"DE"');
	});
});

describe("the scrubber's value passes (unchanged behaviour on allowed keys)", () => {
	const SYNTHETIC = {
		meta: { rc: "ok" },
		data: [
			{
				_id: "a1b2c3d4e5f6a7b8c9d0e1f2",
				name: "Front desk printer",
				hostname: "printer.home.arpa",
				mac: "00:00:5e:00:53:f0",
				fixed_ip: "10.0.0.1",
				use_fixedip: true,
				local_dns_record: "printer.home.arpa"
			}
		]
	};

	test("names, MACs, IPs and ids are all replaced", () => {
		const out = scrub(SYNTHETIC, createScrubber(), "legacy-user-records");
		const rendered = JSON.stringify(out);
		for (const secret of ["Front desk printer", "printer.home.arpa", "00:00:5e:00:53:f0", "10.0.0.1", "a1b2c3d4e5f6a7b8c9d0e1f2"]) {
			expect(rendered.includes(secret), secret).toBe(false);
		}
	});

	test("MACs map into the documentation range consistently", () => {
		const scrubber = createScrubber();
		const out = scrub(
			{ data: [{ mac: "00:00:5e:00:53:f0" }, { mac: "00:00:5e:00:53:f0" }, { mac: "00-00-5E-00-53-F1" }] },
			scrubber,
			"legacy-clients"
		);
		expect(out.data[0].mac).toBe(out.data[1].mac);
		expect(out.data[0].mac).toMatch(/^00:00:5e:00:53:[0-9a-f]{2}$/);
		expect(out.data[2].mac).toMatch(/^00:00:5e:00:53:[0-9a-f]{2}$/);
		expect(out.data[0].mac).not.toBe(out.data[2].mac);
		// Documentation inputs are replaced, not merely normalised.
		expect(out.data[0].mac).not.toBe("00:00:5e:00:53:f0");
		expect(out.data[2].mac).not.toBe("00:00:5e:00:53:f1");
	});

	test("IPs land in the RFC 5737 documentation blocks", () => {
		const out = scrub({ data: [{ fixed_ip: "10.0.0.3" }, { fixed_ip: "10.0.0.1" }] }, createScrubber(), "legacy-clients");
		for (const ip of [out.data[0].fixed_ip, out.data[1].fixed_ip]) {
			expect(ip).toMatch(/^(192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}$/);
		}
	});

	test("ids become patterned stand-ins, not real-shaped ids", () => {
		const out = scrub(
			{ data: [{ _id: "d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c" }, { _id: "a1b2c3d4e5f6a7b8c9d0e1f2" }] },
			createScrubber(),
			"legacy-user-records"
		);
		expect(out.data[0]._id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
		expect(out.data[0]._id).not.toBe("d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c");
		expect(out.data[1]._id).toMatch(/^[0-9a-f]{24}$/);
		expect(out.data[1]._id).not.toBe("a1b2c3d4e5f6a7b8c9d0e1f2");
	});

	test("a shared scrubber maps the same source value to the same stand-in across calls", () => {
		const scrubber = createScrubber();
		const first = scrub({ data: [{ mac: "00:00:5e:00:53:f0", fixed_ip: "10.0.0.3" }] }, scrubber, "legacy-clients");
		const second = scrub({ data: [{ mac: "00:00:5e:00:53:f0", fixed_ip: "10.0.0.3" }] }, scrubber, "legacy-clients");
		expect(second).toEqual(first);
	});

	test("IPv6 addresses map into 2001:db8::/32", () => {
		const out = scrub({ data: [{ ipaddr: "2001:db8:abcd::1" }, { ipaddr: "fd00::5" }] }, createScrubber(), "legacy-networkconf");
		for (const ip of [out.data[0].ipaddr, out.data[1].ipaddr]) {
			expect(ip).toMatch(/^2001:db8:/);
		}
		expect(out.data[0].ipaddr).not.toBe("2001:db8:abcd::1");
	});

	test("numbers under code/id/secret keys are scrubbed; unknown keys drop their numbers too (review M-3)", () => {
		const out = scrub(
			{ data: [{ code: 4861409510, _id: 12345, secret: 999, wpsPin: 555, portIdx: 1 }], count: 3 },
			createScrubber(),
			"legacy-radius-users"
		);
		expect(out.data[0].code).not.toBe(4861409510);
		expect(out.data[0]._id).not.toBe(12345);
		expect(out.data[0].secret).not.toBe(999);
		// The numeric exception is gone: a number under an unknown key is
		// dropped with the key, not kept as telemetry. (vlan IS in this
		// endpoint's shape and survives; wpsPin and portIdx are not.)
		expect(out.data[0]).not.toHaveProperty("wpsPin");
		expect(out.data[0]).not.toHaveProperty("portIdx");
		// `count` rides the envelope keys.
		expect(out.count).toBe(3);
	});

	test("only RFC 2606 names survive the domain pass", () => {
		const out = scrub(
			{ data: [{ local_dns_record: "nas.home.arpa", name: "keep-docs.example.com" }] },
			createScrubber(),
			"legacy-user-records"
		);
		expect(out.data[0].local_dns_record).not.toContain("home.arpa");
		expect(out.data[0].name).toBe("name-example");
	});
});
