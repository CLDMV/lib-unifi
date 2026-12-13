/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui/gate.mjs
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
 * @fileoverview The capture tool's gate (DESIGN-70, must-fix 2): the ONE file that reaches the console. It creates the library's
 * pinned fetch and keeps it to itself; the run gets `login()`, `read()` and `logout()`, and every one of them passes one check right
 * before the network call — the pinned origin, the GET on the allowed list, login once, logout once. The gate builds its own headers
 * (Accept, the session cookie, the csrf token only on the logout); nothing from the page is forwarded. A read never hands a redirect
 * to the caller: each hop is classified again, at most five. Per read: 30 s and 20 MB. Blocked requests are listed and never sent.
 */

import { createPinnedFetch } from "../../src/lib/tls/pinned-fetch.mjs";
import { classifyRequest } from "./rules.mjs";

/** At most five redirects after the first request; the sixth hop is refused. */
const MAX_REDIRECTS = 5;

/** One read's answer may not be larger than this. */
const READ_BODY_LIMIT = 20 * 1024 * 1024;

/** One read's time limit. */
const READ_TIMEOUT_MS = 30000;

/** Node's own fetch rejects a timed-out signal with this name. */
const TIMEOUT_NAME = "TimeoutError";

/**
 * Opens the gate for one run.
 * @param {{ baseUrl: string, spkiPins: string[], credentials: { username: string, password: string }, site: string, mode?: "exact"|"discover", readTimeoutMs?: number }} options
 * @returns {{ login: () => Promise<{ ok: true }>, read: (url: string, init?: { method?: string, headers?: object }) => Promise<{ status: number, body: string, headers: object }>, logout: () => Promise<{ ok: true }>, blocked: () => { method: string, path?: string, reason?: string, listed?: string }[], close: () => void }}
 */
export function openGate({ baseUrl, spkiPins, credentials, site, mode = "exact", readTimeoutMs = READ_TIMEOUT_MS }) {
	const { fetch: pinnedFetch, close: closeFetch } = createPinnedFetch({ spkiPins, connectTimeoutMs: 10000 });
	const origin = new URL(baseUrl).origin;
	const blockedList = [];
	let cookie = null;
	let csrfToken = null;
	let loggedIn = false;
	let loggedOut = false;

	/** A request the rules refuse: listed, and never sent. */
	const refuse = (method, url, verdict) => {
		blockedList.push({ method, path: url, reason: verdict.reason, ...(verdict.listed ? { listed: verdict.listed } : {}) });
		throw new Error(verdict.listed ? `blocked (${verdict.listed}): ${verdict.reason}` : `refused: ${verdict.reason}`);
	};

	/** The one check every sent request passes right before the network call: the origin, then the path rules. */
	const check = (url, method) => {
		const verdict = classifyRequest({ url, mode, site, method });
		if (verdict.madeUp) {
			blockedList.push({ method, path: url, reason: "a made-up row is answered by the tool, never fetched" });
			throw new Error("a made-up row is answered by the tool, never fetched");
		}
		if (!verdict.allowed) refuse(method, url, verdict);
		return verdict;
	};

	/** One network call: the pinned origin, then the pinned fetch, with the caller's own per-read timeout. */
	const send = async ({ url, method = "GET", headers, body }) => {
		const target = new URL(url, origin);
		if (target.origin !== origin) throw new Error(`refused: the request's origin is not the console's (${origin})`);
		try {
			return await pinnedFetch(target, { method, headers, body, signal: AbortSignal.timeout(readTimeoutMs) });
		} catch (err) {
			if (err?.name === TIMEOUT_NAME)
				throw new Error(`the answer took longer than ${readTimeoutMs} ms: the read timed out`, { cause: err });
			throw err;
		}
	};

	/** The answer's text, refused when it is over the per-read limit. */
	const readBody = async (response) => {
		const buffer = await response.arrayBuffer();
		if (buffer.byteLength > READ_BODY_LIMIT) {
			throw new Error(`the answer is over ${Math.round(READ_BODY_LIMIT / (1024 * 1024))} MB; refused`);
		}
		return new TextDecoder().decode(buffer);
	};

	/** The gate's own headers for a read: Accept and the session cookie. A header from the page is never forwarded. */
	const readHeaders = () => ({ Accept: "application/json", ...(cookie ? { Cookie: cookie } : {}) });

	/**
	 * One listed GET, as the page asked for it. The `init` is accepted and dropped: only the gate's own headers go out. A redirect
	 * is never handed back — each hop is classified again, at most five of them.
	 */
	const read = async (url, init = {}) => {
		if (!loggedIn) throw new Error("login first: the gate sends reads only with a session");
		if (loggedOut) throw new Error("logged out: the run is over");
		const method = typeof init.method === "string" ? init.method.toUpperCase() : "GET";
		let current = url;
		for (let hop = 0; ; hop++) {
			check(current, method);
			const response = await send({ url: current, method, headers: readHeaders() });
			if (response.status >= 300 && response.status < 400) {
				const location = response.headers.get("location");
				if (hop >= MAX_REDIRECTS || !location) {
					blockedList.push({
						method,
						path: current,
						reason: !location ? "a redirect without a location" : `more than ${MAX_REDIRECTS} redirect hops`
					});
					throw new Error(`blocked: ${!location ? "a redirect without a location" : `more than ${MAX_REDIRECTS} redirect hops`}`);
				}
				const next = new URL(location, new URL(current, origin));
				try {
					check(`${next.pathname}${next.search}`, method);
				} catch (err) {
					blockedList.push({ method, path: `${next.pathname}${next.search}`, reason: err.message, redirect: true });
					throw new Error(`redirect to a path the rules refuse: ${err.message}`, { cause: err });
				}
				current = next.toString();
				continue;
			}
			return { status: response.status, body: await readBody(response), headers: Object.fromEntries(response.headers.entries()) };
		}
	};

	/** The one login: a POST the gate builds itself, with the credentials and nothing else. */
	const login = async () => {
		if (loggedIn) throw new Error("the gate logs in once");
		if (loggedOut) throw new Error("logged out: the run is over");
		const response = await send({
			url: "/api/auth/login",
			method: "POST",
			headers: { Accept: "application/json", "Content-Type": "application/json" },
			body: JSON.stringify({ username: credentials.username, password: credentials.password })
		});
		const body = await readBody(response);
		if (!response.ok) throw new Error(`the login was refused (status ${response.status})`);
		cookie = (response.headers.get("set-cookie") ?? "").split(";")[0] || null;
		try {
			csrfToken = JSON.parse(body)?.csrfToken ?? null;
		} catch {
			csrfToken = null;
		}
		loggedIn = true;
		return { ok: true };
	};

	/** The one logout: a POST with the csrf token, and the pinned fetch is closed behind it. */
	const logout = async () => {
		if (!loggedIn) throw new Error("logout without a login");
		if (loggedOut) throw new Error("the gate logs out once");
		const headers = { Accept: "application/json", "Content-Type": "application/json" };
		if (csrfToken) headers["X-CSRF-Token"] = csrfToken;
		const response = await send({ url: "/api/auth/logout", method: "POST", headers });
		await readBody(response).catch(() => {});
		loggedOut = true;
		closeFetch();
		return { ok: true };
	};

	return {
		login,
		read,
		logout,
		/** The session's own tokens, for the mask's token-equality rule. Nothing else of the session leaves the gate. */
		session: () => ({ cookie, csrfToken }),
		blocked: () => [...blockedList],
		close: closeFetch
	};
}
