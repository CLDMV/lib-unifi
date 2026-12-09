/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/detect-defaults.test.vitest.mjs
 *	@Date: 2026-12-09T13:39:06-08:00 (1796852346)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T13:47:52-08:00 (1796852872)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

// The default readers, wired to the node modules they read. Both modules are
// replaced here, so nothing in this file reads the host: the route table and the
// interface list are hand-written. Kept apart from detect.test.vitest.mjs because
// the mock would also replace fs and os for the composed slothlet instance there.
const readFile = vi.hoisted(() => vi.fn());
const networkInterfaces = vi.hoisted(() => vi.fn());
// The mocked host is big-endian, so a hard-coded little-endian default decodes the wrong address.
const endianness = vi.hoisted(() => vi.fn(() => "BE"));
vi.mock("node:fs/promises", () => ({ readFile }));
vi.mock("node:os", () => ({ networkInterfaces, endianness }));

const { detectController } = await import("../src/lib/detect.mjs");

// The built-in reader is Linux only, and its default platform is process.platform: pin it so the
// suite means the same thing on any machine, and restore it afterwards.
const realPlatform = Object.getOwnPropertyDescriptor(process, "platform");
const setPlatform = (value) => Object.defineProperty(process, "platform", { ...realPlatform, value });
beforeAll(() => setPlatform("linux"));
afterAll(() => Object.defineProperty(process, "platform", realPlatform));
beforeEach(() => readFile.mockClear());

describe("detectController: the default readers are wired", () => {
	test("with no options the gateway comes from the real-reader path: fs readFile of /proc/net/route, decoded for the host's endianness (big-endian here)", async () => {
		readFile.mockResolvedValue(
			"Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\neth-test0\t00000000\tC0000201\t0003\t0\t0\t100\t00000000\t0\t0\t0\n"
		);
		const found = await detectController();
		expect(found).toEqual({ baseUrl: "https://192.0.2.1", source: "gateway" });
		expect(readFile).toHaveBeenCalledWith("/proc/net/route", "utf8");
		expect(networkInterfaces).not.toHaveBeenCalled();
		expect(endianness).toHaveBeenCalled();
	});

	test("the default platform is process.platform: on another platform the built-in reader refuses and reads nothing", async () => {
		setPlatform("darwin");
		try {
			const err = await detectController().then(
				() => null,
				(e) => e
			);
			expect(err?.name).toBe("DetectError");
			expect(err?.code).toBe("DETECT_UNSUPPORTED_PLATFORM");
			expect(readFile).not.toHaveBeenCalled();
		} finally {
			setPlatform("linux");
		}
	});

	test("the interface variant defaults to os.networkInterfaces", async () => {
		networkInterfaces.mockReturnValue({
			"eth-test0": [{ address: "198.51.100.77", netmask: "255.255.255.0", family: "IPv4", internal: false }]
		});
		const found = await detectController({ source: "interface" });
		expect(found).toEqual({ baseUrl: "https://198.51.100.1", source: "interface" });
		expect(networkInterfaces).toHaveBeenCalledTimes(1);
	});
});
