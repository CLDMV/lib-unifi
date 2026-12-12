/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/fixed-ip.mjs
 *	@Date: 2026-12-09T14:42:33-08:00 (1796856153)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T18:30:12-08:00 (1797042612)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { ApiError, CapabilityError, FixedIpWriteError, isUnifiError } from "./errors.mjs";
import { walkWrite } from "./crud.mjs";
import { canonicalIpv4 } from "./ipv4.mjs";
import { resolveClientId, resolveClientNetworkId } from "./normalize/client.mjs";
import { FIXED_IP_FORMS } from "./normalize/fixed-ip.mjs";

/**
 * @fileoverview The fixed-IP write, split out of `clients.fixed.ip.set` so that
 * `devices.ip.apply` can resolve many MACs from ONE read of the client lists instead
 * of two reads per entry. `clients.fixed.ip.set` reads the lists and calls these two
 * functions; its behaviour (the `network_id` first, old payload second fallback, the
 * typed errors, `{ dryRun: true }`) is the one specified in #15 and #34, and it runs on the shared walk
 * (`walk.mjs`): the row `clients.fixed.ip.set@legacy:rest-user-id` with its two payload forms. The classifier decides what a refusal is.
 */

const [WITH_NETWORK_ID, PLAIN] = FIXED_IP_FORMS;

/** The row `devices.ip.apply` pins its writes to: a plan's ids and diff were computed against `rest/user`, so an apply never walks to another route. */
export const FIXED_IP_ROW = "clients.fixed.ip.set@legacy:rest-user-id";

/** The refusal of the fixed-IP write when the legacy path is unavailable, for the leaves and for a walk that found no row to try. */
export function fixedIpUnavailable() {
	return new CapabilityError(
		"CAPABILITY_UNAVAILABLE",
		"the fixed-IP write is a legacy controller API capability and the legacy path is unavailable",
		{
			capability: "fixedIp",
			hint: "pass credentials.legacy to createUnifi; the official Integration API carries no client fixed-IP write"
		}
	);
}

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
 *
 * The `with-network-id` form is sent first when the record has a `network_id`, and the plain form only after the controller refused it
 * (a 400, or a 2xx error envelope that is not a session or permission code: the classifier's reading of a refusal). Any other failure
 * (403, 404, 405, 409, 422, 429, a 5xx, a timeout, a network or TLS failure) surfaces after that one request, and a 401 is replayed once by
 * the transport, with the same body, after a re-login. The row is cached, never the form (#15 prefers `network_id`, and a refusal can be
 * about one record).
 * @param {{ clientId: string, networkId: string|null, mac: string, ip: string, dryRun: boolean, pinned?: boolean }} input `pinned` keeps the write
 *   on the one row (`devices.ip.apply`: a plan-based apply never walks)
 * @returns {Promise<object>} what `clients.fixed.ip.set` answers
 * @throws {FixedIpWriteError} when the controller rejected both payload forms, or the plain form's answer after a refusal was not itself a refusal
 * @throws {ApiError|TransportError} as it came, with `attempts` and `writeState`, when the first write failed in a way other than a refusal of the body
 *   (no request carrying the old payload is sent)
 */
export async function writeFixedIp({ clientId, networkId, mac, ip: given, dryRun, pinned = false }) {
	// What is sent and reported is the canonical address (trimmed, no leading zeros), never the string as typed.
	const canonical = canonicalIpv4(given) ?? given;
	// A record with no network_id has one form only: the plain payload.
	const forms = networkId === null ? [PLAIN] : [WITH_NETWORK_ID, PLAIN];
	/** The failed requests of this write, as they came, and how the classifier read each. */
	const failed = [];
	const options = {
		vars: { id: clientId },
		input: { ip: canonical, networkId },
		confine: { lane: "legacy" },
		forms,
		...(pinned ? { pin: FIXED_IP_ROW } : {}),
		observe: (event) => failed.push(event),
		unavailable: fixedIpUnavailable
	};

	if (dryRun) {
		const plan = await walkWrite("clients.fixed.ip.set", options, { dryRun: true });
		return { ...plan, mac, ip: canonical, id: clientId, payloadForm: forms[0] };
	}

	let done;
	try {
		done = await walkWrite("clients.fixed.ip.set", options, { dryRun: false });
	} catch (error) {
		throw fixedIpError(error, failed, mac);
	}
	const answered = {
		ok: true,
		mac,
		ip: canonical,
		id: clientId,
		payloadForm: done.form ?? PLAIN,
		response: done.response,
		row: done.row,
		attempts: done.attempts
	};
	// The rejected first attempt rides along as data, so the fallback is visible in the result.
	return failed.length > 0 ? { ...answered, rejected: attemptOf(WITH_NETWORK_ID, failed[0].error) } : answered;
}

/**
 * The error a failed write leaves the caller with. Both forms were sent only when the first was refused; then the plain form's own answer
 * decides: a refusal of it too is `FIXED_IP_WRITE_FAILED` (nothing applied), any other API answer is `FIXED_IP_WRITE_FAILED` that says the
 * write's state is unknown, and a transport error is rethrown as it came. A failure of the first request alone is rethrown unchanged.
 * @param {unknown} error what the walk threw (an ApiError, TransportError, ...)
 * @param {{ error: unknown, classification: { outcome: string, status: number|null, writeState: string|null } }[]} failed the failed requests, in order
 * @param {string} mac
 * @returns {unknown}
 */
function fixedIpError(error, failed, mac) {
	if (failed.length !== 2 || !isUnifiError(error, "API_ERROR")) return error;
	const [first, second] = failed;
	// As #34 read it: the plain form's answer is "rejected both" when it is an API error with status 400 or 2xx (an error envelope), whatever its
	// code. Any other answer (a 404, 405, 5xx) keeps the "unknown" wording; `writeState` is the classifier's either way.
	const bothRefused = error.status === 400 || (error.status >= 200 && error.status < 300);
	const message = bothRefused
		? `the controller rejected the fixed-IP write for ${mac} both with and without network_id`
		: `the controller refused the fixed-IP write for ${mac} with network_id (${first.error.status}); the retry without network_id answered ${error.status}, so whether it was applied is unknown: re-read the client record before trying again`;
	return Object.assign(
		new FixedIpWriteError(message, {
			attempts: [attemptOf(WITH_NETWORK_ID, first.error), attemptOf(PLAIN, error)],
			cause: error
		}),
		{ writeState: second.classification.writeState ?? "unknown" }
	);
}

/** One attempt as plain data: the form and the rejection, never a request body. */
function attemptOf(form, error) {
	return { form, code: error.code, status: error.status, controllerCode: error.controllerCode, message: error.message };
}
