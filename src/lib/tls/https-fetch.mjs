/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/tls/https-fetch.mjs
 *	@Date: 2026-12-09T14:40:00-08:00 (1796856000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T22:48:18-08:00 (1796885298)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import https from "node:https";
import { Readable, pipeline } from "node:stream";
import { urlToHttpOptions } from "node:url";
import zlib from "node:zlib";
import { TlsPinError, TransportError, ValidationError, findTlsPinError } from "../errors.mjs";

/**
 * @fileoverview A fetch-shaped adapter over `https.request`, for exactly the surface lib-unifi uses (the call
 * sites and the response reads are listed in CLDMV/lib-unifi#29's design). It is not a general fetch: what it
 * cannot do is refused with a `VALIDATION_PINNED_*` code, never silently approximated. Internal; the pinned
 * fetch and the recorder's insecure mode build on it.
 *
 * - Input: a string or `URL`, https only. Anything else is refused before a connection is made.
 * - `init`: `method`, `headers` (anything `Headers` takes), `body` (a string, or none), `signal`, `redirect`
 *   (`"manual"`, the default, or `"error"`; nothing is ever followed). `credentials` is accepted and ignored (there
 *   is no cookie jar). Every other key (`dispatcher`, `agent`, ...) is ignored and never reaches `https.request`:
 *   the agent is always the adapter's own.
 * - Response: a global `Response` with the real status, headers (two `Set-Cookie` stay two) and a web-stream body.
 *   A 3xx comes back as an ordinary response with its `Location`, `redirected: false`, as Node's fetch returns it.
 * - Aborts reject with `signal.reason` (an `AbortSignal.timeout` is a `TimeoutError`, a manual abort an
 *   `AbortError`), settled at once: a request destroyed before it has a socket emits no `error` until the agent's
 *   handshake timer fires, so waiting for one would stretch the abort to that timer.
 */

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/** Statuses and methods whose response has no body (`Response` throws when given one). */
const NULL_BODY_STATUSES = new Set([204, 205, 304]);
const DECODERS = {
	"gzip": () => zlib.createGunzip(),
	"x-gzip": () => zlib.createGunzip(),
	"deflate": () => zlib.createInflate(),
	"br": () => zlib.createBrotliDecompress()
};

/**
 * The cause to pass on. Node's error for an answer that is not valid HTTP carries the raw bytes it was parsing (`rawPacket`), so such
 * an error is replaced by a new one with the same `code` and fixed text; every other cause is passed on as it is.
 */
function causeFor(cause) {
	if (cause === null || typeof cause !== "object" || !("rawPacket" in cause)) return cause;
	const safe = new Error("the answer is not valid HTTP (the bytes received are not kept)");
	if (typeof cause.code === "string") safe.code = cause.code;
	return safe;
}

/** A network failure in real fetch's shape. */
const failed = (cause) => new TypeError("fetch failed", { cause: causeFor(cause) });

/**
 * What a request rejects with for an error from `https.request`: a pin error as a fresh copy of itself (a
 * request never shares a mutable error object with another), anything else as `TypeError("fetch failed")`.
 */
function failureFor(err) {
	const pin = findTlsPinError(err);
	if (pin) {
		return new TlsPinError(pin.code, pin.message, { observedPin: pin.observedPin, host: pin.host, port: pin.port });
	}
	return failed(err);
}

/**
 * Builds a fetch over an agent.
 *
 * @param {import("node:https").Agent} agent
 * @param {{ isClosed?: () => boolean }} [options] `isClosed` is checked before every request
 * @returns {Readonly<{ fetch: (input: string|URL, init?: object) => Promise<Response>, abortAll: (err: Error) => void, inFlightCount: () => number }>}
 *   `abortAll` ends every call still running; `inFlightCount` is an internal seam for the tests (how many calls are still registered)
 */
export function createHttpsFetch(agent, { isClosed = () => false } = {}) {
	/**
	 * The calls that have not finished: each one can be ended from outside by `abortAll`, because nothing may depend on a Node
	 * 'error' event reaching a listener once the instance has been shut down (slothlet removes those listeners).
	 * @type {Set<(err: Error) => void>}
	 */
	const inFlight = new Set();

	/**
	 * Ends every call that is still running: a pending promise rejects with `TypeError("fetch failed")`, a body that is being read
	 * errors with `TypeError("terminated")`, both carrying `err` as the cause, and the request and response are destroyed with no
	 * error argument. Call it before closing the agent.
	 * @param {Error} err
	 */
	function abortAll(err) {
		for (const abort of [...inFlight]) abort(err);
		inFlight.clear();
	}

	function pinnedFetch(input, init) {
		return new Promise((resolve, reject) => {
			if (isClosed()) {
				reject(new TransportError("TRANSPORT_PINNED_FETCH_CLOSED", "the pinned fetch was closed"));
				return;
			}
			let prepared;
			try {
				prepared = prepare(input, init ?? {});
			} catch (err) {
				reject(err);
				return;
			}
			const { url, method, headers, body, redirect, signal } = prepared;
			if (signal?.aborted) {
				reject(signal.reason);
				return;
			}

			let settled = false;
			let response = null;
			let request = null;
			let bodyHandle = null;
			const settle = (action, value) => {
				if (settled) return false;
				settled = true;
				action(value);
				return true;
			};
			const onAbort = () => {
				const reason = signal.reason;
				// Settle first: destroying a request that has no socket yet raises no error until the handshake timer fires.
				if (settle(reject, reason)) {
					// The call is over for its caller: leave the registry now, not when (if ever) the request reports an error.
					cleanup();
					request?.destroy(reason);
				} else response?.destroy(reason);
			};
			const abortCall = (err) => {
				settle(reject, failed(err));
				bodyHandle?.fail(new TypeError("terminated", { cause: err }));
				cleanup();
				request?.destroy();
				response?.destroy();
			};
			const cleanup = () => {
				signal?.removeEventListener("abort", onAbort);
				inFlight.delete(abortCall);
			};
			inFlight.add(abortCall);

			// Registered before the request exists, so nothing can throw after it does.
			signal?.addEventListener("abort", onAbort, { once: true });
			try {
				request = https.request({ ...urlToHttpOptions(url), method, headers, agent });
			} catch (err) {
				cleanup();
				reject(failed(err));
				return;
			}
			// Stays attached for the request's whole life: an error after the promise settled (a socket error mid-body, a destroy
			// from an abort) must be swallowed here, or Node raises it as an unhandled 'error' event and ends the process.
			request.on("error", (err) => {
				if (settle(reject, failureFor(err))) cleanup();
			});
			request.on("response", (res) => {
				response = res;
				if (settled) {
					res.destroy();
					return;
				}
				try {
					const built = buildResponse(res, method, redirect, signal);
					bodyHandle = built.handle;
					settle(resolve, built.response);
				} catch (err) {
					res.destroy();
					settle(reject, err instanceof TypeError ? err : failed(err));
					cleanup();
					return;
				}
				// The abort listener stays until the body is done: an abort mid-body errors the body with the reason.
				res.once("close", cleanup);
			});
			request.end(body ?? undefined);
		});
	}
	// Nothing is attached to the fetch function itself: a caller can overwrite its properties, so `abortAll` travels beside it.
	return Object.freeze({ fetch: pinnedFetch, abortAll, inFlightCount: () => inFlight.size });
}

/**
 * Validates and normalizes one call. Nothing here touches the network.
 * @param {unknown} input
 * @param {object} init
 */
function prepare(input, init) {
	if (!(typeof input === "string" || input instanceof URL)) {
		throw new ValidationError(
			"VALIDATION_PINNED_INPUT",
			"the pinned fetch takes a URL string or a URL object, not a Request or anything else"
		);
	}
	let url;
	try {
		url = new URL(input);
	} catch {
		// Node's own error holds the whole address (userinfo and query included), so it is not passed on.
		throw new TypeError("Failed to parse URL");
	}
	// As real fetch does: a URL with userinfo is refused (it would otherwise send Basic auth). The value is not echoed.
	if (url.username !== "" || url.password !== "") {
		throw new TypeError("a URL that includes credentials is not accepted (the value is not echoed)");
	}
	if (url.protocol !== "https:") {
		throw new TlsPinError("TLS_PIN_NOT_HTTPS", `the pinned fetch only connects over https: ${url.protocol} is refused`, {
			host: url.hostname,
			port: url.port === "" ? null : Number(url.port)
		});
	}
	const redirect = init.redirect ?? "manual";
	if (redirect !== "manual" && redirect !== "error") {
		throw new ValidationError(
			"VALIDATION_PINNED_REDIRECT",
			'redirect must be "manual" (the default) or "error": the pinned fetch never follows a redirect'
		);
	}
	const body = init.body;
	if (body !== undefined && body !== null && typeof body !== "string") {
		throw new ValidationError("VALIDATION_PINNED_BODY", "the request body must be a string, or absent");
	}
	const method = typeof init.method === "string" ? init.method.toUpperCase() : "GET";
	if (body !== undefined && body !== null && (method === "GET" || method === "HEAD")) {
		throw new TypeError("Request with GET/HEAD method cannot have body");
	}
	// `Headers` validates names and values and joins duplicates. Its own error quotes the value it refuses, so it is replaced.
	let headers;
	try {
		headers = Object.fromEntries(new Headers(init.headers).entries());
	} catch {
		throw new TypeError("a request header is not valid: a name or a value is refused (it is not shown)");
	}
	// Only a real AbortSignal: a look-alike would pass here and then fail inside an event handler once a request exists.
	const signal = init.signal ?? null;
	if (signal !== null && !(signal instanceof AbortSignal)) {
		throw new TypeError("signal must be an AbortSignal (or null or undefined)");
	}
	return { url, method, headers, body, redirect, signal };
}

/**
 * Builds the `Response` for an `IncomingMessage`.
 *
 * @param {import("node:http").IncomingMessage} res
 * @param {string} method
 * @param {"manual"|"error"} redirect
 * @param {AbortSignal|null} signal
 * @returns {{ response: Response, handle: { fail: (err: Error) => void }|null }} `handle.fail` errors the body from outside
 * @throws {TypeError} an unusable status, a redirect under `redirect: "error"`, or an encoding it cannot decode
 */
function buildResponse(res, method, redirect, signal) {
	let handle = null;
	const status = res.statusCode;
	// `Response` takes 200-599 only (a 1xx never reaches here: Node hands those to its own events).
	if (!(status >= 200 && status <= 599)) throw failed(new RangeError(`unusable status ${status}`));
	if (redirect === "error" && REDIRECT_STATUSES.has(status)) {
		throw failed(new TypeError("unexpected redirect"));
	}
	const headers = new Headers();
	for (let index = 0; index + 1 < res.rawHeaders.length; index += 2) {
		try {
			headers.append(res.rawHeaders[index], res.rawHeaders[index + 1]);
		} catch {
			// A header `Headers` refuses (an invalid name or value) is dropped, as fetch drops it.
		}
	}
	const nullBody = method === "HEAD" || NULL_BODY_STATUSES.has(status);
	let body = null;
	if (nullBody) {
		res.resume();
	} else {
		const encoding = (headers.get("content-encoding") ?? "").trim().toLowerCase();
		let source = res;
		if (encoding !== "" && encoding !== "identity") {
			const make = DECODERS[encoding];
			if (!make) throw failed(new TypeError("unsupported content-encoding (the value is not shown)"));
			// pipeline() carries a destroy-with-error on `res` to the decoder, and a cancel on the decoder back to `res`.
			source = pipeline(res, make(), () => {});
		}
		({ stream: body, handle } = bodyStream(source, signal));
	}
	try {
		return { response: new Response(body, { status, statusText: res.statusMessage ?? "", headers }), handle };
	} catch {
		// A reason phrase the constructor refuses is dropped.
		return { response: new Response(body, { status, statusText: "", headers }), handle };
	}
}

/**
 * The response body: a pull-based web stream over `Readable.toWeb(source)`. A failure of the connection reads as real fetch's
 * `TypeError("terminated")`, with the original error as its `cause`; an abort is the exception, the signal's own reason passes
 * through, so an `AbortSignal.timeout` still reads as a `TimeoutError`. Backpressure holds (a chunk is read only when the
 * consumer asks), and `cancel()` carries through to the source, also before anything was read. `handle.fail(err)` errors the
 * stream from outside, through its controller.
 *
 * @param {import("node:stream").Readable} source
 * @param {AbortSignal|null} signal
 * @returns {{ stream: ReadableStream<Uint8Array>, handle: { fail: (err: Error) => void } }}
 */
function bodyStream(source, signal) {
	const reader = Readable.toWeb(source).getReader();
	let controller = null;
	let finished = false;
	/** Runs a controller operation unless the stream already ended (a cancel or an error races a read that is still pending). */
	const settleWith = (operation) => {
		if (finished) return;
		finished = true;
		try {
			operation();
		} catch {
			// The controller was closed or errored by someone else first: nothing is left to tell it.
		}
	};
	const stream = new ReadableStream({
		start(c) {
			controller = c;
		},
		async pull(c) {
			try {
				const { done, value } = await reader.read();
				if (finished) return;
				if (done) settleWith(() => c.close());
				else c.enqueue(value);
			} catch (err) {
				settleWith(() => c.error(signal && err === signal.reason ? err : new TypeError("terminated", { cause: err })));
			}
		},
		cancel(reason) {
			finished = true;
			return reader.cancel(reason);
		}
	});
	return { stream, handle: { fail: (err) => settleWith(() => controller.error(err)) } };
}
