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
import { repairedIpv4 } from "../../lib/ipv4.mjs";
import { noSurface, walkRead } from "../../lib/crud.mjs";
import { legacyClientRecordFromUserRow, normalizeMac } from "../../lib/normalize/client.mjs";
import { enrichClients, enrichEnabled } from "../../lib/enrich/index.mjs";

/**
 * @fileoverview `clients.list({ active, enrich })` — the controller's clients, normalized onto
 * `client { mac, ip, hostname, network, networkId, fixed, active, id }`, plus on the official lane
 * `type` ("wired" | "wireless" | null), `access`, `uplinkDeviceId` and `connectedAt`, read from the Integration API's own fields.
 *
 * `network` is the network NAME (null when unknown), `networkId` the network ID (null when unknown): one field carrying either meaning
 * broke callers written against the other path.
 *
 * `active: true` (the default) reads the connected clients: `stat/sta` on the legacy path, the Integration API's clients page on the
 * official path. `active: false` additionally answers the offline clients from the legacy `rest/user` client records.
 * When `stat/sta` refuses the read (a 404, a 405, a 400 or an error envelope: any refusal, not a 401, 403, 5xx or network failure) the legacy read falls
 * back to `v2/api/site/{site}/clients/active`, a bare array whose rows have `id` and
 * `user_id` and no `_id`: they come back in the `stat/sta` shape, with `id` the row's `user_id` when that is a record id (24 hex
 * characters) and null otherwise. That list can hold fewer clients than `stat/sta`. The probe's `clients` verdict asks the rows in the same order, so a
 * controller with no `stat/sta` is `clients: "legacy"` when the v2 row answers. A write that needs the full list
 * (`clients.fixed.ip.set`, `devices.ip.apply`) and finds `stat/sta` refused fails with `CAPABILITY_UNAVAILABLE`. `stat/sta` is always asked first (the fallback is never remembered as the place to start), and the readers that
 * decide about writes from client rows (`clients.fixed.ip.set`, `devices.ip.apply`, `devices.ip.plan`) and `topology.build` never use the
 * fallback.
 *
 * Enrichment (on unless `enrich: false` here or on createUnifi) then derives, without replacing any value the row has:
 * - `mac` on the official lane, from each client's detail (the overview carries none): at most 4 detail reads at a time, cached per
 *   instance for as long as it talks to the same controller (a 401 re-login or a refresh keeps them). A failed read leaves that row's `mac` null and never fails the list.
 * - `hostname` from the row's `name` when the row has no hostname.
 * - `type` on legacy rows from `is_wired`, and `isWired` on both lanes; absent when the row does not say.
 * - `networkId` and `network` for a row that names no network, by placing its address on the same lane's networks (most specific
 *   subnet wins). The networks are read once and cached (any network write through this instance drops them, and so does a probe that reads a different controller; they also expire after 5 minutes).
 *
 * When both API paths are available the official list is also merged with the legacy records: the official clients page carries no
 * fixed-IP flag, so the merged client takes its `fixed` IP and its network NAME from the `rest/user` record the controller keeps for
 * the same MAC. That match is by MAC, so it needs the MAC enrichment reads: with `enrich: false` official rows have no MAC, the
 * records cannot be matched to them, and `active: false` cannot tell an offline record from a connected client.
 *
 * With `enrich: false` only the raw-normalized fields come back and no extra request is sent.
 *
 * @param {{ active?: boolean, enrich?: boolean }} [options]
 * @returns {Promise<object[]>}
 * @throws {ValidationError} VALIDATION_ENRICH_INVALID when `enrich` is not a boolean
 * @throws {CapabilityError} when neither path can serve the read, or when
 *   `active: false` is asked of an official-only deployment (the official API
 *   only carries connected clients)
 */
export default async function list(options = {}) {
	const active = options.active !== false;
	// Checked before anything is sent: a bad `enrich` never costs a request.
	const enrich = enrichEnabled(options);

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
	const clients = enrich ? await enrichClients(read.data, { lane: read.lane }) : [...read.data];
	// The offline records are legacy-shaped rows: they take the legacy lane's derivations, whichever lane served the connected clients.
	const withRecords = (rows) => (enrich ? enrichClients(rows, { lane: "legacy" }) : rows);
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
				if (record.use_fixedip === true && record.fixed_ip) client.fixed = repairedIpv4(record.fixed_ip);
				// The record's own network name wins over the one enrichment placed from the address.
				client.network = record.last_connection_network_name ?? client.network;
			}
			if (!active) {
				const seen = new Set(clients.map((client) => client.mac));
				const offline = [];
				for (const row of recordRows) {
					const record = legacyClientRecordFromUserRow(row);
					if (record && !seen.has(record.mac)) offline.push(record);
				}
				clients.push(...(await withRecords(offline)));
			}
		}
		return clients;
	}
	if (!active) {
		const recordRows = (await records()).data;
		const seen = new Set(clients.map((client) => client.mac));
		const offline = [];
		for (const row of recordRows) {
			const record = legacyClientRecordFromUserRow(row);
			if (record && !seen.has(record.mac)) offline.push(record);
		}
		clients.push(...(await withRecords(offline)));
	}
	return clients;
}
