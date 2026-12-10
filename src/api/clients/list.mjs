/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/clients/list.mjs
 *	@Date: 2026-11-28T03:07:00-07:00 (1795860420)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T04:56:02-08:00 (1795870562)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { self } from "@cldmv/slothlet/runtime";
import { CapabilityError } from "../../lib/errors.mjs";
import { noSurface, walkRead } from "../../lib/crud.mjs";
import { legacyClientRecordFromUserRow, normalizeMac } from "../../lib/normalize/client.mjs";

/**
 * @fileoverview `clients.list({ active })` — the controller's clients,
 * normalized onto
 * `client { mac, ip, hostname, network, networkId, fixed, active }`.
 *
 * `network` is the network NAME (null when unknown), `networkId` the network
 * ID (null when unknown) — review S-D: one field carrying either meaning
 * broke callers written against the other path.
 *
 * `active: true` (the default) reads the connected clients: `stat/sta` on the
 * legacy path, the Integration API's clients page on the official path.
 * `active: false` additionally answers the offline clients from the legacy
 * `rest/user` client records.
 *
 * When both API paths are available the official list is enriched from the
 * legacy records: the official clients page carries no fixed-IP flag and
 * names networks by id, so the merged client takes its `fixed` IP and its
 * network NAME from the `rest/user` record the controller keeps for the same
 * MAC (its `networkId` comes from the official row; a legacy-only client
 * carries the name and a null `networkId`).
 *
 * @param {{ active?: boolean }} [options]
 * @returns {Promise<object[]>}
 * @throws {CapabilityError} when neither path can serve the read, or when
 *   `active: false` is asked of an official-only deployment (the official API
 *   only carries connected clients)
 */
export default async function list(options = {}) {
	const active = options.active !== false;

	const caps = await self.capabilities();
	// The offline clients live only in the legacy records — fail before fetching when the legacy half cannot serve them.
	if (!active && caps.official === true && caps.fixedIp !== "legacy") {
		throw new CapabilityError(
			"CAPABILITY_UNAVAILABLE",
			"clients.list({ active: false }) needs the legacy client records; the official Integration API only carries connected clients",
			{
				capability: "clients",
				hint: "pass legacy credentials to createUnifi for the offline client records"
			}
		);
	}
	const unavailable = () =>
		noSurface("clients", "no clients surface: neither the official Integration API nor the legacy controller API answered the probe");
	// The connected clients, official row first and the legacy `stat/sta` row when it refuses; the walk says which one answered.
	const read = await walkRead("clients.list", { unavailable });
	const clients = [...read.data];
	// The legacy-only reads below stay in the legacy lane: the records are `rest/user` rows.
	const records = () => walkRead("clients.records", { confine: { lane: "legacy" }, unavailable });
	if (read.lane === "official") {
		if (caps.fixedIp === "legacy") {
			// Both paths: enrich the official clients from the legacy records (the
			// fixed-IP flag and the network NAME), and on `active: false` add the
			// offline clients. A controller without a rest/user collection (older
			// builds) answers 404 — the enrichment is then simply absent.
			let recordRows = [];
			try {
				recordRows = (await records()).data;
			} catch (err) {
				if (err?.status !== 404) throw err;
			}
			const byMac = new Map();
			for (const row of recordRows) {
				const mac = normalizeMac(row?.mac);
				if (mac && !byMac.has(mac)) byMac.set(mac, row);
			}
			for (const client of clients) {
				const record = client.mac ? byMac.get(client.mac) : null;
				if (!record) continue;
				if (record.use_fixedip === true && record.fixed_ip) client.fixed = record.fixed_ip;
				// The official row already carries the networkId; the record adds the NAME.
				client.network = record.last_connection_network_name ?? client.network;
			}
			if (!active) {
				const seen = new Set(clients.map((client) => client.mac));
				for (const row of recordRows) {
					const record = legacyClientRecordFromUserRow(row);
					if (record && !seen.has(record.mac)) clients.push(record);
				}
			}
		}
		return clients;
	}
	if (!active) {
		const recordRows = (await records()).data;
		const seen = new Set(clients.map((client) => client.mac));
		for (const row of recordRows) {
			const record = legacyClientRecordFromUserRow(row);
			if (record && !seen.has(record.mac)) clients.push(record);
		}
	}
	return clients;
}
