/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/tls/read-pin.mjs
 *	@Date: 2026-12-09T14:40:00-08:00 (1796856000)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T21:19:52-08:00 (1796879992)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import net from "node:net";
import tls from "node:tls";
import { TlsPinError, TransportError } from "../errors.mjs";
import { normalizeBaseUrl, normalizeTimeout } from "../config.mjs";
import { formatSpkiPin, spkiDigestOf } from "./pins.mjs";

/**
 * @fileoverview `readSpkiPin`, the trust-on-first-use reader: it connects, completes the TLS handshake, reads the
 * key the controller presents and hangs up. It never writes to the socket, builds no HTTP request, imports nothing
 * from the auth closures and takes no credential, so no HTTP byte and no secret can leave it.
 */

/** A distinguished name on one line. */
const oneLine = (name) => String(name).split("\n").join(", ");

/**
 * Reads the key a controller presents, over an UNAUTHENTICATED connection, so a person can check it and store it as a pin.
 * Nothing it returns is trusted by itself: compare `fingerprint256` with the certificate the console shows (a browser on a
 * network you trust, or the console itself) before you store the pin.
 *
 * @param {{ baseUrl: string, timeoutMs?: number }} options
 *   `baseUrl` — validated like `createUnifi`'s (https, no path, query or userinfo; a bare host gets https). The port is the
 *   URL's, else 443. `timeoutMs` — an integer from 1 to 2147483647, default 10000, covering the TCP connect and the handshake.
 *   Any other key (a `credentials` object, a `fetch`) is ignored and never used.
 * @returns {Promise<{
 *   pin: string, host: string, port: number, servername: string|null,
 *   subject: string, subjectAltName: string|null, issuer: string, serialNumber: string,
 *   notBefore: string, notAfter: string, expired: boolean, notYetValid: boolean,
 *   selfSigned: boolean, chainTrusted: boolean, authorizationError: string|null,
 *   fingerprint256: string, keyType: string|undefined, protocol: string|null
 * }>} `pin` is `sha256/<base64>` of the key (what `tls.spkiPins` takes); `fingerprint256` is the CERTIFICATE's SHA-256 in
 *   colon hex (what a browser's certificate viewer shows); `servername` is the SNI that was sent (null for an IP literal);
 *   `chainTrusted` and `authorizationError` say whether Node's own CA store accepts the certificate.
 * @throws {ConfigError} the `baseUrl` codes, CONFIG_TIMEOUT_INVALID: before any connection
 * @throws {TransportError} TRANSPORT_TLS_READ_FAILED (the connection or the handshake failed), TRANSPORT_TLS_READ_TIMEOUT
 * @throws {TlsPinError} TLS_PIN_NO_CERTIFICATE (the peer presented none)
 */
export async function readSpkiPin(options) {
	const given = options ?? {};
	const parsed = normalizeBaseUrl(given.baseUrl);
	const timeoutMs = normalizeTimeout("timeoutMs", given.timeoutMs, 10000);
	// WHATWG keeps the brackets of an IPv6 literal in `hostname`; the socket wants the bare address.
	const host = parsed.hostname.replace(/^\[|\]$/g, "");
	const port = parsed.port === "" ? 443 : Number(parsed.port);
	// The SNI the pinned fetch sends: the name for a DNS name, none for an IP literal.
	const servername = net.isIP(host) ? null : host;
	const where = `${host.includes(":") ? `[${host}]` : host}:${port}`;

	return new Promise((resolve, reject) => {
		const socket = tls.connect({
			host,
			port,
			servername: servername ?? undefined,
			// The chain is not the trust anchor; this read only reports what is presented.
			rejectUnauthorized: false,
			minVersion: "TLSv1.2",
			session: undefined
		});
		let done = false;
		const finish = (action, value) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			socket.destroy();
			action(value);
		};
		const timer = setTimeout(
			() =>
				finish(
					reject,
					new TransportError("TRANSPORT_TLS_READ_TIMEOUT", `reading the TLS certificate at ${where} timed out after ${timeoutMs} ms`)
				),
			timeoutMs
		);
		socket.once("error", (cause) =>
			finish(reject, new TransportError("TRANSPORT_TLS_READ_FAILED", `could not read the TLS certificate at ${where}`, { cause }))
		);
		socket.once("close", () =>
			finish(reject, new TransportError("TRANSPORT_TLS_READ_FAILED", `the connection to ${where} closed before the TLS handshake finished`))
		);
		socket.once("secureConnect", () => {
			let result;
			try {
				const certificate = socket.getPeerX509Certificate();
				if (!certificate) {
					finish(reject, new TlsPinError("TLS_PIN_NO_CERTIFICATE", `${where} presented no certificate`, { host, port }));
					return;
				}
				const now = Date.now();
				const notBefore = certificate.validFromDate;
				const notAfter = certificate.validToDate;
				let selfSigned = false;
				try {
					selfSigned =
						certificate.issuer === certificate.subject && certificate.checkIssued(certificate) && certificate.verify(certificate.publicKey);
				} catch {
					// Reachable: a certificate whose signature algorithm Node cannot verify. It is then not reported as self-signed.
				}
				const authorizationError = socket.authorizationError;
				result = {
					pin: formatSpkiPin(spkiDigestOf(certificate)),
					host,
					port,
					servername,
					subject: oneLine(certificate.subject),
					subjectAltName: certificate.subjectAltName ?? null,
					issuer: oneLine(certificate.issuer),
					serialNumber: certificate.serialNumber,
					notBefore: notBefore.toISOString(),
					notAfter: notAfter.toISOString(),
					expired: now > notAfter.getTime(),
					notYetValid: now < notBefore.getTime(),
					selfSigned,
					chainTrusted: socket.authorized === true,
					authorizationError: authorizationError ? String(authorizationError.code ?? authorizationError) : null,
					fingerprint256: certificate.fingerprint256,
					keyType: certificate.publicKey.asymmetricKeyType,
					protocol: socket.getProtocol()
				};
			} catch (cause) {
				// Reachable: a certificate Node cannot read a key or a date from.
				finish(reject, new TlsPinError("TLS_PIN_NO_CERTIFICATE", `the certificate from ${where} could not be read`, { host, port, cause }));
				return;
			}
			finish(resolve, result);
		});
	});
}
