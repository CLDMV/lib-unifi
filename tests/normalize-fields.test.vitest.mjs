/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/normalize-fields.test.vitest.mjs
 *	@Date: 2026-12-10T17:30:00-08:00 (1796952600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T17:30:00-08:00 (1796952600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test, vi } from "vitest";
import { firstOf } from "../src/lib/normalize/fields.mjs";

const reader = (from, read) => ({ from, read });

describe("firstOf", () => {
	test("the first reader that answers wins and names itself", () => {
		const row = { a: 1, b: 2 };
		expect(firstOf(row, [reader("a", (r) => r.a), reader("b", (r) => r.b)])).toEqual({ value: 1, from: "a" });
	});

	test("readers run in order and stop at the first answer", () => {
		const later = vi.fn(() => "later");
		expect(firstOf({}, [reader("first", () => "x"), reader("later", later)])).toEqual({ value: "x", from: "first" });
		expect(later).not.toHaveBeenCalled();
	});

	test("a reader gets the row it was given", () => {
		const row = { id: "n1" };
		const seen = vi.fn(() => "ok");
		firstOf(row, [reader("id", seen)]);
		expect(seen).toHaveBeenCalledWith(row);
	});

	test.each([
		["null", null],
		["undefined", undefined]
	])("a reader that returns %s falls through", (_label, nothing) => {
		expect(firstOf({}, [reader("old", () => nothing), reader("older", () => "v")])).toEqual({ value: "v", from: "older" });
	});

	test("a reader that throws falls through", () => {
		const boom = reader("bad", () => {
			throw new Error("secret-token-1234");
		});
		expect(firstOf({}, [boom, reader("good", () => 7)])).toEqual({ value: 7, from: "good" });
	});

	test("a reader without a read function falls through", () => {
		expect(firstOf({}, [{ from: "broken" }, reader("good", () => 1)])).toEqual({ value: 1, from: "good" });
	});

	test.each([
		["false", false],
		["zero", 0],
		["the empty string", ""]
	])("%s is an answer, not a miss", (_label, value) => {
		expect(firstOf({}, [reader("a", () => value), reader("b", () => "later")])).toEqual({ value, from: "a" });
	});

	test("no reader answering gives a null value and a null from", () => {
		expect(firstOf({}, [reader("a", () => null), reader("b", () => undefined)])).toEqual({ value: null, from: null });
		expect(firstOf({}, [])).toEqual({ value: null, from: null });
		expect(firstOf({}, undefined)).toEqual({ value: null, from: null });
	});

	test("every reader throwing gives the empty result and does not throw", () => {
		const boom = reader("bad", () => {
			throw new TypeError("nope");
		});
		expect(firstOf({}, [boom, boom])).toEqual({ value: null, from: null });
	});

	test("a thrown error or a value is never logged", () => {
		const spies = ["log", "info", "warn", "error", "debug"].map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
		const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
		const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
		try {
			firstOf({ token: "s3cret-value" }, [
				reader("bad", () => {
					throw new Error("s3cret-value");
				}),
				reader("good", (r) => r.token)
			]);
			for (const spy of [...spies, stderr, stdout]) expect(spy).not.toHaveBeenCalled();
		} finally {
			for (const spy of [...spies, stderr, stdout]) spy.mockRestore();
		}
	});
});
