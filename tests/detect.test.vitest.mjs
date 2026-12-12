/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/detect.test.vitest.mjs
 *	@Date: 2026-12-09T13:29:46-08:00 (1796851786)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T13:47:52-08:00 (1796852872)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { createUnifi, detectController } from "@cldmv/lib-unifi";
import { DetectError, isUnifiError } from "../src/lib/errors.mjs";
import { readDefaultGateway } from "../src/lib/detect.mjs";

// Every test stubs every reader: nothing here reads the host's real gateway or
// interfaces. Addresses are documentation ranges only (RFC 5737, RFC 3849); the
// interface names are made up. 169.254.0.0/16 is the RFC 3927 link-local range.

/** A stub interface table in the shape of `os.networkInterfaces()`. */
function ifaces(table) {
	return () => table;
}
const v4 = (address, extra = {}) => ({ address, netmask: "255.255.255.0", family: "IPv4", internal: false, ...extra });
const v6 = (address, extra = {}) => ({ address, netmask: "ffff:ffff:ffff:ffff::", family: "IPv6", internal: false, ...extra });
const LOOPBACK = [v4("127.0.0.1", { netmask: "255.0.0.0", internal: true })];

/** Asserts a rejection is a typed library error with the given code and class name. */
async function expectTyped(promise, name, code) {
	const err = await promise.then(
		() => null,
		(e) => e
	);
	expect(err, "expected a rejection").not.toBeNull();
	expect(err.name).toBe(name);
	expect(err.code).toBe(code);
	expect(isUnifiError(err, code)).toBe(true);
	return err;
}

// The CLI's version exits the process and logs on failure; the helper must do neither.
const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
	throw new Error("process.exit must never be called");
});
const consoleSpies = ["log", "info", "warn", "error", "debug"].map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
afterEach(() => {
	exitSpy.mockClear();
	for (const spy of consoleSpies) spy.mockClear();
});

