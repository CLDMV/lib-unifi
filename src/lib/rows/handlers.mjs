/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/rows/handlers.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:00:00-08:00 (1796889600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The row handlers: `rowId -> { normalise, build }`, the code a row needs that the data table cannot hold.
 *
 * - `normalise(data)` turns the answer of a read row (an array for a collection, a legacy envelope already unwrapped) into the shape the
 *   leaf returns. A row with no `normalise` answers as it came; a leaf that composes (the official `networks.list` overview, whose details
 *   are read one by one) leaves it out and does the composing itself.
 * - `build({ vars, input, read, form })` builds a write row's payload (`form` is the payload form being sent, for a row with `forms`), or the command body of a `read-command` row. `read(op, vars)` reads another
 *   operation of the same lane through the walk (the official network update reads the stored network first).
 *
 * The table (`table.mjs`) stays pure data and the auth closures read only that table: nothing here is reachable from a closure, so a row
 * id a caller names can never run caller-reachable code in the transport.
 */

import { officialSiteFromRow, legacySiteFromRow } from "../normalize/site.mjs";
import { officialNetworkUpdateBody, legacyNetworkUpdateBody, legacyNetworkFromRow } from "../normalize/network.mjs";
import { officialClientFromRow, legacyClientFromStaRow, legacyClientFromActiveRow } from "../normalize/client.mjs";
import { legacyDeviceFromV2Row } from "../normalize/device.mjs";
import { ValidationError } from "../errors.mjs";
import { fixedIpBody } from "../normalize/fixed-ip.mjs";
import { radiusArrayBody, radiusObjectBodies, radiusObjectBody } from "../normalize/radius.mjs";
import { officialPolicyFromRow, legacyStaticDnsFromRow, officialForwardPolicyBody, legacyForwardBody } from "../normalize/dns-record.mjs";

/** Maps a collection through a row normaliser and drops the rows it refuses (null). */
const each = (normalise) => (rows) => (Array.isArray(rows) ? rows.map((row) => normalise(row)).filter(Boolean) : rows);

/**
 * Refuses a row whose `_id` differs from the id the route carries (the update rows whose path has `{id}`).
 * @param {object[]|object} body
 * @param {string} id
 * @throws {ValidationError} VALIDATION_BODY
 */
function sameId(body, id) {
	for (const row of Array.isArray(body) ? body : [body]) {
		if (row._id !== undefined && row._id !== id) {
			throw new ValidationError(
				"VALIDATION_BODY",
				`a row's _id (${JSON.stringify(row._id)}) differs from the id argument (${JSON.stringify(id)})`
			);
		}
	}
	return body;
}

/** @type {Readonly<Record<string, { normalise?: (data: any) => any, build?: (context: { vars: object, input: any, read: (op: string, vars?: object) => Promise<any>, form?: string|null }) => any }>>} */
const HANDLERS = Object.freeze(
	Object.assign(Object.create(null), {
		"sites.list@official:sites": { normalise: each(officialSiteFromRow) },
		"sites.list@legacy:stat-sites": { normalise: each(legacySiteFromRow) },
		"networks.list@legacy:rest-networkconf": { normalise: each(legacyNetworkFromRow) },
		"clients.list@official:clients": { normalise: each(officialClientFromRow) },
		"clients.list@legacy:stat-sta": { normalise: each(legacyClientFromStaRow) },
		"clients.list@legacy:v2-clients-active": { normalise: each(legacyClientFromActiveRow) },
		// The v2 device inventory is an object of per-product arrays; the walk hands over the `network_devices` rows, kept as they came.
		"devices.list@legacy:v2-device": { normalise: each(legacyDeviceFromV2Row) },
		"networks.update@official:networks-id": {
			build: async ({ vars, input, read }) => officialNetworkUpdateBody(await read("networks.get", { id: vars.id }), input)
		},
		"networks.update@legacy:rest-networkconf-id": { build: ({ input }) => legacyNetworkUpdateBody(input) },
		"dns.records.list@official:dns-policies": { normalise: each(officialPolicyFromRow) },
		"dns.records.list@legacy:v2-static-dns": { normalise: each(legacyStaticDnsFromRow) },
		"dns.records.list@legacy:rest-static-dns": { normalise: each(legacyStaticDnsFromRow) },
		"dns.forward.create@official:dns-policies": { build: ({ input }) => officialForwardPolicyBody(input) },
		"dns.forward.update@official:dns-policies-id": { build: ({ input }) => officialForwardPolicyBody(input) },
		"dns.forward.create@legacy:v2-static-dns": { build: ({ input }) => legacyForwardBody(input) },
		"dns.forward.create@legacy:rest-static-dns": { build: ({ input }) => legacyForwardBody(input) },
		"dns.forward.update@legacy:v2-static-dns-id": { build: ({ input }) => legacyForwardBody(input) },
		"dns.forward.update@legacy:rest-static-dns-id": { build: ({ input }) => legacyForwardBody(input) },
		// RADIUS users: the v2 collection and rest/radiususer take the batch array, rest/account one object per request.
		"radius.users.create@legacy:v2-batch-add": { build: ({ input }) => radiusArrayBody(input) },
		"radius.users.create@legacy:rest-radiususer": { build: ({ input }) => radiusArrayBody(input) },
		"radius.users.create@legacy:rest-account": { build: ({ input }) => radiusObjectBodies(input) },
		// The v2 batch_update path carries no {id}, so a multi-row batch with distinct _ids goes out as given.
		"radius.users.update@legacy:v2-batch-update": { build: ({ input }) => radiusArrayBody(input) },
		"radius.users.update@legacy:rest-radiususer-id": { build: ({ vars, input }) => sameId(radiusArrayBody(input), vars.id) },
		"radius.users.update@legacy:rest-account-id": { build: ({ vars, input }) => sameId(radiusObjectBody(input), vars.id) },
		// The fixed-IP write: the body depends on the payload form being sent (`with-network-id` first, then `without-network-id`, #34).
		"clients.fixed.ip.set@legacy:rest-user-id": { build: ({ input, form }) => fixedIpBody(input, form) },
		// A read that is a POST: the site's admin list is asked for with the `get-admins` command (Art-of-WiFi `list_admins`).
		"admins.list@legacy:cmd-sitemgr": { build: () => ({ cmd: "get-admins" }) }
	})
);

/**
 * The handler of a row.
 * @param {string} rowId
 * @returns {{ normalise?: Function, build?: Function }|null}
 */
export function handlerFor(rowId) {
	return HANDLERS[rowId] ?? null;
}
