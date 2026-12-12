/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/api/topology/build.mjs
 *	@Date: 2026-12-09T16:28:04-08:00 (1796862484)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T23:14:59-08:00 (1797059699)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { self } from "@cldmv/slothlet/runtime";
import { CapabilityError, findTlsPinError } from "../../lib/errors.mjs";
import { officialGate, officialOnlyRefusal, requireLegacy, walkLegacyRows, walkRead } from "../../lib/crud.mjs";
import { legacyNetworkFromRow, officialNetworkFromDetail } from "../../lib/normalize/network.mjs";
import { buildTopology, readTopologyOptions } from "../../lib/topology/build.mjs";
import { enrichEnabled, fillClientMacs } from "../../lib/enrich/index.mjs";

/**
 * @fileoverview `topology.build(options)` — the site's physical network as a plain data tree, a port of the topology build in
 * unifi-cli's `scan.mjs` without its output, its cache reads or its hard-coded site data. It sends no write: every request is a
 * read through the same routes `devices.list`, `clients.list` and `networks.list` use.
 *
 * The roots are the gateways. Each node is `{ id, mac, name, kind, model, ip, online, network, uplink, ports, clients, children }`,
 * where `kind` is what `devices.classify` says, `uplink` is `{ id, mac, port, localPort, type, source }` (`port` is the port on the
 * PARENT, `localPort` the device's own, `type` is `wired`, `wireless`, `mesh` or `unknown`, `source` the field the parent came
 * from), `ports` lists the device's ports with the devices and clients wired to each, and `clients` are the clients attached to the
 * node (wired ones with their port, wireless ones with their SSID). A device whose uplink cannot be resolved is in `orphans`
 * with its reason (`no-uplink`, `uplink-unknown`, `loop`), never dropped and never guessed; an uplink cycle is cut, reported in
 * `loops`, and its members are orphans; a client that names no parent, or one that is not in the site, is in `unattachedClients`.
 * Later fallbacks, all UNVERIFIED (unifi-cli read them; no recording has shown them), read only when the fields before them give nothing: a
 * device no uplink field places is looked up in the switches' port tables (`uplink.source` is `port_table.last_connection`; trunk ports are
 * skipped (every port a placed device hangs from; a switch is read only when its own uplink port is known and nothing hangs from it on an unreported port, and a table that is not read still counts as conflicting evidence), switches are placed before everything else, and when a switch is still left unplaced (bar the one root of a gateway-less site) nothing is placed from the tables at all, the first pass included, one match is used, else the one port that is up, else the device stays an orphan; a row that says it is wireless is not looked up;
 * a device is never its own parent and a loop is never closed by it); `online` reads `state`, then `last_seen` under 10 minutes old (from
 * the time of the call, and with `enrich: false` too; a `last_seen` more than 10 minutes ahead is ignored), then `status` `connected`, then the ucore
 * `device_state`; a link with no `type` and no port on the parent is wireless when it carries `ptp_ap_mac` or `ptmp_ap_mac`; and a device's own
 * uplink port is found by `uplink.ifname` in its port table when `port_idx` is missing (one port only). A row whose MAC comes only from a later
 * field (`client_mac`, `system_mac`, `mac_address`) loses it when any other row has that MAC.
 *
 * The tree is finite, has no functions or cycles, and is in a fixed order (kind, then name, then MAC), so it round-trips through JSON.
 *
 * Cameras and recorders are leaf nodes: the controller lists them as clients (`stat/sta`), and a client row that
 * `devices.classify` calls `camera` or `nvr` is placed on its switch port or AP like any other client, as a node of that kind.
 * No Protect read is made (the Protect actions stay deferred). The official clients page carries no model, so on that lane a
 * camera is a plain client.
 *
 * Lanes: by default the legacy rows are read when the probe's legacy login worked (`capabilities().legacyLogin`; they carry the uplink port, the link type and
 * each client's switch port and AP), else the Integration API's (the device detail's `uplink.deviceId` and `interfaces.ports`; no
 * remote port, no link type, and client attachment only through `uplinkDeviceId`, which is UNVERIFIED). `options.lane` picks one.
 * `unavailable` and `sources` in the result say what each lane could not give. The networks are read from the same lane as the clients
 * (a legacy client's `network_id` is a legacy `_id`; the official networks carry other ids), and `sources` records the lane of each part.
 * Forcing a lane the credentials cannot serve is a `CapabilityError`, not a quiet gap. On the official lane each device's detail is read,
 * at most 4 at a time, so the worst case is about `ceil(devices / 4)` times the request timeout (`timeoutMs`); a detail read that fails
 * (a 404 for a device removed since the list, a 5xx, a 429, a timeout, a transport error) keeps the overview row, and that device is an orphan with
 * `orphan: "detail-unavailable"` (a gateway stays a root and carries `detail: "unavailable"` instead), counted in `summary.detailFailures` and listed as `deviceDetail` in `unavailable`.
 *
 * Enrichment (on unless `enrich: false` here or on createUnifi) fills the MAC the official clients overview lacks: for each official client row the
 * build read itself, the client's detail is read (at most 4 at a time, shared with `clients.list`'s per-instance cache) and a copy of the row
 * gets its `macAddress`. A detail that fails leaves the row without one, so that client is skipped and counted in `summary.skippedRows`, as before. Rows you
 * pass in `options.rows` are input and are never read for. With `isWired` or `networkId` on a client row (lib-unifi's own enriched client
 * fields, which `clients.list()` answers), the build reads them as it reads the controller's `is_wired`.
 *
 * @param {{ lane?: "legacy"|"official", enrich?: boolean, rows?: { devices?: object[], clients?: object[], networks?: object[] } }} [options]
 *   `rows` builds from rows you already hold instead of reading them (a member left out is still read); the networks are
 *   `{ id, name, vlan, cidr }` as `networks.list()` answers them.
 * @returns {Promise<object>} the tree: `{ version, sources, roots, orphans, loops, unattachedClients, networks, unavailable, summary }`
 * @throws {ValidationError} VALIDATION_TOPOLOGY_OPTIONS, VALIDATION_ENRICH_INVALID
 * @throws {CapabilityError} when no devices surface answers
 */
