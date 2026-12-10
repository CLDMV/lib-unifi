/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/fixed-ip.mjs
 *	@Date: 2026-12-09T14:42:33-08:00 (1796856153)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T14:43:28-08:00 (1796856208)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { ApiError, FixedIpWriteError, isUnifiError } from "./errors.mjs";
import { transports } from "./crud.mjs";
import { canonicalIpv4, resolveClientId, resolveClientNetworkId } from "./normalize/client.mjs";

/**
 * @fileoverview The fixed-IP write, split out of `clients.fixed.ip.set` so that
 * `devices.ip.apply` can resolve many MACs from ONE read of the client lists instead
 * of two reads per entry. `clients.fixed.ip.set` reads the lists and calls these two
 * functions; its behaviour (the `network_id` first, old payload second fallback, the
 * typed errors, `{ dryRun: true }`) is the one specified in #15 and lives here.
 */

const WITH_NETWORK_ID = "with-network-id";
const PLAIN = "without-network-id";

/**
 * Resolves a MAC to the `rest/user` record id and the record's `network_id`.
 * @param {object[]} records `rest/user` rows
 * @param {object[]} staRows `stat/sta` rows
 * @param {string} mac normalized MAC
 * @returns {{ clientId: string, networkId: string|null }}
 * @throws {ApiError} 404-shaped when no client with that MAC is known
 */
export function resolveWriteTarget(records, staRows, mac) {
	const clientId = resolveClientId(records, staRows, mac);
	if (!clientId) {
		throw new ApiError(404, null, `no client with MAC ${mac} is known to the controller`);
	}
	return { clientId, networkId: resolveClientNetworkId(records, mac) };
}

/**
 * Writes (or, with `dryRun`, plans) one fixed IP for an already resolved client.
 * @param {{ clientId: string, networkId: string|null, mac: string, ip: string, dryRun: boolean }} input
 * @returns {Promise<object>} what `clients.fixed.ip.set` answers
 * @throws {FixedIpWriteError} when the controller rejected both payload forms
 * @throws {ApiError|TransportError} as it came, when the first write failed in a way other than a refusal of the body
 *   (no request carrying the old payload is sent; a 401 is replayed once by the transport, with the same body, after a re-login)
 */
export async function writeFixedIp({ clientId, networkId, mac, ip: given, dryRun }) {
	// What is sent and reported is the canonical address (trimmed, no leading zeros), never the string as typed.
	const ip = canonicalIpv4(given) ?? given;
	const oldBody = { fixed_ip: ip, use_fixedip: true };
	const send = (data) => transports().call("clients.fixed.ip.set", { id: clientId, data, table: "legacy", dryRun });

	if (networkId === null) {
		const plan = await send(oldBody);
		if (dryRun) return { ...plan, mac, ip, id: clientId, payloadForm: PLAIN };
		// A failed write threw in the transport, so a returned one succeeded.
		return { ok: true, mac, ip, id: clientId, payloadForm: PLAIN, response: plan };
	}

	const first = await send({ ...oldBody, network_id: networkId }).then(
		(response) => ({ response }),
		(error) => {
			// Only a clear refusal of the body falls back; any other failure leaves the write state unknown.
			if (dryRun || !refusedBody(error)) throw error;
			return { error };
		}
	);
	if (dryRun) return { ...first.response, mac, ip, id: clientId, payloadForm: WITH_NETWORK_ID };
	if ("response" in first) {
		return { ok: true, mac, ip, id: clientId, payloadForm: WITH_NETWORK_ID, response: first.response };
	}

	let response;
	try {
		response = await send(oldBody);
	} catch (error) {
		if (!isUnifiError(error, "API_ERROR")) throw error;
		// A fallback answer that is not itself a refusal (a 5xx, say) leaves the second write's state unknown.
		const message = refusedBody(error)
			? `the controller rejected the fixed-IP write for ${mac} both with and without network_id`
			: `the controller refused the fixed-IP write for ${mac} with network_id (${first.error.status}); the retry without network_id answered ${error.status}, so whether it was applied is unknown: re-read the client record before trying again`;
		throw new FixedIpWriteError(message, {
			attempts: [attemptOf(WITH_NETWORK_ID, first.error), attemptOf(PLAIN, error)],
			cause: error
		});
	}
	// The rejected first attempt rides along as data, so the fallback is visible in the result.
	return { ok: true, mac, ip, id: clientId, payloadForm: PLAIN, rejected: attemptOf(WITH_NETWORK_ID, first.error), response };
}

/**
 * True when the controller reported the request refused (an HTTP 400, or a 2xx `meta.rc: "error"` envelope).
 * A 401, 403, 404, 405, 5xx, a timeout or a transport error is not such a refusal: the write may have landed,
 * or a second request cannot do better (404 and 405 name the route or the record, the same for both payloads).
 * @param {unknown} error
 * @returns {boolean}
 */
function refusedBody(error) {
	if (!isUnifiError(error, "API_ERROR")) return false;
	return error.status === 400 || (error.status >= 200 && error.status < 300);
}

/** One attempt as plain data: the form and the rejection, never a request body. */
function attemptOf(form, error) {
	return { form, code: error.code, status: error.status, controllerCode: error.controllerCode, message: error.message };
}
