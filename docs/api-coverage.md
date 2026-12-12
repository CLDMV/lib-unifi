# API coverage inventory

Every UniFi **Network** endpoint this library covers — the official Integration API surface (the published reference, developer.ui.com, network **v11.0.97**, 73 operations) and the legacy controller endpoints: the rows unifi-cli carries (`lib/api/map/map.mjs` and the older `lib/endpointMap.mjs`, merged into `src/lib/endpoints.mjs`) plus three rows unifi-cli does not have (`static_dns_*`, `network_config_update`, `client_records`), whose sources are named on their rows. One row per endpoint: the area, the official path, the lib-unifi leaf, and the status.

Scope decisions (the full-scope direction): the whole Network application is in — sites, networks, WLANs, clients, devices (APs, switches, gateways), firewall, DNS, RADIUS, admins, VPN, WAN, switching, hotspot, DPI. **Protect cameras and NVRs are out of scope** for this version (their legacy rows stay in the endpoint table so a later version lifts them; `devices.classify` only recognises them, read-side). Anything in neither unifi-cli nor the official API is skipped and listed below.

Fallback rule: a leaf prefers the official Integration API and falls back to the legacy controller API where unifi-cli covers the row; every dual-path leaf has official-absent / 401 / collection-404 → legacy tests (`tests/fallback.test.vitest.mjs`), and every write takes `{ dryRun: true }` (`tests/dryrun.test.vitest.mjs`).

The row table and the full fallback rule (what counts as a refusal, which operations cross lanes, when a call is unavailable) are at the end of this file. They are generated from `src/lib/rows/table.mjs` by `npm run docs:coverage`; edit the table, not the generated section.

Numbers: **73 official operations — 72 implemented, 1 skipped** (the reasons are on the rows); **20 legacy rows** — 18 implemented, 2 skipped.

## Sites

| official path   | lib-unifi leaf | status |
| --------------- | -------------- | ------ |
| `GET /v1/sites` | `sites.list`   | done   |

## Networks / VLANs

| official path                                            | lib-unifi leaf    | status                                                                                                                      |
| -------------------------------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/sites/{siteId}/networks`                        | `networks.list`   | done — enriched: `dhcp.enabled` (from `dhcpConfiguration.mode`)                                                             |
| `POST /v1/sites/{siteId}/networks`                       | `networks.create` | done                                                                                                                        |
| `GET /v1/sites/{siteId}/networks/{networkId}`            | `networks.get`    | done                                                                                                                        |
| `PUT /v1/sites/{siteId}/networks/{networkId}`            | `networks.update` | done                                                                                                                        |
| `DELETE /v1/sites/{siteId}/networks/{networkId}`         | `networks.delete` | done                                                                                                                        |
| `GET /v1/sites/{siteId}/networks/{networkId}/references` | `—`               | **skipped** — a reference-count helper for UI prompts; no Digby consumer, and nothing else in the official surface needs it |

## WLANs (wifi/broadcasts)

| official path                                                 | lib-unifi leaf | status |
| ------------------------------------------------------------- | -------------- | ------ |
| `GET /v1/sites/{siteId}/wifi/broadcasts`                      | `wlans.list`   | done   |
| `POST /v1/sites/{siteId}/wifi/broadcasts`                     | `wlans.create` | done   |
| `GET /v1/sites/{siteId}/wifi/broadcasts/{wifiBroadcastId}`    | `wlans.get`    | done   |
| `PUT /v1/sites/{siteId}/wifi/broadcasts/{wifiBroadcastId}`    | `wlans.update` | done   |
| `DELETE /v1/sites/{siteId}/wifi/broadcasts/{wifiBroadcastId}` | `wlans.delete` | done   |

## Clients

| official path                                        | lib-unifi leaf                                        | status                                                                                                                                                                                                                                                                               |
| ---------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /v1/sites/{siteId}/clients`                     | `clients.list`                                        | done — enriched: `mac` (from the client detail), `hostname`, `isWired` and `networkId` / `network` (by address); `type` is normalized on this path, and only the legacy `type` is derived; merged with the legacy rest/user records when both paths serve (fixed IPs, network names) |
| `GET /v1/sites/{siteId}/clients/{clientId}`          | `clients.get`                                         | done                                                                                                                                                                                                                                                                                 |
| `POST /v1/sites/{siteId}/clients/{clientId}/actions` | `clients.guest.authorize / clients.guest.unauthorize` | done                                                                                                                                                                                                                                                                                 |

## Devices (APs, switches, gateways)

| official path                                                                   | lib-unifi leaf              | status                                                                                             |
| ------------------------------------------------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------- |
| `GET /v1/sites/{siteId}/devices`                                                | `devices.list`              | done — enriched: `online` (from `state`)                                                           |
| `POST /v1/sites/{siteId}/devices`                                               | `devices.adopt`             | done                                                                                               |
| `GET /v1/sites/{siteId}/devices/{deviceId}`                                     | `devices.get`               | done                                                                                               |
| `DELETE /v1/sites/{siteId}/devices/{deviceId}`                                  | `devices.forget`            | done                                                                                               |
| `POST /v1/sites/{siteId}/devices/{deviceId}/actions`                            | `devices.action`            | done — RESTART / POWER_CYCLE (the two documented actions; anything else is refused before sending) |
| `POST /v1/sites/{siteId}/devices/{deviceId}/interfaces/ports/{portIdx}/actions` | `devices.port.action`       | done — POWER_CYCLE on one port                                                                     |
| `GET /v1/sites/{siteId}/devices/{deviceId}/statistics/latest`                   | `devices.statistics.latest` | done                                                                                               |
| `GET /v1/sites/{siteId}/device-tags`                                            | `devices.tags.list`         | done                                                                                               |
| `GET /v1/pending-devices`                                                       | `devices.pending.list`      | done                                                                                               |

### Local device leaves (no controller endpoint)

Ported from unifi-cli's device layer (`lib/api/device/detect.mjs`, `calc.mjs`, `lib/api/util/extract.mjs`, `lib/manifests/*`); they read a row you already have and send nothing, so they work on rows from either lane.

