/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/tls-compose-failure.test.vitest.mjs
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

import http from "node:http";
import { describe, expect, test, vi } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { makeCert } from "./helpers/tls-cert.mjs";

// slothlet's composition is made to fail, after the factory has built the pinned fetch and the closures.
vi.mock("@cldmv/slothlet", () => ({ default: vi.fn(async () => Promise.reject(new Error("doc compose failure"))) }));

/**
 * @fileoverview A compose failure after the pinned agent exists revokes the instance (CLDMV/lib-unifi#29): the
 * agent is destroyed and the error is rethrown. Before this, a throw from `bindInstance` or `slothlet()` left the
 * closures (and now the agent) alive with nothing holding them.
 */

describe("a compose failure revokes the pinned agent", () => {
	test("slothlet() rejects: the agent is destroyed and the error is the caller's", async () => {
		const destroyed = [];
		const original = http.Agent.prototype.destroy;
		const spy = vi.spyOn(http.Agent.prototype, "destroy").mockImplementation(function destroy(...args) {
			destroyed.push(this.constructor.name);
			return original.apply(this, args);
		});
		try {
			const { pin } = makeCert({ cn: "controller.example" });
			await expect(
				createUnifi({ baseUrl: "https://192.0.2.1", credentials: { apiKey: "doc-api-key" }, tls: { spkiPins: [pin] } })
			).rejects.toThrow("doc compose failure");
			expect(destroyed).toContain("PinnedAgent");
		} finally {
			spy.mockRestore();
		}
	});

	test("with no pins there is no agent to destroy", async () => {
		const destroyed = [];
		const original = http.Agent.prototype.destroy;
		const spy = vi.spyOn(http.Agent.prototype, "destroy").mockImplementation(function destroy(...args) {
			destroyed.push(this.constructor.name);
			return original.apply(this, args);
		});
		try {
			await expect(createUnifi({ baseUrl: "https://192.0.2.1", fetch: () => {}, credentials: { apiKey: "doc-api-key" } })).rejects.toThrow(
				"doc compose failure"
			);
			expect(destroyed).not.toContain("PinnedAgent");
		} finally {
			spy.mockRestore();
		}
	});
});
