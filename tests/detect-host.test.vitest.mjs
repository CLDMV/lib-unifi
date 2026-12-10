/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/detect-host.test.vitest.mjs
 *	@Date: 2026-12-09T20:16:07-08:00 (1796876167)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T20:16:45-08:00 (1796876205)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { createLegacyAuth } from "../src/lib/auth-client.mjs";
import { legacyRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

const DETECTION_PATHS = ["/proxy/network/api", "/proxy/protect/api"];

/**
 * A legacy auth closure whose fetch records the detection requests' init and
 * can run a hook before answering one.
 * @param {{ routes?: object[], onDetect?: (auth: object, pathname: string) => void }} [options]
 */
function closure({ routes = legacyRoutes({ udmProbe: false }), onDetect } = {}) {
	const inner = mockFetch(routes);
	const detections = [];
	let auth;
	const fetch = async (url, init = {}) => {
		const pathname = new URL(String(url)).pathname;
		if (DETECTION_PATHS.includes(pathname)) {
			detections.push({ pathname, init });
			onDetect?.(auth, pathname);
		}
		return inner(url, init);
	};
	auth = createLegacyAuth({
		fetch,
		credentials: { username: "digby", password: "doc-password" },
		baseUrl: CONTROLLER,
		site: "default",
		timeoutMs: 5000,
		loginTimeoutMs: 5000,
		userAgent: "@cldmv/lib-unifi"
	});
	return { auth, detections, inner };
}

describe("detect.host", () => {
	test("after a login it sends no Cookie, CSRF or API key header and does not follow redirects", async () => {
		const { auth, detections } = closure();
		await auth.call("session.login");
		expect(await auth.call("detect.host")).toBe("unknown");
		expect(detections.map((d) => d.pathname)).toEqual(DETECTION_PATHS);
		for (const { init } of detections) {
			const names = Object.keys(init.headers ?? {}).map((name) => name.toLowerCase());
			expect(names).not.toContain("cookie");
			expect(names).not.toContain("x-csrf-token");
			expect(names).not.toContain("x-api-key");
			expect(init.redirect).toBe("manual");
		}
	});

	test("a shutdown during the first request rejects with the shutdown error and sends nothing further", async () => {
		const { auth, detections, inner } = closure({ onDetect: (a, pathname) => pathname === "/proxy/network/api" && a.close() });
		await auth.call("session.login");
		const before = inner.calls.length;
		await expect(auth.call("detect.host")).rejects.toMatchObject({ code: "TRANSPORT_NOT_REGISTERED" });
		expect(detections.map((d) => d.pathname)).toEqual(["/proxy/network/api"]);
		// Only the one request that was already on the wire since the call began.
		expect(inner.calls.length - before).toBe(1);
	});

	test("a call after the shutdown is refused and sends nothing", async () => {
		const { auth, inner } = closure();
		await auth.call("session.login");
		auth.close();
		const before = inner.calls.length;
		await expect(auth.call("detect.host")).rejects.toMatchObject({ code: "TRANSPORT_NOT_REGISTERED" });
		expect(inner.calls.length).toBe(before);
	});
});