describe("detectController: the gateway variant", () => {
	test("returns the default gateway as an https origin on port 443, source 'gateway' (the default variant)", async () => {
		const gateway = vi.fn(async () => "192.0.2.1");
		const networkInterfaces = vi.fn(ifaces({}));
		const found = await detectController({ gateway, networkInterfaces });
		expect(found).toEqual({ baseUrl: "https://192.0.2.1", source: "gateway" });
		expect(gateway).toHaveBeenCalledTimes(1);
		expect(networkInterfaces).not.toHaveBeenCalled();
	});

	test("an explicit source 'gateway' is the same variant", async () => {
		const found = await detectController({ source: "gateway", gateway: async () => "198.51.100.1" });
		expect(found).toEqual({ baseUrl: "https://198.51.100.1", source: "gateway" });
	});

	test("a synchronous gateway reader works too", async () => {
		const found = await detectController({ gateway: () => "203.0.113.1" });
		expect(found.baseUrl).toBe("https://203.0.113.1");
	});

	test("the port is overridable (number or digit string) and lands in the origin", async () => {
		const gateway = async () => "192.0.2.1";
		expect((await detectController({ gateway, port: 8443 })).baseUrl).toBe("https://192.0.2.1:8443");
		expect((await detectController({ gateway, port: "8443" })).baseUrl).toBe("https://192.0.2.1:8443");
		expect((await detectController({ gateway, port: 443 })).baseUrl).toBe("https://192.0.2.1");
		expect((await detectController({ gateway, port: 1 })).baseUrl).toBe("https://192.0.2.1:1");
		expect((await detectController({ gateway, port: 65535 })).baseUrl).toBe("https://192.0.2.1:65535");
	});

	test.each([
		0,
		65536,
		-1,
		1.5,
		Number.NaN,
		Number.POSITIVE_INFINITY,
		"",
		"abc",
		"443abc",
		"44 3",
		" 443",
		"0x1bb",
		"-443",
		null,
		true,
		{}
	])("rejects the invalid port %j with a typed ValidationError before any reader runs", async (port) => {
		const gateway = vi.fn(async () => "192.0.2.1");
		await expectTyped(detectController({ gateway, port }), "ValidationError", "DETECT_PORT_INVALID");
		expect(gateway).not.toHaveBeenCalled();
	});

	test("no default gateway throws DetectError DETECT_NO_GATEWAY — never a loopback guess, never an exit or a log", async () => {
		for (const none of [null, undefined, ""]) {
			await expectTyped(detectController({ gateway: async () => none }), "DetectError", "DETECT_NO_GATEWAY");
		}
		expect(exitSpy).not.toHaveBeenCalled();
		for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
	});

	test("a gateway reader that throws is wrapped as DETECT_READ_FAILED with the cause kept", async () => {
		const boom = new Error("route table unreadable");
		const err = await expectTyped(
			detectController({
				gateway: async () => {
					throw boom;
				}
			}),
			"DetectError",
			"DETECT_READ_FAILED"
		);
		expect(err.cause).toBe(boom);
		expect(exitSpy).not.toHaveBeenCalled();
		for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
	});

	test.each([
		"2001:db8::1",
		"fe80::1",
		"gw.example.com",
		"192.0.2.256",
		"192.0.2",
		"192.0.2.1.5",
		"192.0.2.01.1",
		"0.0.0.0",
		"192.0.2.1:443",
		"192. 0.2.1"
	])("a gateway that is not a plain IPv4 address (%j) is DETECT_GATEWAY_INVALID, not folded into a URL", async (bad) => {
		await expectTyped(detectController({ gateway: async () => bad }), "DetectError", "DETECT_GATEWAY_INVALID");
	});

	test.each(["127.0.0.1", "127.1.2.3", "0.1.2.3", "255.255.255.255", "224.0.0.1", "239.255.255.250", "240.0.0.1", "169.254.0.7"])(
		"a gateway in a reserved range (%s: loopback, broadcast, multicast, link-local) is DETECT_GATEWAY_INVALID, the same as the interface path",
		async (bad) => {
			await expectTyped(detectController({ gateway: async () => bad }), "DetectError", "DETECT_GATEWAY_INVALID");
		}
	);

	test("a DetectError from a gateway reader passes through unchanged", async () => {
		const own = new DetectError("DETECT_UNSUPPORTED_PLATFORM", "custom reader refuses");
		const err = await expectTyped(
			detectController({
				gateway: async () => {
					throw own;
				}
			}),
			"DetectError",
			"DETECT_UNSUPPORTED_PLATFORM"
		);
		expect(err).toBe(own);
	});

	test("a non-string gateway answer (an object) is DETECT_GATEWAY_INVALID", async () => {
		await expectTyped(detectController({ gateway: async () => ({ gateway: "192.0.2.1" }) }), "DetectError", "DETECT_GATEWAY_INVALID");
	});
});

