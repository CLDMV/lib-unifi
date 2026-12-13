/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui-words.test.vitest.mjs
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
 * @fileoverview The capture tool's output words (DESIGN-70, "Output"): known words only for field names, path segments, query names
 * and labels — anything else is `{field}`, `{segment}`, `{query}` or `{word}` with its type — and the new-name collection rules.
 * Query numbers only for `within`, `hours`, `limit` and `offset`. Pure functions; nothing here reaches a console.
 */

import { describe, expect, test } from "vitest";
import { maskLine, maskName, maskPath, newNames } from "./capture-ui/words.mjs";

describe("known words only, on the screen and in the JSON", () => {
	test("a known field name passes, anything else is {field} with its type", () => {
		expect(maskLine("mac: string")).toBe("mac: string");
		expect(maskLine("plantedFieldName: string")).toBe("{field}: string");
		expect(maskLine("plantedFieldName: number")).toBe("{field}: number");
	});

	test("the scrub helper's own keys are known words too (SIGNOFF-70)", () => {
		// `tunnel_type` is on the RADIUS allow-list in tests/helpers/scrub.mjs but was not on the reviewed additions list.
		expect(maskLine("tunnel_type: number")).toBe("tunnel_type: number");
	});

	test("each name is masked on its own, whatever characters it has (lib-unifi#70 r1 M3)", () => {
		expect(maskName("mac")).toBe("mac");
		expect(maskName("00:00:5e:00:53:a1")).toBe("{field}");
		expect(maskName("planted-host.home.arpa")).toBe("{field}");
		expect(maskName("192.0.2.10")).toBe("{field}");
		expect(maskName("Planted Person Name")).toBe("{field}");
		expect(maskName("planted-field-name")).toBe("{field}");
	});

	test("path segments and query names mask the same way; query numbers only for the four listed names", () => {
		expect(maskPath("/proxy/network/api/s/{site}/stat/sysinfo")).toBe("/proxy/network/api/s/{site}/stat/sysinfo");
		expect(maskPath("/proxy/network/api/s/{site}/stat/plantedSegment")).toBe("/proxy/network/api/s/{site}/stat/{segment}");
		expect(maskPath("/proxy/network/api/s/{site}/stat/sysinfo?within=24")).toBe("/proxy/network/api/s/{site}/stat/sysinfo?within={number}");
		expect(maskPath("/proxy/network/api/s/{site}/stat/sysinfo?plantedQuery=1")).toBe(
			"/proxy/network/api/s/{site}/stat/sysinfo?{query}={number}"
		);
		expect(maskPath("/proxy/network/api/s/{site}/stat/sysinfo?hours=5")).toBe("/proxy/network/api/s/{site}/stat/sysinfo?hours={number}");
	});

	test("a 5-digit number under another query name does not pass, and JSON inside a string is masked too", () => {
		// `x` is not a committed word either, so the segment masks with the query.
		expect(maskPath("/x?a=12345&within=1")).toBe("/{segment}?{query}={number}&within={number}");
		expect(maskLine('body: {"plantedField":"x","mac":"y"}')).toBe('body: {{field}:"x","mac":"y"}');
	});

	test("a word that is both key and value is never offered as a new name", () => {
		const names = newNames({
			segments: [["wan", true]],
			fields: [["plantedHost", false]],
			queries: []
		});
		// A path segment that is also a value is offered with the note, and not written without the owner's choice.
		expect(names).toEqual([{ kind: "segment", value: "wan", note: "also appears as a value" }]);
	});
});
