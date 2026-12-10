/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/tls/pinned-agent.mjs
 *	@Date: 2026-12-09T14:40:00-08:00 (1796856000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T22:00:48-08:00 (1796882448)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import https from "node:https";
import tls from "node:tls";
import { TlsPinError, TransportError } from "../errors.mjs";
import { formatSpkiPin, spkiDigestOf } from "./pins.mjs";

/**
 * @fileoverview The SPKI-pinning HTTPS agent, on Node built-ins only. `PinnedAgent#createConnection` runs
 * `tls.connect` itself, checks the leaf's key pin when the handshake completes, and only then hands the socket
 * to the agent. `http.ClientRequest` therefore never holds an unverified socket: until the callback runs, the
 * request's headers and body sit in its own memory (`outputData`), not on a socket, so a mismatch refuses the
 * connection before one byte of the request is written.
 *
 * `checkServerIdentity` cannot do this job: Node skips it when chain verification already failed (every
 * self-signed certificate) and on resumed sessions, and with `rejectUnauthorized: false` its error does not
 * destroy the socket. Hooking `secureConnect` after the agent has handed the socket over is not an option
 * either: the request has already written into the connecting socket by then, and whether the destroy wins is
 * an implementation detail of the TLS layer.
 *
 * Names, validity dates and the CA chain are not the trust: the pin is the only criterion. TLS sessions are
 * never resumed (a resumed session carries no certificate to hash), the floor is TLS 1.2, and ALPN is `http/1.1`.
 * The agent's proxy support is never used: `createConnection` never calls the base one that would tunnel.
 */

/** The text a refused pin names for an endpoint: IPv6 literals in brackets. */
const endpoint = (host, port) => `${String(host).includes(":") ? `[${host}]` : host}:${port}`;

/**
 * Checks a connected socket against the pins.
 *
 * Fails closed: a resumed session, a missing certificate and an unreadable certificate are all
 * `TLS_PIN_NO_CERTIFICATE`. Never throws.
 *
 * @param {{ isSessionReused: () => boolean, getPeerX509Certificate: () => import("node:crypto").X509Certificate|undefined }} socket a TLS socket whose handshake has completed
 * @param {Buffer[]} pins 32-byte digests; any match accepts
 * @param {{ host: string|null, port: number|null }} where the endpoint, for the error
 * @returns {TlsPinError|null} null when a pin matches
 */
export function verifyPeer(socket, pins, where) {
	const { host, port } = where;
	const noCertificate = () =>
		new TlsPinError(
			"TLS_PIN_NO_CERTIFICATE",
			`no certificate to check against the SPKI pins was available from ${endpoint(host, port)} (a resumed session, or no readable certificate)`,
			{ host, port }
		);
	try {
		if (socket.isSessionReused()) return noCertificate();
		const certificate = socket.getPeerX509Certificate();
		if (!certificate) return noCertificate();
		const digest = spkiDigestOf(certificate);
		if (pins.some((pin) => pin.equals(digest))) return null;
		const observedPin = formatSpkiPin(digest);
		return new TlsPinError(
			"TLS_PIN_MISMATCH",
			`the TLS key at ${endpoint(host, port)} matches none of the ${pins.length} configured SPKI pins (observed ${observedPin})`,
			{ observedPin, host, port }
		);
	} catch {
		// Reachable: a certificate Node cannot export a key from. Fails closed.
		return noCertificate();
	}
}

/** An `https.Agent` that connects only to a key one of its pins names. */
export class PinnedAgent extends https.Agent {
	#pins;
	#connectTimeoutMs;
	/** Sockets still handshaking inside `createConnection`, each with the function that fails its request. */
	#pending = new Map();
	/** Requests handed to this agent and not yet closed, so `close()` can keep their errors from going unhandled. */
	#requests = new Set();
	#closed = false;

	/**
	 * @param {{ pins: Buffer[], connectTimeoutMs: number }} options
	 */
	constructor({ pins, connectTimeoutMs }) {
		// maxCachedSessions 0: even the base class' session cache stays empty (it is never read here either).
		super({ keepAlive: true, maxCachedSessions: 0, scheduling: "lifo" });
		this.#pins = pins;
		this.#connectTimeoutMs = connectTimeoutMs;
	}

	/**
	 * Remembers the request behind a connection. `createConnection` only sees the agent's options, and it needs to know
	 * whether the request was already destroyed (an abort before it had a socket): such a request is not told about a
	 * later failure of its connection, because the error would reach it with nobody listening. (Slothlet removes the
	 * listeners a composed instance added, at shutdown; an 'error' emitted after that is thrown as unhandled.)
	 *
	 * @param {import("node:http").ClientRequest} req
	 * @param {object} options
	 * @param  {...unknown} rest
	 */
	addRequest(req, options, ...rest) {
		this.#requests.add(req);
		req.once("close", () => this.#requests.delete(req));
		return super.addRequest(req, { ...options, [REQUEST]: req }, ...rest);
	}

	/**
	 * Connects, checks the pin, and only then gives the socket to the agent. Never calls the base class'
	 * `createConnection`, which would add a cached TLS session and the proxy tunnel. Returns nothing: the
	 * agent waits for `callback`.
	 *
	 * @param {object} options the agent's request options (`host`, `port`, `servername`, ...)
	 * @param {(err: Error|null, socket?: import("node:tls").TLSSocket) => void} callback
	 */
	createConnection(options, callback) {
		if (this.#closed) {
			callback(closedError());
			return;
		}
		// The request's own `path` is an HTTP path here, not a socket path: it must not reach the connect options.
		const { path: _httpPath, socketPath: _socketPath, [REQUEST]: request, ...connectOptions } = options;
		void _httpPath;
		void _socketPath;
		const socket = tls.connect({
			...connectOptions,
			// The chain is not the trust anchor; the pin is.
			rejectUnauthorized: false,
			minVersion: "TLSv1.2",
			ALPNProtocols: ["http/1.1"],
			// Never resume: a resumed session carries no certificate to hash.
			session: undefined
		});
		// The backstop for a handshake nobody aborts: idle for this long means the connect or the handshake is stuck.
		socket.setTimeout(this.#connectTimeoutMs);
		let settled = false;
		const fail = (err) => {
			if (settled) return;
			settled = true;
			this.#pending.delete(socket);
			socket.destroy();
			// A request destroyed before it had a socket (an abort) has already been answered; telling it now would only raise
			// an 'error' on a request nobody listens to.
			if (request?.destroyed) return;
			callback(err);
		};
		this.#pending.set(socket, fail);
		socket.once("error", fail);
		socket.once("close", () => fail(new Error("the connection closed before the TLS handshake finished")));
		socket.once("timeout", () =>
			fail(
				new TransportError(
					"TRANSPORT_TLS_HANDSHAKE_TIMEOUT",
					`the TLS handshake with ${endpoint(options.host, options.port)} did not finish within ${this.#connectTimeoutMs} ms`
				)
			)
		);
		socket.once("secureConnect", () => {
			if (settled) return;
			const failure = verifyPeer(socket, this.#pins, { host: options.host ?? null, port: Number(options.port) || null });
			if (failure) {
				fail(failure);
				return;
			}
			settled = true;
			this.#pending.delete(socket);
			socket.setTimeout(0);
			socket.removeListener("error", fail);
			callback(null, socket);
		});
	}

	/** Closes the agent: destroys the sockets still handshaking (failing their requests), then the pooled and active ones. */
	close() {
		this.#closed = true;
		// Keep an error on a request that is still running from being unhandled, should its listeners already be gone.
		for (const req of this.#requests) req.on("error", () => {});
		for (const fail of [...this.#pending.values()]) fail(closedError());
		this.#pending.clear();
		this.destroy();
	}
}

/** The key under which `addRequest` hands the request to `createConnection`. */
const REQUEST = Symbol("lib-unifi.request");

/** The error a request gets when its agent has been closed. */
function closedError() {
	return new TransportError("TRANSPORT_PINNED_FETCH_CLOSED", "the pinned fetch was closed");
}