describe("detectController: the interface variant", () => {
	test("returns the .1 of the first non-internal IPv4 interface, source 'interface'", async () => {
		const networkInterfaces = ifaces({ "lo-test0": LOOPBACK, "eth-test0": [v6("2001:db8::5"), v4("198.51.100.77")] });
		const gateway = vi.fn(async () => "192.0.2.1");
		const found = await detectController({ source: "interface", networkInterfaces, gateway });
		expect(found).toEqual({ baseUrl: "https://198.51.100.1", source: "interface" });
		expect(gateway).not.toHaveBeenCalled();
	});

	test("the port is overridable here too", async () => {
		const networkInterfaces = ifaces({ "eth-test0": [v4("198.51.100.77")] });
		const found = await detectController({ source: "interface", networkInterfaces, port: 8443 });
		expect(found.baseUrl).toBe("https://198.51.100.1:8443");
	});

	test("the reader's own order decides 'first': the first qualifying interface wins", async () => {
		const networkInterfaces = ifaces({ "eth-test1": [v4("203.0.113.9")], "eth-test0": [v4("198.51.100.9")] });
		const found = await detectController({ source: "interface", networkInterfaces });
		expect(found.baseUrl).toBe("https://203.0.113.1");
	});

	test("an IPv6-only host throws DETECT_NO_INTERFACE — no 127.0.0.1 fallback", async () => {
		const networkInterfaces = ifaces({ "lo-test0": LOOPBACK, "eth-test0": [v6("2001:db8::5")] });
		await expectTyped(detectController({ source: "interface", networkInterfaces }), "DetectError", "DETECT_NO_INTERFACE");
		expect(exitSpy).not.toHaveBeenCalled();
		for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
	});

	test("only internal interfaces, or none at all, throws DETECT_NO_INTERFACE", async () => {
		await expectTyped(
			detectController({ source: "interface", networkInterfaces: ifaces({ "lo-test0": LOOPBACK }) }),
			"DetectError",
			"DETECT_NO_INTERFACE"
		);
		await expectTyped(detectController({ source: "interface", networkInterfaces: ifaces({}) }), "DetectError", "DETECT_NO_INTERFACE");
	});

	test("link-local (169.254/16) and loopback addresses are not a LAN: skipped for the next interface", async () => {
		const networkInterfaces = ifaces({
			"eth-test0": [v4("169.254.0.7", { netmask: "255.255.0.0" })],
			"eth-test1": [v4("127.0.0.9", { netmask: "255.0.0.0" })],
			"eth-test2": [v4("203.0.113.40")]
		});
		const found = await detectController({ source: "interface", networkInterfaces });
		expect(found.baseUrl).toBe("https://203.0.113.1");
		await expectTyped(
			detectController({
				source: "interface",
				networkInterfaces: ifaces({ "eth-test0": [v4("169.254.0.7", { netmask: "255.255.0.0" })] })
			}),
			"DetectError",
			"DETECT_NO_INTERFACE"
		);
	});

	test("an older Node's numeric family (4) still counts as IPv4, and 6 does not", async () => {
		const networkInterfaces = ifaces({
			"eth-test0": [
				{ ...v6("2001:db8::5"), family: 6 },
				{ ...v4("198.51.100.20"), family: 4 }
			]
		});
		const found = await detectController({ source: "interface", networkInterfaces });
		expect(found.baseUrl).toBe("https://198.51.100.1");
	});

	test("an undefined interface entry and a malformed address are skipped, not thrown on", async () => {
		const networkInterfaces = ifaces({
			"eth-test0": undefined,
			"eth-test1": [v4("198.51.100"), v4("198.51.100.300"), v4("not-an-address")],
			"eth-test2": [v4("203.0.113.40")]
		});
		const found = await detectController({ source: "interface", networkInterfaces });
		expect(found.baseUrl).toBe("https://203.0.113.1");
	});

	test("a DetectError from an interface reader passes through unchanged, the same as the gateway path", async () => {
		const own = new DetectError("DETECT_UNSUPPORTED_PLATFORM", "custom reader refuses");
		const err = await expectTyped(
			detectController({
				source: "interface",
				networkInterfaces: () => {
					throw own;
				}
			}),
			"DetectError",
			"DETECT_UNSUPPORTED_PLATFORM"
		);
		expect(err).toBe(own);
	});

	test("multicast and broadcast addresses are not a LAN interface either", async () => {
		const networkInterfaces = ifaces({ "eth-test0": [v4("224.0.0.5"), v4("255.255.255.255")], "eth-test1": [v4("203.0.113.40")] });
		expect((await detectController({ source: "interface", networkInterfaces })).baseUrl).toBe("https://203.0.113.1");
	});

	test("an interface reader that throws is DETECT_READ_FAILED with the cause kept", async () => {
		const boom = new Error("uv_interface_addresses failed");
		const err = await expectTyped(
			detectController({
				source: "interface",
				networkInterfaces: () => {
					throw boom;
				}
			}),
			"DetectError",
			"DETECT_READ_FAILED"
		);
		expect(err.cause).toBe(boom);
	});
});

