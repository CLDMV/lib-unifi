/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/answer-status.mjs
 *	@Date: 2026-12-13T00:00:00-08:00 (1797139200)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-13T00:00:00-08:00 (1797139200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The seam that carries a response's real status from the transports to the walk. The walk's `send` returns only the answer
 * body, and the classifier answers every 2xx body with the classifier's own 200 — so the real status (a 201, a 204) has nowhere to ride.
 * The walk hands each request an empty status box under this symbol key on the args it builds; a transport that holds a response writes the
 * status onto the box before parsing, whatever the body turned out to be (an empty one included). Everything else about the args is
 * untouched, and a send that never gets there writes nothing.
 */

/**
 * The key the walk's status box rides the transport args under. `Symbol.for`, not `Symbol`: slothlet composes its modules per instance, and
 * the lib files two different composed files import can be two module records — a `Symbol()` would be a different key in each, and the box
 * would never be found. A registry symbol is the same key everywhere.
 * @type {symbol}
 */
export const ANSWER_STATUS_BOX = Symbol.for("lib-unifi answer status box");

/**
 * Writes the response's real status onto the walk's status box, when the request carries one.
 * @param {object|undefined} args the transport args the request was built from
 * @param {number} status the response's HTTP status
 */
export function noteAnswerStatus(args, status) {
	const box = args?.[ANSWER_STATUS_BOX];
	if (box) box.status = status;
}