export default async function build(options = {}) {
	const read = readTopologyOptions(options);
	const enrich = enrichEnabled({ enrich: read.enrich });
	const sources = { devices: "injected", clients: "injected", networks: "injected" };
	let { devices, clients, networks } = read.rows;

	let lane = read.lane;
	const reading = devices === undefined || clients === undefined || networks === undefined;
	if (reading && lane !== null) {
		// A forced lane must be one the credentials can serve, even when only the clients or networks are read.
		if (lane === "legacy") await requireLegacy("topology");
		else await officialGate("topology");
	}
	if (reading && lane === null) lane = (await self.capabilities()).legacyLogin === true ? "legacy" : "official";

	let detailFailed = [];
	if (devices === undefined) {
		sources.devices = lane;
		if (lane === "legacy") devices = (await walkLegacyRows("devices.list", TOPOLOGY_READ)).data;
		else ({ rows: devices, failed: detailFailed } = await officialDevices());
	}
	if (clients === undefined) {
		try {
			clients =
				lane === "legacy"
					? (await walkLegacyRows("clients.list", TOPOLOGY_READ)).data
					: await officialList("clients.list", (client) => client?.id);
			// The official overview rows carry no MAC: each client's detail does (CLDMV/lib-unifi#42). A failed read leaves the row as it was.
			if (enrich && lane === "official") clients = await fillClientMacs(clients);
			sources.clients = lane;
		} catch (err) {
			// A controller that has no client list (404) or no clients surface leaves the devices still worth building.
			if (err?.status !== 404 && !(err instanceof CapabilityError)) throw err;
			clients = [];
			sources.clients = "unavailable";
		}
	}
	if (networks === undefined) {
		try {
			networks = lane === "legacy" ? await legacyNetworks() : await officialNetworks();
			sources.networks = lane;
		} catch (err) {
			// The networks only place nodes on a subnet: any failure but a refused session leaves a tree without them, never one
			// built from another lane's rows (their ids would not match the lane's clients).
			if (mustPropagate(err)) throw err;
			networks = [];
			sources.networks = "unavailable";
		}
	}
	return buildTopology({ devices, clients, networks, sources, detailFailed, now: () => Date.now() });
}

