/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/tls-pins.test.vitest.mjs
 *	@Date: 2026-12-09T21:00:00-08:00 (1796878800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T21:00:00-08:00 (1796878800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test, vi } from "vitest";
import { createHash } from "node:crypto";
import { createUnifi, identifyController } from "@cldmv/lib-unifi";
import { resolveConfig } from "../src/lib/config.mjs";
import { formatSpkiPin, parseSpkiPin } from "../src/lib/tls/pins.mjs";

/**
 * @fileoverview SPKI pin parsing and the `tls.spkiPins` config contract (CLDMV/lib-unifi#29): the four
 * accepted spellings, the strict refusals, the `createUnifi` / `identifyController` config codes, and that
 * a refused pin list never reaches the credential getter (#22). Pure: nothing connects.
 */

const DIGEST = createHash("sha256").update("documentation key").digest();
const B64 = DIGEST.toString("base64");
const HEX = DIGEST.toString("hex");
const COLON_HEX = HEX.match(/../g).join(":");
const CONTROLLER = "https://192.0.2.1";
const CREDS = { apiKey: "doc-api-key" };

/** A valid pin that differs per index. */
const pinFor = (index) => formatSpkiPin(createHash("sha256").update(`key ${index}`).digest());

/** The error a promise rejects with, or null. */
async function rejection(promise) {
	try {
		await promise;
	} catch (err) {
		return err;
	}
	return null;
}

describe("parseSpkiPin accepts four spellings of one 32-byte digest", () => {
	test.each([
		["sha256/<base64>", `sha256/${B64}`],
		["SHA256/<base64> (prefix case-insensitive)", `SHA256/${B64}`],
		["sha256//<base64> (curl --pinnedpubkey)", `sha256//${B64}`],
		["bare base64 (the HPKP header value)", B64],
		["bare base64 without its padding", B64.slice(0, 43)],
		["64 hex digits", HEX],
		["upper-case hex", HEX.toUpperCase()],
		["colon-separated hex (openssl dgst)", COLON_HEX],
		["surrounding whitespace is trimmed", `  sha256/${B64}\n`]
	])("%s", (_label, text) => {
		const parsed = parseSpkiPin(text);
		expect(Buffer.isBuffer(parsed)).toBe(true);
		expect(parsed.equals(DIGEST)).toBe(true);
	});

	// A digest whose base64 starts with "/" (first byte 0xfc to 0xff) next to the "sha256/" prefix looks like curl's "sha256//": about one key in
	// sixty-four. The leading "/" belongs to the digest unless the rest, with it, is not a digest.
	describe("a digest whose base64 starts with a slash", () => {
		const slashy = Buffer.concat([Buffer.from([0xff]), DIGEST.subarray(1)]);
		const slashB64 = slashy.toString("base64");

		test("the base64 really starts with a slash", () => {
			expect(slashB64[0]).toBe("/");
		});

		test.each([
			["sha256/<base64>", `sha256/${slashB64}`],
			["sha256//<base64> (curl)", `sha256//${slashB64}`],
			["bare base64", slashB64],
			["unpadded base64 behind sha256/", `sha256/${slashB64.slice(0, 43)}`],
			["unpadded base64 behind sha256//", `sha256//${slashB64.slice(0, 43)}`]
		])("%s parses to the same digest", (_label, text) => {
			expect(parseSpkiPin(text)?.equals(slashy)).toBe(true);
		});

		test("formatSpkiPin and parseSpkiPin round-trip it", () => {
			expect(parseSpkiPin(formatSpkiPin(slashy))?.equals(slashy)).toBe(true);
		});
	});

	test("formatSpkiPin always prints sha256/<base64>, 44 characters of base64", () => {
		const text = formatSpkiPin(DIGEST);
		expect(text).toBe(`sha256/${B64}`);
		expect(text.slice("sha256/".length)).toHaveLength(44);
		expect(parseSpkiPin(text).equals(DIGEST)).toBe(true);
	});

	test("formatSpkiPin refuses anything but 32 bytes", () => {
		expect(() => formatSpkiPin(Buffer.alloc(31))).toThrow(TypeError);
		expect(() => formatSpkiPin("not a buffer")).toThrow(TypeError);
	});
});

describe("parseSpkiPin is strict", () => {
	const bytes = (count) => Buffer.alloc(count, 7);
	test.each([
		["31 bytes of base64", bytes(31).toString("base64")],
		["33 bytes of base64", bytes(33).toString("base64")],
		["31 bytes behind sha256/", `sha256/${bytes(31).toString("base64")}`],
		["an invalid character the lenient decoder would drop", `${B64.slice(0, 10)}!${B64.slice(10)}`],
		["a base64url dash", `${"A".repeat(42)}-=`],
		["a base64url underscore", `${"A".repeat(42)}_=`],
		["63 hex digits", HEX.slice(1)],
		["65 hex digits", `${HEX}0`],
		["hex with a mixed-in non-hex character", `${HEX.slice(0, 63)}g`],
		["colon hex with a missing pair", COLON_HEX.slice(3)],
		["a hex digest behind sha256/", `sha256/${HEX}`],
		["a different hash prefix", `sha1/${B64}`],
		["an empty string", ""],
		["only whitespace", "   "],
		["only the prefix", "sha256/"]
	])("refuses %s", (_label, text) => {
		expect(parseSpkiPin(text)).toBeNull();
	});

	test.each([[null], [undefined], [42], [{}], [["sha256/x"]], [Buffer.alloc(32)]])("refuses a non-string (%j)", (value) => {
		expect(parseSpkiPin(value)).toBeNull();
	});
});

describe("tls.spkiPins config codes", () => {
	const fetch = () => {};

	test.each([
		["tls is a string", { baseUrl: CONTROLLER, tls: "pins" }, "CONFIG_TLS_INVALID"],
		["tls is a number", { baseUrl: CONTROLLER, tls: 5 }, "CONFIG_TLS_INVALID"],
		["tls is an array", { baseUrl: CONTROLLER, tls: [] }, "CONFIG_TLS_INVALID"],
		["spkiPins is a string", { baseUrl: CONTROLLER, tls: { spkiPins: pinFor(1) } }, "CONFIG_TLS_PINS_INVALID"],
		["spkiPins is empty", { baseUrl: CONTROLLER, tls: { spkiPins: [] } }, "CONFIG_TLS_PINS_INVALID"],
		[
			"spkiPins has 33 entries",
			{ baseUrl: CONTROLLER, tls: { spkiPins: Array.from({ length: 33 }, (_, i) => pinFor(i)) } },
			"CONFIG_TLS_PINS_INVALID"
		],
		["an entry is not a pin", { baseUrl: CONTROLLER, tls: { spkiPins: [pinFor(1), "pin"] } }, "CONFIG_TLS_PIN_INVALID"],
		["an entry is not a string", { baseUrl: CONTROLLER, tls: { spkiPins: [pinFor(1), 7] } }, "CONFIG_TLS_PIN_INVALID"],
		["a pin and a fetch together", { baseUrl: CONTROLLER, fetch, tls: { spkiPins: [pinFor(1)] } }, "CONFIG_TLS_PINS_WITH_FETCH"],
		["neither a fetch nor pins", { baseUrl: CONTROLLER }, "CONFIG_FETCH_REQUIRED"],
		["a non-function fetch and no pins", { baseUrl: CONTROLLER, fetch: "nope" }, "CONFIG_FETCH_REQUIRED"],
		["a non-function fetch next to pins", { baseUrl: CONTROLLER, fetch: "nope", tls: { spkiPins: [pinFor(1)] } }, "CONFIG_FETCH_REQUIRED"]
	])("%s -> %s, with the credential getter never called", async (_label, config, code) => {
		const getter = vi.fn(() => CREDS);
		const err = await rejection(createUnifi({ ...config, credentials: getter }));
		expect(err?.name).toBe("ConfigError");
		expect(err.code).toBe(code);
		expect(getter).not.toHaveBeenCalled();
	});

	test("the invalid-entry message names the index and never a configured value", async () => {
		const err = await rejection(createUnifi({ baseUrl: CONTROLLER, tls: { spkiPins: [pinFor(1), pinFor(2), "not-a-pin"] } }));
		expect(err.code).toBe("CONFIG_TLS_PIN_INVALID");
		expect(err.message).toContain("2");
		expect(err.message).not.toContain(pinFor(1));
		expect(err.message).not.toContain(pinFor(2));
	});

	test("an entry that looks like a URL with userinfo is redacted in the message", async () => {
		const err = await rejection(createUnifi({ baseUrl: CONTROLLER, tls: { spkiPins: ["https://op:doc-secret@192.0.2.1/"] } }));
		expect(err.code).toBe("CONFIG_TLS_PIN_INVALID");
		expect(err.message).not.toContain("doc-secret");
	});

	test("identifyController refuses the same configs before sending anything", async () => {
		const send = vi.fn();
		const both = await rejection(identifyController({ baseUrl: CONTROLLER, fetch: send, tls: { spkiPins: [pinFor(1)] } }));
		expect(both?.code).toBe("CONFIG_TLS_PINS_WITH_FETCH");
		const bad = await rejection(identifyController({ baseUrl: CONTROLLER, tls: { spkiPins: ["pin"] } }));
		expect(bad?.code).toBe("CONFIG_TLS_PIN_INVALID");
		const none = await rejection(identifyController({ baseUrl: CONTROLLER }));
		expect(none?.code).toBe("CONFIG_FETCH_REQUIRED");
		expect(send).not.toHaveBeenCalled();
	});

	test("a valid list resolves to the parsed digests (duplicates collapsed) and the settings carry a count only", () => {
		const first = pinFor(1);
		const resolved = resolveConfig({ baseUrl: CONTROLLER, tls: { spkiPins: [first, parseSpkiPin(first).toString("hex"), pinFor(2)] } });
		expect(resolved.spkiPins).toHaveLength(2);
		expect(resolved.spkiPins.every((pin) => Buffer.isBuffer(pin) && pin.length === 32)).toBe(true);
		expect(resolved.settings.tls).toEqual({ spkiPins: 2, pinned: true });
		expect(resolved.settings.fetch).toBeNull();
		expect(JSON.stringify(resolved.settings)).not.toContain("sha256/");
	});

	test("a caller's fetch with no pins keeps today's settings", () => {
		const resolved = resolveConfig({ baseUrl: CONTROLLER, fetch });
		expect(resolved.spkiPins).toBeNull();
		expect(resolved.settings.fetch).toBe(fetch);
		expect(resolved.settings.tls).toEqual({ spkiPins: null, pinned: false });
	});

	test("tls and tls.spkiPins are each read once: a getter cannot answer validation and build differently", () => {
		let tlsReads = 0;
		let pinsReads = 0;
		const raw = {
			baseUrl: CONTROLLER,
			get tls() {
				tlsReads += 1;
				return {
					get spkiPins() {
						pinsReads += 1;
						// The first answer is valid; a second read would answer something invalid.
						return pinsReads === 1 ? [pinFor(1)] : ["pin"];
					}
				};
			}
		};
		const resolved = resolveConfig(raw);
		expect(tlsReads).toBe(1);
		expect(pinsReads).toBe(1);
		expect(resolved.spkiPins).toHaveLength(1);
	});

	test("the array is copied before it is parsed: pushing to it afterwards changes nothing", () => {
		const list = [pinFor(1)];
		const resolved = resolveConfig({ baseUrl: CONTROLLER, tls: { spkiPins: list } });
		list.push(pinFor(2), "pin");
		expect(resolved.spkiPins).toHaveLength(1);
	});
});
