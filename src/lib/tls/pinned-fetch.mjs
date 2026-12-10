/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/tls/pinned-fetch.mjs
 *	@Date: 2026-12-09T14:40:00-08:00 (1796856000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T22:44:28-08:00 (1796885068)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { TransportError } from "../errors.mjs";
import { normalizeTimeout } from "../config.mjs";
import { PinnedAgent } from "./pinned-agent.mjs";
import { createHttpsFetch } from "./https-fetch.mjs";
import { parseSpkiPinList } from "./pins.mjs";

/**
 * @fileoverview `createPinnedFetch`: a fetch that connects only to a key one of the given SPKI pins names, on
 * Node built-ins (`node:https`, `node:tls`) with a per-instance agent. Nothing process-wide is touched.
 */

/**
 * Builds the pinned fetch from digests that are already parsed. The factory and `identifyController` use this
 * after `resolveConfig` has validated the config; `createPinnedFetch` parses first.
 *
 * @param {Buffer[]} digests
 * @param {number} connectTimeoutMs
 * @returns {Readonly<{ fetch: (input: string|URL, init?: object) => Promise<Response>, close: () => void }>}
 */
export function pinnedFetchFor(digests, connectTimeoutMs) {
	const agent = new PinnedAgent({ pins: digests, connectTimeoutMs });
	let closed = false;
	const { fetch, abortAll } = createHttpsFetch(agent, { isClosed: () => closed });
	const close = () => {
		if (closed) return;
		closed = true;
		// The calls first: each settles itself, so nothing depends on a Node 'error' event reaching a listener after a shutdown.
		abortAll(new TransportError("TRANSPORT_PINNED_FETCH_CLOSED", "the pinned fetch was closed"));
		agent.close();
	};
	return Object.freeze({ fetch, close });
}

/**
 * A fetch pinned to a controller's key. The pin is the only trust: names, validity dates and the CA chain are
 * ignored, so a self-signed controller works. The check runs when the handshake completes and before one byte
 * of the request is written; a mismatch rejects with a `TlsPinError` and is never retried. TLS sessions are
 * never resumed; the floor is TLS 1.2. `HTTP(S)_PROXY` and the other proxy variables never apply.
 *
 * It is not a general fetch (see the README for the supported subset): a string or `URL` input over https, a
 * string body, `manual` or `error` redirects (nothing is ever followed). What it cannot do is refused with
 * `VALIDATION_PINNED_INPUT`, `VALIDATION_PINNED_BODY` or `VALIDATION_PINNED_REDIRECT`. Node only.
 *
 * @param {{ spkiPins: string[], connectTimeoutMs?: number }} options
 *   `spkiPins` — one to 32 pins, any match accepts (`sha256/<base64>`, `sha256//<base64>`, bare base64 or 64 hex
 *   digits). `connectTimeoutMs` — an integer from 1 to 2147483647, default 10000: bounds the TCP connect plus the
 *   handshake, independent of any request's own signal.
 * @returns {Readonly<{ fetch: (input: string|URL, init?: object) => Promise<Response>, close: () => void }>}
 *   `close()` is idempotent: it destroys every connection, including handshakes still in flight, and later calls
 *   reject with `TRANSPORT_PINNED_FETCH_CLOSED`.
 * @throws {ConfigError} CONFIG_TLS_PINS_INVALID, CONFIG_TLS_PIN_INVALID, CONFIG_TIMEOUT_INVALID
 */
export function createPinnedFetch(options = {}) {
	const digests = parseSpkiPinList(options?.spkiPins);
	return pinnedFetchFor(digests, normalizeTimeout("connectTimeoutMs", options.connectTimeoutMs, 10000));
}
