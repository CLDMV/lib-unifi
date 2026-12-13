/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui/browser.mjs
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
 * @fileoverview The capture tool's one browser builder (DESIGN-70): the same launch and the same context for the proof and for the
 * real run — only the origin, its pin and its list differ. The context's only network setting is the dead proxy, with loopback
 * forced through it (`<-loopback`), name lookups stopped except for 127.0.0.1, WebRTC off, downloads off, service workers blocked,
 * and Playwright's `--disable-dev-shm-usage` removed because it can move answers to a real disk. The browser gets its own explicit
 * environment; nothing of the login is in it.
 */

import { chromium } from "playwright";

/** The launch flags the design fixes. Playwright's own `--disable-dev-shm-usage` is removed explicitly. WebRTC keeps no UDP of its own (lib-unifi#70 r1 M4). */
const LAUNCH_ARGS = [
	"--disable-crash-reporter",
	"--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
	"--force-webrtc-ip-handling-policy=disable_non_proxied_udp"
];

const IGNORE_DEFAULT_ARGS = ["--disable-dev-shm-usage"];

/** Playwright's own signal handlers are off: the tool's one teardown runs instead (lib-unifi#70 r1 M1). */
const NO_PLAYWRIGHT_SIGNALS = { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false };

/**
 * Launches the headless browser the proof and the run share.
 * @param {{ env?: Record<string, string>, tmpdir?: string }} options the browser's own explicit environment; `TMPDIR` points at the
 *   temp folder on the memory file system
 * @returns {Promise<import("playwright").Browser>}
 */
export function launchCaptureBrowser({ env = {}, tmpdir } = {}) {
	return chromium.launch({
		headless: true,
		args: LAUNCH_ARGS,
		ignoreDefaultArgs: IGNORE_DEFAULT_ARGS,
		...NO_PLAYWRIGHT_SIGNALS,
		env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: env.HOME ?? process.env.HOME, ...(tmpdir ? { TMPDIR: tmpdir } : {}), ...env }
	});
}

/**
 * The one context builder: the proof and the real run both come through here, so the proof tests exactly the real context.
 * @param {import("playwright").Browser} browser
 * @param {{ proxyPort: number }} options the dead proxy's port is the context's only network setting
 * @returns {Promise<import("playwright").BrowserContext>}
 */
export function buildContext(browser, { proxyPort }) {
	return browser.newContext({
		proxy: { server: `http://127.0.0.1:${proxyPort}`, bypass: "<-loopback" },
		acceptDownloads: false,
		serviceWorkers: "block",
		ignoreHTTPSErrors: false
	});
}
