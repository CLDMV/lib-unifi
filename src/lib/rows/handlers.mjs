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
 * - `build({ vars, input, read })` builds a write row's payload. `read(op, vars)` reads another operation of the same lane through the
 *   walk (the official network update reads the stored network first).
 *
 * The table (`table.mjs`) stays pure data and the auth closures read only that table: nothing here is reachable from a closure, so a row
 * id a caller names can never run caller-reachable code in the transport.
 */

import { officialSiteFromRow, legacySiteFromRow } from "../normalize/site.mjs";
import { officialNetworkUpdateBody, legacyNetworkUpdateBody, legacyNetworkFromRow } from "../normalize/network.mjs";
import { officialClientFromRow, legacyClientFromStaRow } from "../normalize/client.mjs";
import { officialPolicyFromRow, legacyStaticDnsFromRow, officialForwardPolicyBody, legacyForwardBody } from "../normalize/dns-record.mjs";

/** Maps a collection through a row normaliser and drops the rows it refuses (null). */
const each = (normalise) => (rows) => (Array.isArray(rows) ? rows.map((row) => normalise(row)).filter(Boolean) : rows);

/** @type {Readonly<Record<string, { normalise?: (data: any) => any, build?: (context: { vars: object, input: any, read: (op: string, vars?: object) => Promise<any> }) => any }>>} */
const HANDLERS = Object.freeze(
	Object.assign(Object.create(null), {
		"sites.list@official:sites": { normalise: each(officialSiteFromRow) },
		"sites.list@legacy:stat-sites": { normalise: each(legacySiteFromRow) },
		"networks.list@legacy:rest-networkconf": { normalise: each(legacyNetworkFromRow) },
		"clients.list@official:clients": { normalise: each(officialClientFromRow) },
		"clients.list@legacy:stat-sta": { normalise: each(legacyClientFromStaRow) },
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
		"dns.forward.update@legacy:rest-static-dns-id": { build: ({ input }) => legacyForwardBody(input) }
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