/**
 * A failure that is not about one read: the instance was shut down (`TRANSPORT_NOT_REGISTERED`), the credentials were refused
 * (an `AuthError`, whose codes all start with `AUTH_`, or a 401 / 403 from a controller), or the controller's key matched no SPKI pin (a `TlsPinError`).
 * Those fail the build; a 404, 5xx, 429, timeout or transport failure does not.
 */
function mustPropagate(err) {
	return (
		err?.code === "TRANSPORT_NOT_REGISTERED" ||
		String(err?.code).startsWith("AUTH_") ||
		err?.status === 401 ||
		err?.status === 403 ||
		findTlsPinError(err) !== null
	);
}

/** What every topology read passes the walk: the build picks its own lane and always sent its reads, so the probe's verdict does not close one. */
const TOPOLOGY_READ = { ignoreVerdict: true };

/**
 * One official list read through the walk, confined to the official lane and paged with `idOf`'s repeated-id check. The rows are as the
 * controller sent them (`raw`): the build works on the official fields, never on a row normaliser's output. With the official lane unusable
 * it refuses without a request, in the words `officialGate` has always used for the collection.
 * @param {string} op e.g. "clients.list"
 * @param {(item: any) => string|null} idOf
 * @returns {Promise<object[]>}
 */
async function officialList(op, idOf) {
	const result = await walkRead(op, {
		confine: { lane: "official" },
		raw: true,
		ignoreVerdict: true,
		idOf,
		unavailable: officialOnlyRefusal(op)
	});
	return result.data;
}

/** One official detail read through the walk, confined to the official lane, unwrapped and unnormalised. */
async function officialDetail(op, id) {
	const result = await walkRead(op, {
		vars: { id },
		confine: { lane: "official" },
		paged: false,
		raw: true,
		ignoreVerdict: true,
		unavailable: officialOnlyRefusal(op)
	});
	return result.data;
}

/** The legacy networks, mapped the way `networks.list` maps them. */
async function legacyNetworks() {
	return (await walkLegacyRows("networks.list", TOPOLOGY_READ)).data.map((row) => legacyNetworkFromRow(row)).filter(Boolean);
}

/** The official networks, read from the official lane only (never `networks.list`, which falls back to legacy rows). */
async function officialNetworks() {
	const overview = await officialList("networks.list", (network) => network?.id);
	const networks = [];
	for (const entry of overview) {
		const normalized = officialNetworkFromDetail(await officialDetail("networks.get", entry.id));
		if (normalized) networks.push(normalized);
	}
	return networks;
}

/** Details read at once on the official lane. */
const DETAIL_CONCURRENCY = 4;

/**
 * The official overview rows have no uplink, so each device's detail is read, a few at a time. A detail that cannot be read leaves
 * its overview row as it is and its id in `failed`; nothing here throws for one device, except a shutdown or a refused session (see `mustPropagate`).
 * @returns {Promise<{ rows: object[], failed: string[] }>}
 */
async function officialDevices() {
	const overview = await officialList("devices.list", (device) => device?.id);
	const rows = [...overview];
	const failed = [];
	let next = 0;
	const worker = async () => {
		while (next < overview.length) {
			const index = next++;
			try {
				rows[index] = { ...overview[index], ...(await officialDetail("devices.get", overview[index].id)) };
			} catch (err) {
				if (mustPropagate(err)) throw err;
				failed.push(overview[index].id);
			}
		}
	};
	await Promise.all(Array.from({ length: Math.min(DETAIL_CONCURRENCY, overview.length) }, worker));
	return { rows, failed: failed.sort() };
}