| source in unifi-cli                                                                                      | lib-unifi leaf                                      | status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `detect.mjs` `detectDeviceType` / `detectProtectDeviceType`                                              | `devices.classify`                                  | done — ap / switch / gateway / camera / nvr / other / unknown; camera and NVR are read-side only (Protect actions stay deferred)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `manifests/deviceManifest.json` and the model stub lists                                                 | `devices.model.lookup`                              | done — a generic catalogue rewritten as data (`src/lib/devices/models.mjs`); the mixed or unverifiable manifest entries were not carried over                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `extract.mjs` `section` / `NVRSection` / `parseDeviceName`                                               | `devices.section.parse`, `devices.rules.validate`   | done — as caller-supplied rules; no default convention ships                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `calc.mjs` `targetIP` / `targetNVRIP`                                                                    | `devices.ip.target`                                 | done — as a rule's `ip` block; the result is range-checked                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `lib/api/task/auto-ip.mjs`, `tasks/auto-ip.mjs` (plan half)                                              | `devices.ip.plan`                                   | done — devices plus `stat/sta` client rows merged by MAC, targets from the caller's rules, diffed against the `rest/user` reservations; every live address occupies; moves ordered, conflicts and cycles reported; no outlier heuristic, no CLI output                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `lib/api/task/auto-ip.mjs`, `tasks/auto-ip.mjs` (apply half)                                             | `devices.ip.apply`                                  | done — set entries written as `clients.fixed.ip.set` writes them (a DHCP reservation, for every kind), ordered, in batches, re-checked against the reservations, per-entry results with `write` and `lane`, `{ dryRun: true }`; `write: "device-config"` opts into the device's own `config_network` (`devices.ip.set`'s write) for the entries it can serve; `via` picks the API (no official operation exists)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `tasks/radius-sync.mjs`                                                                                  | `radius.users.sync.plan`, `radius.users.sync.apply` | done — the CSV parsing stays with the caller; users matched by exact name, attributes diffed, deletes only with `prune`; no password in the plan or any result; whether the controller lists `x_password` is unverified, so an unlistable password is `passwordChanged: "unknown"`; writes go through the unverified v2 batch shapes (#9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `lib/api/device/scan.mjs` (`buildNetworkTopology`, `buildPhysicalNetworkTree`), `tasks/scan-devices.mjs` | `topology.build`                                    | done — a plain data tree (roots = gateways; each node `{ id, mac, name, kind, model, ip, online, network, uplink, ports, clients, children }`), built from the device, `stat/sta` and network rows; reads only, `{ rows }` builds from rows you hold; the current `uplink` beats `last_uplink`, which beats the unverified fields, the parent port is `uplink_remote_port`, clients sit on `sw_mac`/`sw_port` or `ap_mac`, cameras and recorders (client rows with a Protect model) are leaf nodes with no Protect read, orphans / loops / unattached clients are listed, never dropped or looped on; **unverified** fields (`ptp_ap_mac`, `ptmp_ap_mac`, a device-level `uplink_mac`, `switch_mac`, `gateway_mac`, the official clients' `uplinkDeviceId`, and a switch's `port_table[].last_connection.mac` for a device no uplink field places, from a switch whose own uplink port is known) are read as fallbacks and named in `uplink.source`; `online` reads `state`, `last_seen` (the time of the call, `enrich: false` included), `status`, then the ucore `device_state`; the official lane has no remote port, no link type and no model on clients (`unavailable` says so); not ported: the console tree, the viewer, the cache file reads, the hard-coded NVR subnet table, the console-side port MAC-table scan, the first-match subnet test and the last-uplink-first order |
| `detect.mjs` `dataDetect`, `map.mjs`                                                                     | `—`                                                 | not ported — `dataDetect` is folded into the row reader; `map.mjs` is a CLI-side cache with debug output                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

## Firewall

| official path                                                              | lib-unifi leaf                   | status |
| -------------------------------------------------------------------------- | -------------------------------- | ------ |
| `GET /v1/sites/{siteId}/firewall/policies`                                 | `firewall.policies.list`         | done   |
| `POST /v1/sites/{siteId}/firewall/policies`                                | `firewall.policies.create`       | done   |
| `GET /v1/sites/{siteId}/firewall/policies/ordering`                        | `firewall.policies.ordering.get` | done   |
| `PUT /v1/sites/{siteId}/firewall/policies/ordering`                        | `firewall.policies.ordering.set` | done   |
| `GET /v1/sites/{siteId}/firewall/policies/{firewallPolicyId}`              | `firewall.policies.get`          | done   |
| `PUT /v1/sites/{siteId}/firewall/policies/{firewallPolicyId}`              | `firewall.policies.update`       | done   |
| `PATCH /v1/sites/{siteId}/firewall/policies/{firewallPolicyId}`            | `firewall.policies.patch`        | done   |
| `DELETE /v1/sites/{siteId}/firewall/policies/{firewallPolicyId}`           | `firewall.policies.delete`       | done   |
| `GET /v1/sites/{siteId}/firewall/zones`                                    | `firewall.zones.list`            | done   |
| `POST /v1/sites/{siteId}/firewall/zones`                                   | `firewall.zones.create`          | done   |
| `GET /v1/sites/{siteId}/firewall/zones/{firewallZoneId}`                   | `firewall.zones.get`             | done   |
| `PUT /v1/sites/{siteId}/firewall/zones/{firewallZoneId}`                   | `firewall.zones.update`          | done   |
| `DELETE /v1/sites/{siteId}/firewall/zones/{firewallZoneId}`                | `firewall.zones.delete`          | done   |
| `GET /v1/sites/{siteId}/acl-rules`                                         | `firewall.acl.list`              | done   |
| `POST /v1/sites/{siteId}/acl-rules`                                        | `firewall.acl.create`            | done   |
| `GET /v1/sites/{siteId}/acl-rules/ordering`                                | `firewall.acl.ordering.get`      | done   |
| `PUT /v1/sites/{siteId}/acl-rules/ordering`                                | `firewall.acl.ordering.set`      | done   |
| `GET /v1/sites/{siteId}/acl-rules/{aclRuleId}`                             | `firewall.acl.get`               | done   |
| `PUT /v1/sites/{siteId}/acl-rules/{aclRuleId}`                             | `firewall.acl.update`            | done   |
| `DELETE /v1/sites/{siteId}/acl-rules/{aclRuleId}`                          | `firewall.acl.delete`            | done   |
| `GET /v1/sites/{siteId}/traffic-matching-lists`                            | `firewall.matching.list`         | done   |
| `POST /v1/sites/{siteId}/traffic-matching-lists`                           | `firewall.matching.create`       | done   |
| `GET /v1/sites/{siteId}/traffic-matching-lists/{trafficMatchingListId}`    | `firewall.matching.get`          | done   |
| `PUT /v1/sites/{siteId}/traffic-matching-lists/{trafficMatchingListId}`    | `firewall.matching.update`       | done   |
| `DELETE /v1/sites/{siteId}/traffic-matching-lists/{trafficMatchingListId}` | `firewall.matching.delete`       | done   |

The firewall policy ordering is per zone pair: `GET` and `PUT /v1/sites/{siteId}/firewall/policies/ordering` both require the query parameters `sourceFirewallZoneId` and `destinationFirewallZoneId`, so `firewall.policies.ordering.get({ sourceFirewallZoneId, destinationFirewallZoneId })` and `firewall.policies.ordering.set(ordering, { sourceFirewallZoneId, destinationFirewallZoneId, dryRun })` take both ids and refuse a call without them before anything is sent. The ACL rule ordering takes no query.

## DNS

| official path                                          | lib-unifi leaf       | status |
| ------------------------------------------------------ | -------------------- | ------ |
| `GET /v1/sites/{siteId}/dns/policies`                  | `dns.records.list`   | done   |
| `POST /v1/sites/{siteId}/dns/policies`                 | `dns.records.create` | done   |
| `GET /v1/sites/{siteId}/dns/policies/{dnsPolicyId}`    | `dns.records.get`    | done   |
| `PUT /v1/sites/{siteId}/dns/policies/{dnsPolicyId}`    | `dns.records.update` | done   |
| `DELETE /v1/sites/{siteId}/dns/policies/{dnsPolicyId}` | `dns.records.delete` | done   |

## RADIUS

| official path                            | lib-unifi leaf         | status |
| ---------------------------------------- | ---------------------- | ------ |
| `GET /v1/sites/{siteId}/radius/profiles` | `radius.profiles.list` | done   |

## VPN

| official path                                     | lib-unifi leaf     | status |
| ------------------------------------------------- | ------------------ | ------ |
| `GET /v1/sites/{siteId}/vpn/servers`              | `vpn.servers.list` | done   |
| `GET /v1/sites/{siteId}/vpn/site-to-site-tunnels` | `vpn.tunnels.list` | done   |

## WAN

| official path                 | lib-unifi leaf | status |
| ----------------------------- | -------------- | ------ |
| `GET /v1/sites/{siteId}/wans` | `wan.list`     | done   |

## Switching

| official path                                                     | lib-unifi leaf          | status |
| ----------------------------------------------------------------- | ----------------------- | ------ |
| `GET /v1/sites/{siteId}/switching/lags`                           | `switching.lags.list`   | done   |
| `GET /v1/sites/{siteId}/switching/lags/{lagId}`                   | `switching.lags.get`    | done   |
| `GET /v1/sites/{siteId}/switching/mc-lag-domains`                 | `switching.mclag.list`  | done   |
| `GET /v1/sites/{siteId}/switching/mc-lag-domains/{mcLagDomainId}` | `switching.mclag.get`   | done   |
| `GET /v1/sites/{siteId}/switching/switch-stacks`                  | `switching.stacks.list` | done   |
| `GET /v1/sites/{siteId}/switching/switch-stacks/{switchStackId}`  | `switching.stacks.get`  | done   |

## Hotspot (vouchers)

| official path                                            | lib-unifi leaf                | status |
| -------------------------------------------------------- | ----------------------------- | ------ |
| `GET /v1/sites/{siteId}/hotspot/vouchers`                | `hotspot.vouchers.list`       | done   |
| `POST /v1/sites/{siteId}/hotspot/vouchers`               | `hotspot.vouchers.create`     | done   |
| `DELETE /v1/sites/{siteId}/hotspot/vouchers`             | `hotspot.vouchers.purge()`    | done   |
| `GET /v1/sites/{siteId}/hotspot/vouchers/{voucherId}`    | `hotspot.vouchers.get`        | done   |
| `DELETE /v1/sites/{siteId}/hotspot/vouchers/{voucherId}` | `hotspot.vouchers.delete(id)` | done   |

## DPI

| official path              | lib-unifi leaf          | status |
| -------------------------- | ----------------------- | ------ |
| `GET /v1/dpi/applications` | `dpi.applications.list` | done   |
| `GET /v1/dpi/categories`   | `dpi.categories.list`   | done   |

## Reference (countries, info)

| official path       | lib-unifi leaf                  | status |
| ------------------- | ------------------------------- | ------ |
| `GET /v1/countries` | `countries.list`                | done   |
| `GET /v1/info`      | `capabilities (official probe)` | done   |

## The legacy controller endpoint rows

| legacy endpoint row (endpoint-table key)                                      | lib-unifi leaf                                                           | status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stat/sites (sites_list)`                                                     | `sites.list`                                                             | done                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `api/s/{site}/stat/sysinfo (site_info, unifi_os_v1 row)`                      | `capabilities (legacy probe)`                                            | done — unverified: the probe's `version >= 7.4` → `unifi_os_v2` threshold is unifi-cli's heuristic, tracked in #12                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `api/s/{site}/stat/device (device_list)`                                      | `devices.list`                                                           | done                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `api/s/{site}/stat/device/{id} (device_detail)`                               | `devices.get`                                                            | done — `{id}` is the device's lowercased MAC; a list row's `_id` is resolved to its MAC through `stat/device`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `api/s/{site}/stat/device (device_stat)`                                      | `devices.statistics.list`                                                | done — reads the same `stat/device` path as `devices.list` (unifi-cli parity)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `api/s/{site}/stat/sta (client_list)`                                         | `clients.list`                                                           | done — falls back to `v2/api/site/{site}/clients/active` when `stat/sta` refuses the read (a 404, 405, 400 or an error envelope): the rows come back in the `stat/sta` shape (`id` from `user_id` when it is a record id), the list can hold fewer clients, `stat/sta` is asked first on every call, and the readers that decide about writes and `topology.build` never use it (#49)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `api/s/{site}/stat/user/{id} (client_detail)`                                 | `clients.get`                                                            | done                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `api/s/{site}/rest/user (client_records)`                                     | `clients.list({ active: false }) / clients.fixed.ip.set (id resolution)` | done — not in unifi-cli (it only uses `rest/user/{id}`); source: the community go-unifi client's user list (`s/{site}/rest/user`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `api/s/{site}/rest/user/{id} (client_update)`                                 | `clients.fixed.ip.set`                                                   | done — legacy-only write; the official Integration API carries no fixed-IP write. The `network_id` payload form (sent when the client record has one, as Art-of-WiFi and go-unifi do, with one retry on the old `{ fixed_ip, use_fixedip }` payload only after a 400 or a 2xx error envelope that is not a session or permission code (`api.err.LoginRequired`, `NoPermission`, `Unauthorized`, `NoSiteContext`), never after a 401, 403, 404, 405, a 5xx, a timeout or a network error; the result's `payloadForm` says which form the controller accepted, and `row` and `attempts` say which row and requests; an error carries `writeState`). Runs on the shared refusal walk, the one row `clients.fixed.ip.set@legacy:rest-user-id` with its two forms; `devices.ip.apply` pins its writes to that row has no real-controller capture yet: which of the two forms the controller wants waits on the #1 recording (#15, #1) |
| `api/s/{site}/rest/device/{id} (device_update)`                               | `devices.ip.set`                                                         | done — legacy-only write, not in unifi-cli (sources: Art-of-WiFi `set_device_settings_base`, go-unifi `updateDevice`); sends `{ config_network }`, the device's current block merged with `type: "static"`, `ip`, `netmask` and `gateway`. The Integration API has no device-config write, so the official-only lane answers `CAPABILITY_UNAVAILABLE`. No real-controller capture yet (#1): whether a PUT of only `config_network` is accepted (aiounifi's partial `rest/device` PUTs for `port_overrides` and `outlet_overrides` are the closest precedent), which fields `static` requires, and what a provisioning device does; gateways are refused (`DEVICE_GATEWAY_UNVERIFIED`); the explicit capability, not the usual way (#23)                                                                                                                                                                                          |
| `api/s/{site}/rest/networkconf (network_config)`                              | `networks.list`                                                          | done                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `api/s/{site}/rest/networkconf/{id} (network_config_update)`                  | `networks.get · networks.update`                                         | done — not in unifi-cli (it only reads `rest/networkconf`); source: the Art-of-WiFi UniFi API client's `set_networksettings_base` (PUT `rest/networkconf/{id}`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `v2/api/site/{site}/static-dns · rest/static-dns (static_dns_*)`              | `dns.records.list · dns.forward.list/set`                                | done — not in unifi-cli; `v2/api/site/{site}/static-dns` follows the community go-unifi client's DNS record routes; `rest/static-dns` has no source found and is unverified (#10); the legacy `record_type: "forward"` write is contradicted by go-unifi's 10.4.57 record_type enum (A AAAA CNAME MX NS PTR SOA SRV TXT, no forward), so it is unverified and kept working as built (#13); the generic record writes are official-only (see the DNS row)                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `v2/api/site/{site}/radius/users · rest/radiususer · rest/account (radius_*)` | `radius.users list/create/update/delete`                                 | done — the v2 batch shapes follow unifi-cli's tasks/radius-sync.mjs and are unverified (#9); on unifi_os_v1 the `rest/radiususer` path and its array body are unifi-cli's and are unverified, no source documents them (#9); the standalone legacy surface uses `rest/account` with one object per request (Art-of-WiFi UniFi API client), not unifi-cli's array body                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `v2/api/site/{site}/user · stat/admin · cmd/sitemgr · rest/admin`             | `admins.list`                                                            | done — rows of the shared walk by surface and version; an empty answer moves on (a complete admin list holds the caller) and every row failing is `CAPABILITY_UNAVAILABLE`; v2 user and `rest/admin` are unverified, `stat/admin` and `cmd/sitemgr` follow Art-of-WiFi (#11)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `v2/api/site/{site}/user/{id} (admin_detail)`                                 | `admins.get`                                                             | done — the v2 detail row, then the row picked from `admins.list`; unverified (#11)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `api/s/{site}/rest/portconf (port_config)`                                    | `switching.ports.list`                                                   | done                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `v2/api/site/{site}/device (device_list_mini)`                                | `devices.list` (fallback)                                                | done — a fallback behind `stat/device`, asked only after `stat/device` refuses the read (a 404, 405, 400 or an error envelope) and never remembered as the row to start with: the `network_devices` rows as they came (the other product groups are left out), with no `port_table` or `config_network`, so `devices.ip.*` and `topology.build` never read it; shape from a recording (#38)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `api/bootstrap · v2/api/site/{site}/info (protect site_info)`                 | `capabilities (the Protect/NVR detection probes)`                        | done — detection only; the probe asks the Protect application, `/proxy/protect/api/bootstrap` on a UniFi OS console and `/api/bootstrap` on a standalone controller, and a refusal (a 401 or 403 included) leaves the Network session and the rest of the probe alone (#57)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `api/cameras/{id} (camera_patch) · camera_reboot · camera_resolution_scale_*` | `—`                                                                      | skipped — Protect is out of scope for this version (the rows stay in the table per PLAN §6.2)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

## Controller address detection (no endpoint)

Not a controller endpoint: an opt-in helper that guesses the controller's address before `createUnifi` runs, ported from unifi-cli's `getDefaultController` (`lib/controller.mjs`). It reads the host (the routing table or the interface list) and sends no request.

| unifi-cli source                             | lib-unifi export                            | status                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getDefaultController()` (default gateway)   | `detectController({ source: "gateway" })`   | done — a guess, to be confirmed out of band before any credential goes to it (`capabilities()` sends credentials; `identifyController` is the credential-free check). The CLI's `process.exit(1)` and console output are typed `DetectError`s here; the built-in reader is Linux only (`/proc/net/route`), other platforms inject `gateway` |
| `getDefaultController(true)` (`forceBaseIP`) | `detectController({ source: "interface" })` | done — a guess: the `.1` of the first non-internal IPv4 interface (a /24 assumption). The CLI's silent `https://127.0.0.1` fallback is `DETECT_NO_INTERFACE` here; loopback and link-local interfaces are skipped                                                                                                                           |

## Credential-free controller identification (no unifi-cli source)

Not ported from unifi-cli: a check that runs before `createUnifi` and sends no credential. It asks the two application paths the probe asks after login (`/proxy/network/api` and `/proxy/protect/api`, `redirect: "manual"`) and never the control, and when neither gave the `Cannot GET /api` 404, it asks `/api/system` as its own request; the unauthenticated root and `/status` answers are its own too.

| request                                                                                             | lib-unifi export                                            | status                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /` (200 console, 302 `/manage` standalone)                                                     | `identifyController` signals `root-*`                       | done — verified: Kane610/aiounifi `check_unifi_os` and its `/manage/` base-href marker, unpoller/unifi `checkNewStyleAPI`, Art-of-WiFi/UniFi-API-client `login`                                                                  |
| `GET /` (the UniFi OS start page) and `GET /api/system` (2xx JSON with a text `hardware.shortname`) | `identifyController` signals `root-unifi-os`, `system-info` | done — verified: the answers seen without a login on a UniFi OS 6.0 console (lib-unifi#59); `/api/system` is asked last, when neither proxy path matched (#61)                                                                   |
| `GET /status` (`meta.up`)                                                                           | `identifyController` signal `status-meta`                   | done — verified: unpoller/unifi `ServerStatus`, Art-of-WiFi/UniFi-API-client `stat_status` (no login on a standalone controller)                                                                                                 |
| `GET /proxy/network/api`, `GET /proxy/protect/api` (a 404 with `Cannot GET /api`)                   | `identifyController` signals `proxy-*-api`                  | done — unverified: only unifi-cli's own detection is a source; reported as `verified: false` and listed in the result's `unverified`. Only the console's own 404 matches: a 200, or a page that only mentions the text, does not |

## Areas with no endpoints on either surface

| area                    | status                       | why                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Routing (static routes) | **skipped**                  | The Integration API v11 carries no routing endpoints and unifi-cli covers none; when a surface appears, it lifts into `src/api/routing/`                                                                                                                                                                                                                                                                                                                       |
| Port forwarding         | **skipped**                  | No official endpoint in v11 and no unifi-cli row (unifi-cli's `port_config` is switch port profiles, not port forwarding)                                                                                                                                                                                                                                                                                                                                      |
| Events / alarms         | **skipped**                  | No official endpoint in v11 and no unifi-cli row                                                                                                                                                                                                                                                                                                                                                                                                               |
| DHCP (as its own area)  | **covered through networks** | DHCP has no dedicated endpoints on either surface: the DHCP server, range, leases and DNS overrides ride the network config (`rest/networkconf`'s `dhcpd_*` on legacy, `ipv4Configuration.dhcpConfiguration` on official) — all reachable through `networks.list` / `networks.update`. The official network `dhcpConfiguration` (`PUT networks`, 10.0.162 and later) has no static leases, reservations or MAC to IP mappings in any version 9.0.99 to 11.1.61 |
| Protect (cameras, NVRs) | **skipped (later version)**  | The Protect application has its own API surface; the legacy `camera_*` rows stay in `src/lib/endpoints.mjs` per PLAN §6.2                                                                                                                                                                                                                                                                                                                                      |

<!-- api-coverage:generated:begin (written by scripts/gen-api-coverage.mjs from src/lib/rows/table.mjs; run `npm run docs:coverage`) -->
<!-- prettier-ignore-start -->

## Fallback rule

A leaf does not know which route a controller serves. Every operation has one or more rows in the table below, newest first, and one shared walk (`src/lib/walk.mjs`) sends them. It starts at the row that answered last on this instance, else the row whose version range covers the controller, else the newest row, and then tries the rest from newest to oldest. A row marked not ready is listed and reported but never sent.

- **Refusal or terminal.** One classifier (`src/lib/classify.mjs`) decides, for both lanes. A refusal moves the walk to the next row: a 404 or 405, a legacy 400, an official 400 that is not a validation problem, and a legacy 2xx whose body is an error envelope (or a v2 body with an error code) that does not name the session, a permission or the site. Everything else is terminal and is rethrown as it came, with the attempts: a 401 after the one re-login, a 403, any other 4xx, a 5xx, a redirect, a network, timeout or TLS failure, and a shutdown. A later page of a paged read that fails is terminal too: the route has already answered.
- **List reads go official first.** `networks.list`, `clients.list`, `devices.list`, `dns.records.list` and `sites.list` try the official row and then the legacy rows, per call.
- **Id and read-modify-write operations stay in the lane that gave the id.** An official id is a UUID and a legacy one a MAC or an ObjectId, so `get`, `update` and `delete` by id, and the writes that read first, stay in the lane of the list that returned the id, and walk every row of that lane. An id in the other lane's format is refused before anything is sent.
- **A create walks on only a 404 or 405.** A 400 or an error envelope on a create is the controller judging the body, so it is terminal and not applied; the create is never sent to another collection. Updates and deletes walk on a 400 as well.
- **Payload forms and batches.** Inside one row a refused form moves to the next form of the same row (the fixed-IP write tries `with-network-id`, then `without-network-id`), and a 404 or 405 skips the row's remaining forms. A batch walks on its first request only: once one request has answered, the row is pinned, and a later failure is a `BatchError`, never a switch of collection.
- **Empty answers.** On the `admins.list` rows an empty 2xx list is not an answer: the read is admin-only, so a complete list holds at least the caller, and the walk moves on. A row that says where its list is (`devices.list@legacy:v2-device`: the `network_devices` key; `clients.list@legacy:v2-clients-active`: the body itself) gives no answer when that array is missing, and the walk moves on; an empty array there is an empty list. Every other empty list is a real empty list.
- **Fallback rows.** A row whose version range is unknown is never the first choice, so it is reached only after the rows before it refused (any refusal: a 404, a 405, a 400 or an error envelope). `devices.list@legacy:v2-device` and `clients.list@legacy:v2-clients-active` are two: their rows lack what `stat/device` and `stat/sta` have (`port_table` and `config_network` on a device, the client's `_id`), so a fallback row is never remembered as the row to start with (every call asks the main row first, and the report still shows which row answered), and the reads that decide about writes from those rows (`devices.ip.set`, `devices.ip.apply`, `devices.ip.plan`, `clients.fixed.ip.set`) and `topology.build` stay on `stat/device` and `stat/sta` and never read them. The probe's static-DNS and clients verdicts try their rows in the walk's order too, moving on only after a refusal, so a controller with no `stat/sta` is still `clients: legacy` when the v2 row answers; a 401, 403, 5xx, network error or a body that is not a list leaves the verdict `none`.
- **Unavailable only after every row.** When two or more rows were tried and none answered, the call fails with `CAPABILITY_UNAVAILABLE`, carrying every attempt. When exactly one row was tried (every official-only operation has one), that row's own error is rethrown with the attempt. When no row could be tried at all, nothing is sent and the leaf's own refusal is raised.
- **Writes.** A failed write carries `writeState`: `not-applied` after a refusal, a 4xx or a TLS pin failure, `unknown` after a 5xx, a redirect, a timeout, a transport failure or a shutdown after the request was sent, where the controller may have applied it. A write that answered carries `row` and `attempts`. `{ dryRun: true }` sends nothing; it names the row the walk would try first and the order of the rest (`candidates`).
- **Not walked.** The login and detection routes, the probe's own `info` read and the Protect rows belong to the closures and are listed for the record.

## Row table

Every route the library can send, one row per operation, lane and route: 145 rows for 103 operations. Within an operation the rows are in walk order, newest first. **Network** is the version range the row is known to serve (`unknown` is reached only by the walk). **Ready** is `no` for a row that is kept for the record and not sent yet, with the issue that makes it ready. **Confidence** is the strongest source for the range: `rec` a recording, or an answer seen on a real console and cited on the row; `doc` a documented route, `cli` unifi-cli's own check, `guess` unverified. **Verified** means a recording, or an answer seen on a real console and cited on the row, shows the row answering. Paths are relative to the session prefix (legacy) or the site (official), `root` meaning the Integration API root.

### networks

| Operation | # | Row | Request | Lane | Surface | Network | Ready | Confidence | Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `networks.list` | 1 | `networks.list@official:networks` | `GET networks` | official | any | >=9.0 | yes | doc | yes |
| `networks.list` | 2 | `networks.list@legacy:rest-networkconf` | `GET api/s/{site}/rest/networkconf` | legacy | any | any | yes | cli | yes |
| `networks.get` | 1 | `networks.get@official:networks-id` | `GET networks/{id}` | official | any | >=9.0 | yes | doc | yes |
| `networks.get` | 2 | `networks.get@legacy:rest-networkconf-id` | `GET api/s/{site}/rest/networkconf/{id}` | legacy | any | any | yes | doc | no |
| `networks.update` | 1 | `networks.update@official:networks-id` | `PUT networks/{id}` | official | any | >=9.0 | yes | doc | no |
| `networks.update` | 2 | `networks.update@legacy:rest-networkconf-id` | `PUT api/s/{site}/rest/networkconf/{id}` | legacy | any | any | yes | doc | no |
| `networks.create` | 1 | `networks.create@official:networks` | `POST networks` | official | any | >=9.0 | yes | doc | no |
| `networks.delete` | 1 | `networks.delete@official:networks-id` | `DELETE networks/{id}` | official | any | >=9.0 | yes | doc | no |

### clients

| Operation | # | Row | Request | Lane | Surface | Network | Ready | Confidence | Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `clients.list` | 1 | `clients.list@official:clients` | `GET clients` | official | any | >=9.0 | yes | doc | yes |
| `clients.list` | 2 | `clients.list@legacy:stat-sta` | `GET api/s/{site}/stat/sta` | legacy | any | any | yes | cli | yes |
| `clients.list` | 3 | `clients.list@legacy:v2-clients-active` | `GET v2/api/site/{site}/clients/active` | legacy | unifi-os | unknown | yes | cli | yes |
| `clients.records` | 1 | `clients.records@legacy:v2-clients-history` | `GET v2/api/site/{site}/clients/history` | legacy | unifi-os | unknown | no (needs a capture and a normaliser) | cli | no |
| `clients.records` | 2 | `clients.records@legacy:rest-user` | `GET api/s/{site}/rest/user` | legacy | any | any | yes | cli | yes |
| `clients.records` | 3 | `clients.records@legacy:stat-alluser` | `GET api/s/{site}/stat/alluser` | legacy | any | unknown | no (needs a capture and a normaliser) | cli | no |
| `clients.get` | 1 | `clients.get@official:clients-id` | `GET clients/{id}` | official | any | >=9.0 | yes | doc | yes |
| `clients.get` | 2 | `clients.get@legacy:stat-user-mac` | `GET api/s/{site}/stat/user/{id}` | legacy | any | any | yes | cli | no |
| `clients.fixed.ip.set` | 1 | `clients.fixed.ip.set@legacy:v2-client-patch` | `PATCH v2/api/site/{site}/client/{id}` | legacy | unifi-os | unknown | no (id semantics and body unknown (lib-unifi#33 Q3)) | cli | no |
| `clients.fixed.ip.set` | 2 | `clients.fixed.ip.set@legacy:rest-user-id` | `PUT api/s/{site}/rest/user/{id}` | legacy | any | any | yes | cli | no |
| `clients.guest.authorize` | 1 | `clients.guest.authorize@official:clients-id-actions` | `POST clients/{id}/actions` | official | any | >=9.0 | yes | doc | no |
| `clients.guest.unauthorize` | 1 | `clients.guest.unauthorize@official:clients-id-actions` | `POST clients/{id}/actions` | official | any | >=9.0 | yes | doc | no |

### devices

| Operation | # | Row | Request | Lane | Surface | Network | Ready | Confidence | Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `devices.list` | 1 | `devices.list@official:devices` | `GET devices` | official | any | >=9.0 | yes | doc | yes |
| `devices.list` | 2 | `devices.list@legacy:stat-device` | `GET api/s/{site}/stat/device` | legacy | any | any | yes | cli | yes |
| `devices.list` | 3 | `devices.list@legacy:v2-device` | `GET v2/api/site/{site}/device` | legacy | unifi-os | unknown | yes | cli | yes |
| `devices.list` | 4 | `devices.list@legacy:v2-devices` | `GET v2/api/site/{site}/devices` | legacy | unifi-os | unknown | no (answered 404 in the recording; the singular v2-device row serves this read) | cli | no |
| `devices.get` | 1 | `devices.get@official:devices-id` | `GET devices/{id}` | official | any | >=9.0 | yes | doc | yes |
| `devices.get` | 2 | `devices.get@legacy:stat-device-mac` | `GET api/s/{site}/stat/device/{id}` | legacy | any | any | yes | cli | yes |
| `devices.statistics.list` | 1 | `devices.statistics.list@legacy:stat-device` | `GET api/s/{site}/stat/device` | legacy | any | any | yes | cli | yes |
| `devices.config.update` | 1 | `devices.config.update@legacy:rest-device-id` | `PUT api/s/{site}/rest/device/{id}` | legacy | any | any | yes | doc | no |
| `devices.adopt` | 1 | `devices.adopt@official:devices` | `POST devices` | official | any | >=9.0 | yes | doc | no |
| `devices.forget` | 1 | `devices.forget@official:devices-id` | `DELETE devices/{id}` | official | any | >=9.0 | yes | doc | no |
| `devices.action` | 1 | `devices.action@official:devices-id-actions` | `POST devices/{id}/actions` | official | any | >=9.0 | yes | doc | no |
| `devices.port.action` | 1 | `devices.port.action@official:devices-id-interfaces-ports-portIdx-actions` | `POST devices/{id}/interfaces/ports/{portIdx}/actions` | official | any | >=9.0 | yes | doc | no |
| `devices.tags.list` | 1 | `devices.tags.list@official:device-tags` | `GET device-tags` | official | any | >=9.0 | yes | doc | yes |
| `devices.pending.list` | 1 | `devices.pending.list@official:pending-devices` | `GET root pending-devices` | official | any | >=9.0 | yes | doc | yes |
| `devices.statistics.latest` | 1 | `devices.statistics.latest@official:devices-id-statistics-latest` | `GET devices/{id}/statistics/latest` | official | any | >=9.0 | yes | doc | yes |

### dns

| Operation | # | Row | Request | Lane | Surface | Network | Ready | Confidence | Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `dns.records.list` | 1 | `dns.records.list@official:dns-policies` | `GET dns/policies` | official | any | >=9.0 | yes | doc | yes |
| `dns.records.list` | 2 | `dns.records.list@legacy:v2-static-dns` | `GET v2/api/site/{site}/static-dns` | legacy | unifi-os | >=8.2 | yes | doc | yes |
| `dns.records.list` | 3 | `dns.records.list@legacy:rest-static-dns` | `GET api/s/{site}/rest/static-dns` | legacy | any | any | yes | guess | no |
| `dns.forward.create` | 1 | `dns.forward.create@official:dns-policies` | `POST dns/policies` | official | any | >=9.0 | yes | doc | no |
| `dns.forward.create` | 2 | `dns.forward.create@legacy:v2-static-dns` | `POST v2/api/site/{site}/static-dns` | legacy | unifi-os | >=8.2 | yes | doc | no |
| `dns.forward.create` | 3 | `dns.forward.create@legacy:rest-static-dns` | `POST api/s/{site}/rest/static-dns` | legacy | any | any | yes | guess | no |
| `dns.forward.update` | 1 | `dns.forward.update@official:dns-policies-id` | `PUT dns/policies/{id}` | official | any | >=9.0 | yes | doc | no |
| `dns.forward.update` | 2 | `dns.forward.update@legacy:v2-static-dns-id` | `PUT v2/api/site/{site}/static-dns/{id}` | legacy | unifi-os | >=8.2 | yes | doc | no |
| `dns.forward.update` | 3 | `dns.forward.update@legacy:rest-static-dns-id` | `PUT api/s/{site}/rest/static-dns/{id}` | legacy | any | any | yes | guess | no |
| `dns.records.delete` | 1 | `dns.records.delete@official:dns-policies-id` | `DELETE dns/policies/{id}` | official | any | >=9.0 | yes | doc | no |
| `dns.records.delete` | 2 | `dns.records.delete@legacy:v2-static-dns-id` | `DELETE v2/api/site/{site}/static-dns/{id}` | legacy | unifi-os | >=8.2 | yes | doc | no |
| `dns.records.delete` | 3 | `dns.records.delete@legacy:rest-static-dns-id` | `DELETE api/s/{site}/rest/static-dns/{id}` | legacy | any | any | yes | guess | no |
| `dns.records.create` | 1 | `dns.records.create@official:dns-policies` | `POST dns/policies` | official | any | >=9.0 | yes | doc | no |
| `dns.records.get` | 1 | `dns.records.get@official:dns-policies-id` | `GET dns/policies/{id}` | official | any | >=9.0 | yes | doc | no |
| `dns.records.update` | 1 | `dns.records.update@official:dns-policies-id` | `PUT dns/policies/{id}` | official | any | >=9.0 | yes | doc | no |
| `dns.forward.list` | 1 | `dns.forward.list@official:dns-policies` | `GET dns/policies` | official | any | >=9.0 | yes | doc | no |

### sites

| Operation | # | Row | Request | Lane | Surface | Network | Ready | Confidence | Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `sites.list` | 1 | `sites.list@official:sites` | `GET root sites` | official | any | >=9.0 | yes | doc | yes |
| `sites.list` | 2 | `sites.list@legacy:stat-sites` | `GET api/stat/sites` | legacy | any | any | yes | cli | yes |

### switching

| Operation | # | Row | Request | Lane | Surface | Network | Ready | Confidence | Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `switching.ports.list` | 1 | `switching.ports.list@legacy:rest-portconf` | `GET api/s/{site}/rest/portconf` | legacy | any | any | yes | cli | yes |
| `switching.lags.list` | 1 | `switching.lags.list@official:switching-lags` | `GET switching/lags` | official | any | >=9.0 | yes | doc | yes |
| `switching.lags.get` | 1 | `switching.lags.get@official:switching-lags-id` | `GET switching/lags/{id}` | official | any | >=9.0 | yes | doc | no |
| `switching.stacks.list` | 1 | `switching.stacks.list@official:switching-switch-stacks` | `GET switching/switch-stacks` | official | any | >=9.0 | yes | doc | yes |
| `switching.stacks.get` | 1 | `switching.stacks.get@official:switching-switch-stacks-id` | `GET switching/switch-stacks/{id}` | official | any | >=9.0 | yes | doc | no |
| `switching.mclag.list` | 1 | `switching.mclag.list@official:switching-mc-lag-domains` | `GET switching/mc-lag-domains` | official | any | >=9.0 | yes | doc | yes |
| `switching.mclag.get` | 1 | `switching.mclag.get@official:switching-mc-lag-domains-id` | `GET switching/mc-lag-domains/{id}` | official | any | >=9.0 | yes | doc | no |

### radius

| Operation | # | Row | Request | Lane | Surface | Network | Ready | Confidence | Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `radius.users.list` | 1 | `radius.users.list@legacy:v2-radius-users` | `GET v2/api/site/{site}/radius/users` | legacy | unifi-os | >=7.4 | yes | cli | yes |
| `radius.users.list` | 2 | `radius.users.list@legacy:rest-radiususer` | `GET api/s/{site}/rest/radiususer` | legacy | unifi-os | <7.4 | yes | cli | no |
| `radius.users.list` | 3 | `radius.users.list@legacy:rest-account` | `GET api/s/{site}/rest/account` | legacy | standalone | any | yes | doc | no |
| `radius.users.create` | 1 | `radius.users.create@legacy:v2-batch-add` | `POST v2/api/site/{site}/radius/users/batch_add` | legacy | unifi-os | >=7.4 | yes | cli | no |
| `radius.users.create` | 2 | `radius.users.create@legacy:rest-radiususer` | `POST api/s/{site}/rest/radiususer` | legacy | unifi-os | <7.4 | yes | cli | no |
| `radius.users.create` | 3 | `radius.users.create@legacy:rest-account` | `POST api/s/{site}/rest/account` | legacy | standalone | any | yes | doc | no |
| `radius.users.update` | 1 | `radius.users.update@legacy:v2-batch-update` | `PUT v2/api/site/{site}/radius/users/batch_update` | legacy | unifi-os | >=7.4 | yes | cli | no |
| `radius.users.update` | 2 | `radius.users.update@legacy:rest-radiususer-id` | `PUT api/s/{site}/rest/radiususer/{id}` | legacy | unifi-os | <7.4 | yes | cli | no |
| `radius.users.update` | 3 | `radius.users.update@legacy:rest-account-id` | `PUT api/s/{site}/rest/account/{id}` | legacy | standalone | any | yes | doc | no |
| `radius.users.delete` | 1 | `radius.users.delete@legacy:v2-radius-users-id` | `DELETE v2/api/site/{site}/radius/users/{id}` | legacy | unifi-os | >=7.4 | yes | cli | no |
| `radius.users.delete` | 2 | `radius.users.delete@legacy:rest-radiususer-id` | `DELETE api/s/{site}/rest/radiususer/{id}` | legacy | unifi-os | <7.4 | yes | cli | no |
| `radius.users.delete` | 3 | `radius.users.delete@legacy:rest-account-id` | `DELETE api/s/{site}/rest/account/{id}` | legacy | standalone | any | yes | cli | no |
| `radius.profiles.list` | 1 | `radius.profiles.list@official:radius-profiles` | `GET radius/profiles` | official | any | >=9.0 | yes | doc | yes |

### admins

| Operation | # | Row | Request | Lane | Surface | Network | Ready | Confidence | Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `admins.list` | 1 | `admins.list@legacy:v2-user` | `GET v2/api/site/{site}/user` | legacy | unifi-os | >=7.4 | yes | guess | no |
| `admins.list` | 2 | `admins.list@legacy:stat-admin` | `GET api/stat/admin` | legacy | any | any | yes | doc | yes |
| `admins.list` | 3 | `admins.list@legacy:cmd-sitemgr` | `POST api/s/{site}/cmd/sitemgr` | legacy | any | any | yes | doc | no |
| `admins.list` | 4 | `admins.list@legacy:rest-admin` | `GET api/s/{site}/rest/admin` | legacy | standalone | any | yes | guess | no |
| `admins.list` | 5 | `admins.list@legacy:console-users` | no route known yet | legacy | unifi-os | unknown | no (lib-unifi#32) | guess | no |
| `admins.get` | 1 | `admins.get@legacy:v2-user-id` | `GET v2/api/site/{site}/user/{id}` | legacy | unifi-os | >=7.4 | yes | guess | no |
| `admins.get` | 2 | `admins.get@legacy:from-list` | derived from the list read | legacy | any | any | yes | guess | no |

### info

| Operation | # | Row | Request | Lane | Surface | Network | Ready | Confidence | Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `info` | 1 | `info@official:info` | `GET root info` | official | any | >=9.0 | yes | doc | yes |

### firewall

| Operation | # | Row | Request | Lane | Surface | Network | Ready | Confidence | Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `firewall.policies.list` | 1 | `firewall.policies.list@official:firewall-policies` | `GET firewall/policies` | official | any | >=9.0 | yes | doc | no |
| `firewall.policies.create` | 1 | `firewall.policies.create@official:firewall-policies` | `POST firewall/policies` | official | any | >=9.0 | yes | doc | no |
| `firewall.policies.get` | 1 | `firewall.policies.get@official:firewall-policies-id` | `GET firewall/policies/{id}` | official | any | >=9.0 | yes | doc | no |
| `firewall.policies.update` | 1 | `firewall.policies.update@official:firewall-policies-id` | `PUT firewall/policies/{id}` | official | any | >=9.0 | yes | doc | no |
| `firewall.policies.patch` | 1 | `firewall.policies.patch@official:firewall-policies-id` | `PATCH firewall/policies/{id}` | official | any | >=9.0 | yes | doc | no |
| `firewall.policies.delete` | 1 | `firewall.policies.delete@official:firewall-policies-id` | `DELETE firewall/policies/{id}` | official | any | >=9.0 | yes | doc | no |
| `firewall.policies.ordering.get` | 1 | `firewall.policies.ordering.get@official:firewall-policies-ordering` | `GET firewall/policies/ordering?sourceFirewallZoneId&destinationFirewallZoneId` | official | any | >=9.0 | yes | doc | no |
| `firewall.policies.ordering.set` | 1 | `firewall.policies.ordering.set@official:firewall-policies-ordering` | `PUT firewall/policies/ordering?sourceFirewallZoneId&destinationFirewallZoneId` | official | any | >=9.0 | yes | doc | no |
| `firewall.zones.list` | 1 | `firewall.zones.list@official:firewall-zones` | `GET firewall/zones` | official | any | >=9.0 | yes | doc | yes |
| `firewall.zones.create` | 1 | `firewall.zones.create@official:firewall-zones` | `POST firewall/zones` | official | any | >=9.0 | yes | doc | no |
| `firewall.zones.get` | 1 | `firewall.zones.get@official:firewall-zones-id` | `GET firewall/zones/{id}` | official | any | >=9.0 | yes | doc | no |
| `firewall.zones.update` | 1 | `firewall.zones.update@official:firewall-zones-id` | `PUT firewall/zones/{id}` | official | any | >=9.0 | yes | doc | no |
| `firewall.zones.delete` | 1 | `firewall.zones.delete@official:firewall-zones-id` | `DELETE firewall/zones/{id}` | official | any | >=9.0 | yes | doc | no |
| `firewall.acl.list` | 1 | `firewall.acl.list@official:acl-rules` | `GET acl-rules` | official | any | >=9.0 | yes | doc | yes |
| `firewall.acl.create` | 1 | `firewall.acl.create@official:acl-rules` | `POST acl-rules` | official | any | >=9.0 | yes | doc | no |
| `firewall.acl.get` | 1 | `firewall.acl.get@official:acl-rules-id` | `GET acl-rules/{id}` | official | any | >=9.0 | yes | doc | no |
| `firewall.acl.update` | 1 | `firewall.acl.update@official:acl-rules-id` | `PUT acl-rules/{id}` | official | any | >=9.0 | yes | doc | no |
| `firewall.acl.delete` | 1 | `firewall.acl.delete@official:acl-rules-id` | `DELETE acl-rules/{id}` | official | any | >=9.0 | yes | doc | no |
| `firewall.acl.ordering.get` | 1 | `firewall.acl.ordering.get@official:acl-rules-ordering` | `GET acl-rules/ordering` | official | any | >=9.0 | yes | doc | yes |
| `firewall.acl.ordering.set` | 1 | `firewall.acl.ordering.set@official:acl-rules-ordering` | `PUT acl-rules/ordering` | official | any | >=9.0 | yes | doc | no |
| `firewall.matching.list` | 1 | `firewall.matching.list@official:traffic-matching-lists` | `GET traffic-matching-lists` | official | any | >=9.0 | yes | doc | yes |
| `firewall.matching.create` | 1 | `firewall.matching.create@official:traffic-matching-lists` | `POST traffic-matching-lists` | official | any | >=9.0 | yes | doc | no |
| `firewall.matching.get` | 1 | `firewall.matching.get@official:traffic-matching-lists-id` | `GET traffic-matching-lists/{id}` | official | any | >=9.0 | yes | doc | no |
| `firewall.matching.update` | 1 | `firewall.matching.update@official:traffic-matching-lists-id` | `PUT traffic-matching-lists/{id}` | official | any | >=9.0 | yes | doc | no |
| `firewall.matching.delete` | 1 | `firewall.matching.delete@official:traffic-matching-lists-id` | `DELETE traffic-matching-lists/{id}` | official | any | >=9.0 | yes | doc | no |

### wlans

| Operation | # | Row | Request | Lane | Surface | Network | Ready | Confidence | Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `wlans.list` | 1 | `wlans.list@official:wifi-broadcasts` | `GET wifi/broadcasts` | official | any | >=9.0 | yes | doc | yes |
| `wlans.create` | 1 | `wlans.create@official:wifi-broadcasts` | `POST wifi/broadcasts` | official | any | >=9.0 | yes | doc | no |
| `wlans.get` | 1 | `wlans.get@official:wifi-broadcasts-id` | `GET wifi/broadcasts/{id}` | official | any | >=9.0 | yes | doc | yes |
| `wlans.update` | 1 | `wlans.update@official:wifi-broadcasts-id` | `PUT wifi/broadcasts/{id}` | official | any | >=9.0 | yes | doc | no |
| `wlans.delete` | 1 | `wlans.delete@official:wifi-broadcasts-id` | `DELETE wifi/broadcasts/{id}` | official | any | >=9.0 | yes | doc | no |

### hotspot

| Operation | # | Row | Request | Lane | Surface | Network | Ready | Confidence | Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `hotspot.vouchers.list` | 1 | `hotspot.vouchers.list@official:hotspot-vouchers` | `GET hotspot/vouchers` | official | any | >=9.0 | yes | doc | yes |
| `hotspot.vouchers.create` | 1 | `hotspot.vouchers.create@official:hotspot-vouchers` | `POST hotspot/vouchers` | official | any | >=9.0 | yes | doc | no |
| `hotspot.vouchers.get` | 1 | `hotspot.vouchers.get@official:hotspot-vouchers-id` | `GET hotspot/vouchers/{id}` | official | any | >=9.0 | yes | doc | no |
| `hotspot.vouchers.delete` | 1 | `hotspot.vouchers.delete@official:hotspot-vouchers-id` | `DELETE hotspot/vouchers/{id}` | official | any | >=9.0 | yes | doc | no |
| `hotspot.vouchers.purge` | 1 | `hotspot.vouchers.purge@official:hotspot-vouchers` | `DELETE hotspot/vouchers` | official | any | >=9.0 | yes | doc | no |

### vpn

| Operation | # | Row | Request | Lane | Surface | Network | Ready | Confidence | Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `vpn.servers.list` | 1 | `vpn.servers.list@official:vpn-servers` | `GET vpn/servers` | official | any | >=9.0 | yes | doc | yes |
| `vpn.tunnels.list` | 1 | `vpn.tunnels.list@official:vpn-site-to-site-tunnels` | `GET vpn/site-to-site-tunnels` | official | any | >=9.0 | yes | doc | yes |

### wan

| Operation | # | Row | Request | Lane | Surface | Network | Ready | Confidence | Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `wan.list` | 1 | `wan.list@official:wans` | `GET wans` | official | any | >=9.0 | yes | doc | yes |

### dpi

| Operation | # | Row | Request | Lane | Surface | Network | Ready | Confidence | Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `dpi.applications.list` | 1 | `dpi.applications.list@official:dpi-applications` | `GET root dpi/applications` | official | any | >=9.0 | yes | doc | yes |
| `dpi.categories.list` | 1 | `dpi.categories.list@official:dpi-categories` | `GET root dpi/categories` | official | any | >=9.0 | yes | doc | yes |

### countries

| Operation | # | Row | Request | Lane | Surface | Network | Ready | Confidence | Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `countries.list` | 1 | `countries.list@official:countries` | `GET root countries` | official | any | >=9.0 | yes | doc | no |

### session

| Operation | # | Row | Request | Lane | Surface | Network | Ready | Confidence | Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `session.login` | 1 | `session.login@legacy:unifi-os` | `POST /api/auth/login` | legacy | unifi-os | any | yes | rec | yes |
| `session.login` | 2 | `session.login@legacy:standalone` | `POST /api/login` | legacy | standalone | any | yes | doc | no |
| `session.login` | 3 | `session.login@legacy:body-token` | `POST /api/auth/login` | legacy | unifi-os | unknown | no (lib-unifi#39) | cli | no |

### detect

| Operation | # | Row | Request | Lane | Surface | Network | Ready | Confidence | Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `detect.root` | 1 | `detect.root@legacy:origin-root` | `GET /` | legacy | any | any | yes | doc | no |
| `detect.status` | 1 | `detect.status@legacy:status` | `GET /status` | legacy | standalone | any | yes | doc | no |
| `detect.status` | 2 | `detect.status@legacy:proxy-status` | `GET /proxy/network/status` | legacy | unifi-os | any | yes | doc | no |
| `detect.sysinfo` | 1 | `detect.sysinfo@legacy:stat-sysinfo` | `GET api/s/{site}/stat/sysinfo` | legacy | any | any | yes | cli | yes |
| `detect.sites` | 1 | `detect.sites@legacy:stat-sites` | `GET api/stat/sites` | legacy | any | any | yes | cli | yes |
| `detect.host` | 1 | `detect.host@legacy:proxy-network` | `GET /proxy/network/api` | legacy | unifi-os | any | yes | rec | no |
| `detect.host` | 2 | `detect.host@legacy:proxy-protect` | `GET /proxy/protect/api` | legacy | unifi-os | any | yes | rec | no |
| `detect.system` | 1 | `detect.system@legacy:api-system` | `GET /api/system` | legacy | unifi-os | any | yes | rec | yes |
| `detect.control` | 1 | `detect.control@legacy:proxy-no-such-app` | `GET /proxy/no-such-app/api` | legacy | unifi-os | any | yes | rec | yes |
| `detect.info` | 1 | `detect.info@legacy:proxy-api-info` | `GET /proxy/network/api/info` | legacy | unifi-os | unknown | no (needs a standalone capture first) | cli | no |
| `detect.info` | 2 | `detect.info@legacy:api-info` | `GET /api/info` | legacy | standalone | unknown | no (needs a standalone capture first) | cli | no |
| `detect.bootstrap` | 1 | `detect.bootstrap@legacy:protect-api-bootstrap` | `GET /proxy/protect/api/bootstrap` | legacy | unifi-os | any | yes | cli | no |
| `detect.bootstrap` | 2 | `detect.bootstrap@legacy:bootstrap` | `GET api/bootstrap` | legacy | standalone | any | yes | cli | no |

### protect

| Operation | # | Row | Request | Lane | Surface | Network | Ready | Confidence | Verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `protect.info` | 1 | `protect.info@legacy:bootstrap` | `GET api/bootstrap` | legacy | any | any | no (out of scope (Protect, served under /proxy/protect/ rather than the session prefix); kept so a later version lifts the row) | cli | no |
| `protect.info` | 2 | `protect.info@legacy:v2-info` | `GET v2/api/site/{site}/info` | legacy | any | any | no (out of scope (Protect, served under /proxy/protect/ rather than the session prefix); kept so a later version lifts the row) | cli | no |
| `protect.camera.patch` | 1 | `protect.camera.patch@legacy:cameras-id` | `PATCH api/cameras/{id}` | legacy | any | any | no (out of scope (Protect, served under /proxy/protect/ rather than the session prefix); kept so a later version lifts the row) | cli | no |
| `protect.camera.reboot` | 1 | `protect.camera.reboot@legacy:cameras-id-reboot` | `POST api/cameras/{id}/reboot` | legacy | any | any | no (out of scope (Protect, served under /proxy/protect/ rather than the session prefix); kept so a later version lifts the row) | cli | no |
| `protect.camera.scale.hd` | 1 | `protect.camera.scale.hd@legacy:cameras-id-hd` | `POST api/cameras/{id}/resolutionScale/HD` | legacy | any | any | no (out of scope (Protect, served under /proxy/protect/ rather than the session prefix); kept so a later version lifts the row) | cli | no |
| `protect.camera.scale.2k` | 1 | `protect.camera.scale.2k@legacy:cameras-id-2k` | `POST api/cameras/{id}/resolutionScale/2K` | legacy | any | any | no (out of scope (Protect, served under /proxy/protect/ rather than the session prefix); kept so a later version lifts the row) | cli | no |
| `protect.camera.scale.4k` | 1 | `protect.camera.scale.4k@legacy:cameras-id-4k` | `POST api/cameras/{id}/resolutionScale/4K` | legacy | any | any | no (out of scope (Protect, served under /proxy/protect/ rather than the session prefix); kept so a later version lifts the row) | cli | no |

<!-- prettier-ignore-end -->
<!-- api-coverage:generated:end -->