describe("detectController: option validation", () => {
	test("an unknown source is a typed ValidationError, not a silent default", async () => {
		await expectTyped(detectController({ source: "magic", gateway: async () => "192.0.2.1" }), "ValidationError", "DETECT_SOURCE_INVALID");
		await expectTyped(detectController({ source: "", gateway: async () => "192.0.2.1" }), "ValidationError", "DETECT_SOURCE_INVALID");
	});

	test("a reader option that is not a function is a typed ValidationError", async () => {
		await expectTyped(detectController({ gateway: "192.0.2.1" }), "ValidationError", "DETECT_READER_INVALID");
		await expectTyped(
			detectController({ source: "interface", networkInterfaces: { eth: [] } }),
			"ValidationError",
			"DETECT_READER_INVALID"
		);
	});
});

describe("detectController: opt-in, alongside createUnifi", () => {
	// A bare createUnifi call must not run detection: the explicit baseUrl stays required.
	test("createUnifi still requires an explicit baseUrl — detection never runs implicitly", async () => {
		const fetch = vi.fn(async () => new Response("{}", { status: 404 }));
		await expect(createUnifi({ fetch })).rejects.toMatchObject({ code: "CONFIG_BASE_URL_REQUIRED" });
		expect(fetch).not.toHaveBeenCalled();
	});

	test("the result's baseUrl is what createUnifi takes", async () => {
		const { baseUrl } = await detectController({ gateway: async () => "192.0.2.1", port: 8443 });
		const fetch = vi.fn(async () => new Response("{}", { status: 404 }));
		const unifi = await createUnifi({ baseUrl, fetch });
		try {
			expect(typeof unifi.capabilities).toBe("function");
			expect(fetch).not.toHaveBeenCalled();
		} finally {
			await unifi.slothlet.shutdown();
		}
	});
});

// The default gateway reader: Linux's /proc/net/route, parsed from hand-written text. The
// destination, gateway and mask columns are little-endian hex: 192.0.2.1 is 010200C0,
// 198.51.100.1 is 016433C6, 203.0.113.1 is 017100CB.
const ROUTE_HEADER = "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT";
const route = (iface, dest, gw, flags, metric, mask) => `${iface}\t${dest}\t${gw}\t${flags}\t0\t0\t${metric}\t${mask}\t0\t0\t0`;
const table = (...rows) => `${[ROUTE_HEADER, ...rows].join("\n")}\n`;

describe("readDefaultGateway (the built-in Linux reader)", () => {
	test("decodes the little-endian hex gateway of the default route", async () => {
		const readFile = vi.fn(async () =>
			table(
				route("eth-test0", "00000000", "010200C0", "0003", 100, "00000000"),
				route("eth-test0", "000200C0", "00000000", "0001", 100, "00FFFFFF")
			)
		);
		expect(await readDefaultGateway({ platform: "linux", endianness: "LE", readFile })).toBe("192.0.2.1");
		expect(readFile).toHaveBeenCalledWith("/proc/net/route", "utf8");
	});

	test("with several default routes the lowest metric wins; a row without the gateway flag is not a default gateway", async () => {
		const text = table(
			route("eth-test1", "00000000", "017100CB", "0003", 600, "00000000"),
			route("eth-test0", "00000000", "016433C6", "0003", 100, "00000000"),
			route("eth-test2", "00000000", "010200C0", "0001", 1, "00000000")
		);
		expect(await readDefaultGateway({ platform: "linux", endianness: "LE", readFile: async () => text })).toBe("198.51.100.1");
	});

	test("a route that is down (no UP flag) or not a default (non-zero destination or mask) is skipped", async () => {
		const text = table(
			route("eth-test0", "00000000", "010200C0", "0002", 1, "00000000"),
			route("eth-test1", "000200C0", "017100CB", "0003", 1, "00FFFFFF"),
			route("eth-test2", "00000000", "016433C6", "0003", 5, "00FFFFFF")
		);
		expect(await readDefaultGateway({ platform: "linux", endianness: "LE", readFile: async () => text })).toBeNull();
	});

	test("no default route, an empty file and junk lines give null, not a throw", async () => {
		expect(await readDefaultGateway({ platform: "linux", endianness: "LE", readFile: async () => table() })).toBeNull();
		expect(await readDefaultGateway({ platform: "linux", endianness: "LE", readFile: async () => "" })).toBeNull();
		const junk = table(
			"garbage",
			"eth-test0\tzzzzzzzz\t010200C0\t0003\t0\t0\t1\t00000000",
			route("eth-test0", "00000000", "010200C0", "0003", 1, "00000000")
		);
		expect(await readDefaultGateway({ platform: "linux", endianness: "LE", readFile: async () => junk })).toBe("192.0.2.1");
	});

	test("big-endian hosts print the gateway in network order: C0000201 is 192.0.2.1, and the same text on a little-endian host is not", async () => {
		const text = table(route("eth-test0", "00000000", "C0000201", "0003", 100, "00000000"));
		expect(await readDefaultGateway({ platform: "linux", endianness: "BE", readFile: async () => text })).toBe("192.0.2.1");
		expect(await readDefaultGateway({ platform: "linux", endianness: "LE", readFile: async () => text })).toBe("1.2.0.192");
	});

	test.each(["le", "be", "LE ", "big", "", null, 1, true, {}])(
		'an endianness other than "LE" or "BE" (%j) is a typed ValidationError and nothing is read',
		async (endianness) => {
			const readFile = vi.fn(async () => table());
			await expectTyped(readDefaultGateway({ platform: "linux", endianness, readFile }), "ValidationError", "DETECT_ENDIANNESS_INVALID");
			expect(readFile).not.toHaveBeenCalled();
		}
	);

	test("the metric is parsed strictly: a row whose metric is not all digits is skipped", async () => {
		const text = table(
			route("eth-test0", "00000000", "010200C0", "0003", "1abc", "00000000"),
			route("eth-test1", "00000000", "016433C6", "0003", "-1", "00000000"),
			route("eth-test2", "00000000", "017100CB", "0003", 100, "00000000")
		);
		expect(await readDefaultGateway({ platform: "linux", endianness: "LE", readFile: async () => text })).toBe("203.0.113.1");
	});

	test("a default route whose gateway is 0.0.0.0 (on-link) is not a gateway", async () => {
		const text = table(route("eth-test0", "00000000", "00000000", "0003", 1, "00000000"));
		expect(await readDefaultGateway({ platform: "linux", endianness: "LE", readFile: async () => text })).toBeNull();
	});

	test("another platform is a typed DETECT_UNSUPPORTED_PLATFORM that points at the injectable reader, and reads nothing", async () => {
		const readFile = vi.fn();
		for (const platform of ["win32", "darwin", "freebsd"]) {
			const err = await expectTyped(readDefaultGateway({ platform, readFile }), "DetectError", "DETECT_UNSUPPORTED_PLATFORM");
			expect(err.message).toContain("gateway");
		}
		expect(readFile).not.toHaveBeenCalled();
	});

	test("an unreadable route table is DETECT_READ_FAILED with the cause kept", async () => {
		const boom = Object.assign(new Error("no such file"), { code: "ENOENT" });
		const err = await expectTyped(
			readDefaultGateway({
				platform: "linux",
				readFile: async () => {
					throw boom;
				}
			}),
			"DetectError",
			"DETECT_READ_FAILED"
		);
		expect(err.cause).toBe(boom);
	});
});
