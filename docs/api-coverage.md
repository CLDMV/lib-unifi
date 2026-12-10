# API coverage inventory

Every UniFi **Network** endpoint this library covers — the official Integration API surface (the published reference, developer.ui.com, network **v11.0.97**, 73 operations) and the legacy controller endpoints: the rows unifi-cli carries (`lib/api/map/map.mjs` and the older `lib/endpointMap.mjs`, merged into `src/lib/endpoints.mjs`) plus three rows unifi-cli does not have (`static_dns_*`, `network_config_update`, `client_records`), whose sources are named on their rows. One row per endpoint: the area, the official path, the lib-unifi leaf, and the status.

Scope decisions (the full-scope direction): the whole Network application is in — sites, networks, WLANs, clients, devices (APs, switches, gateways), firewall, DNS, RADIUS, admins, VPN, WAN, switching, hotspot, DPI. **Protect cameras and NVRs are out of scope** for this version (their legacy rows stay in the endpoint table so a later version lifts them; `devices.classify` only recognises them, read-side). Anything in neither unifi-cli nor the official API is skipped and listed below.

Fallback rule: a leaf prefers the official Integration API and falls back to the legacy controller API where unifi-cli covers the row; every dual-path leaf has official-absent / 401 / collection-404 → legacy tests (`tests/fallback.test.vitest.mjs`), and every write takes `{ dryRun: true }` (`tests/dryrun.test.vitest.mjs`).

Numbers: **73 official operations — 72 implemented, 1 skipped** (the reasons are on the rows); **19 legacy rows** — 17 implemented, 2 skipped.

## Sites

| official path   | lib-unifi leaf | status |
| --------------- | -------------- | ------ |
| `GET /v1/sites` | `sites.list`   | done   |

## Networks / VLANs

| official path                                            | lib-unifi leaf    | status                                                                                                                      |
| -------------------------------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/sites/{siteId}/networks`                        | `networks.list`   | done                                                                                                                        |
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

| official path                                        | lib-unifi leaf                                        | status                                                                                             |
| ---------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `GET /v1/sites/{siteId}/clients`                     | `clients.list`                                        | done — enriched from the legacy rest/user records when both paths serve (fixed IPs, network names) |
| `GET /v1/sites/{siteId}/clients/{clientId}`          | `clients.get`                                         | done                                                                                               |
| `POST /v1/sites/{siteId}/clients/{clientId}/actions` | `clients.guest.authorize / clients.guest.unauthorize` | done                                                                                               |

## Devices (APs, switches, gateways)

| official path                                                                   | lib-unifi leaf              | status                                                                                             |
| ------------------------------------------------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------- |
| `GET /v1/sites/{siteId}/devices`                                                | `devices.list`              | done                                                                                               |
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

| source in unifi-cli                                          | lib-unifi leaf                                      | status                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------ | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `detect.mjs` `detectDeviceType` / `detectProtectDeviceType`  | `devices.classify`                                  | done — ap / switch / gateway / camera / nvr / other / unknown; camera and NVR are read-side only (Protect actions stay deferred)                                                                                                                                                                                                          |
| `manifests/deviceManifest.json` and the model stub lists     | `devices.model.lookup`                              | done — a generic catalogue rewritten as data (`src/lib/devices/models.mjs`); the mixed or unverifiable manifest entries were not carried over                                                                                                                                                                                             |
| `extract.mjs` `section` / `NVRSection` / `parseDeviceName`   | `devices.section.parse`, `devices.rules.validate`   | done — as caller-supplied rules; no default convention ships                                                                                                                                                                                                                                                                              |
| `calc.mjs` `targetIP` / `targetNVRIP`                        | `devices.ip.target`                                 | done — as a rule's `ip` block; the result is range-checked                                                                                                                                                                                                                                                                                |
| `lib/api/task/auto-ip.mjs`, `tasks/auto-ip.mjs` (plan half)  | `devices.ip.plan`                                   | done — devices plus `stat/sta` client rows merged by MAC, targets from the caller's rules, diffed against the `rest/user` reservations; every live address occupies; moves ordered, conflicts and cycles reported; no outlier heuristic, no CLI output                                                                                    |
| `lib/api/task/auto-ip.mjs`, `tasks/auto-ip.mjs` (apply half) | `devices.ip.apply`                                  | done — set entries as `clients.fixed.ip.set` writes them, ordered, in batches, re-checked against the reservations, per-entry results, `{ dryRun: true }`; **unverified** against a live controller (inherits the #1 mark); a client reservation, so an adopted AP, switch or gateway can fail                                            |
| `tasks/radius-sync.mjs`                                      | `radius.users.sync.plan`, `radius.users.sync.apply` | done — the CSV parsing stays with the caller; users matched by exact name, attributes diffed, deletes only with `prune`; no password in the plan or any result; whether the controller lists `x_password` is unverified, so an unlistable password is `passwordChanged: "unknown"`; writes go through the unverified v2 batch shapes (#9) |
| `detect.mjs` `dataDetect`, `map.mjs`                         | `—`                                                 | not ported — `dataDetect` is folded into the row reader; `map.mjs` is a CLI-side cache with debug output                                                                                                                                                                                                                                  |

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

| legacy endpoint row (endpoint-table key)                                      | lib-unifi leaf                                                           | status                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stat/sites (sites_list)`                                                     | `sites.list`                                                             | done                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `api/s/{site}/stat/sysinfo (site_info, unifi_os_v1 row)`                      | `capabilities (legacy probe)`                                            | done — unverified: the probe's `version >= 7.4` → `unifi_os_v2` threshold is unifi-cli's heuristic, tracked in #12                                                                                                                                                                                                                                                                                                                                       |
| `api/s/{site}/stat/device (device_list)`                                      | `devices.list`                                                           | done                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `api/s/{site}/stat/device/{id} (device_detail)`                               | `devices.get`                                                            | done — `{id}` is the device's lowercased MAC; a list row's `_id` is resolved to its MAC through `stat/device`                                                                                                                                                                                                                                                                                                                                            |
| `api/s/{site}/stat/device (device_stat)`                                      | `devices.statistics.list`                                                | done — reads the same `stat/device` path as `devices.list` (unifi-cli parity)                                                                                                                                                                                                                                                                                                                                                                            |
| `api/s/{site}/stat/sta (client_list)`                                         | `clients.list`                                                           | done                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `api/s/{site}/stat/user/{id} (client_detail)`                                 | `clients.get`                                                            | done                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `api/s/{site}/rest/user (client_records)`                                     | `clients.list({ active: false }) / clients.fixed.ip.set (id resolution)` | done — not in unifi-cli (it only uses `rest/user/{id}`); source: the community go-unifi client's user list (`s/{site}/rest/user`)                                                                                                                                                                                                                                                                                                                        |
| `api/s/{site}/rest/user/{id} (client_update)`                                 | `clients.fixed.ip.set`                                                   | done — legacy-only write; the official Integration API carries no fixed-IP write. The `network_id` payload form (sent when the client record has one, as Art-of-WiFi and go-unifi do, with one retry on the old `{ fixed_ip, use_fixedip }` payload; the result's `payloadForm` says which form the controller accepted) is **unverified** until the #1 recording shows which form the controller wants (#15, #1)                                        |
| `api/s/{site}/rest/networkconf (network_config)`                              | `networks.list`                                                          | done                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `api/s/{site}/rest/networkconf/{id} (network_config_update)`                  | `networks.get · networks.update`                                         | done — not in unifi-cli (it only reads `rest/networkconf`); source: the Art-of-WiFi UniFi API client's `set_networksettings_base` (PUT `rest/networkconf/{id}`)                                                                                                                                                                                                                                                                                          |
| `v2/api/site/{site}/static-dns · rest/static-dns (static_dns_*)`              | `dns.records.list · dns.forward.list/set`                                | done — not in unifi-cli; `v2/api/site/{site}/static-dns` follows the community go-unifi client's DNS record routes; `rest/static-dns` has no source found and is unverified (#10); the legacy `record_type: "forward"` write is contradicted by go-unifi's 10.4.57 record_type enum (A AAAA CNAME MX NS PTR SOA SRV TXT, no forward), so it is unverified and kept working as built (#13); the generic record writes are official-only (see the DNS row) |
| `v2/api/site/{site}/radius/users · rest/radiususer · rest/account (radius_*)` | `radius.users list/create/update/delete`                                 | done — the v2 batch shapes follow unifi-cli's tasks/radius-sync.mjs and are unverified (#9); on unifi_os_v1 the `rest/radiususer` path and its array body are unifi-cli's and are unverified, no source documents them (#9); the standalone legacy surface uses `rest/account` with one object per request (Art-of-WiFi UniFi API client), not unifi-cli's array body                                                                                    |
| `v2/api/site/{site}/user · rest/admin (admin_list)`                           | `admins.list`                                                            | done — unverified: Art-of-WiFi documents `cmd/sitemgr` `get-admins` and `stat/admin` instead (#11)                                                                                                                                                                                                                                                                                                                                                       |
| `v2/api/site/{site}/user/{id} (admin_detail)`                                 | `admins.get`                                                             | done — UniFi OS v2 surface only (the legacy table carries the list row only); unverified (#11)                                                                                                                                                                                                                                                                                                                                                           |
| `api/s/{site}/rest/portconf (port_config)`                                    | `switching.ports.list`                                                   | done                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `v2/api/site/{site}/device (device_list_mini)`                                | `—`                                                                      | skipped — the slim inventory page the official /devices read supersedes; the row stays in the table                                                                                                                                                                                                                                                                                                                                                      |
| `api/bootstrap · v2/api/site/{site}/info (protect site_info)`                 | `capabilities (the Protect/NVR detection probes)`                        | done — detection only                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `api/cameras/{id} (camera_patch) · camera_reboot · camera_resolution_scale_*` | `—`                                                                      | skipped — Protect is out of scope for this version (the rows stay in the table per PLAN §6.2)                                                                                                                                                                                                                                                                                                                                                            |

## Controller address detection (no endpoint)

Not a controller endpoint: an opt-in helper that guesses the controller's address before `createUnifi` runs, ported from unifi-cli's `getDefaultController` (`lib/controller.mjs`). It reads the host (the routing table or the interface list) and sends no request.

| unifi-cli source                             | lib-unifi export                            | status                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getDefaultController()` (default gateway)   | `detectController({ source: "gateway" })`   | done — a guess, to be confirmed out of band before any credential goes to it (`capabilities()` sends credentials; `identifyController` is the credential-free check). The CLI's `process.exit(1)` and console output are typed `DetectError`s here; the built-in reader is Linux only (`/proc/net/route`), other platforms inject `gateway` |
| `getDefaultController(true)` (`forceBaseIP`) | `detectController({ source: "interface" })` | done — a guess: the `.1` of the first non-internal IPv4 interface (a /24 assumption). The CLI's silent `https://127.0.0.1` fallback is `DETECT_NO_INTERFACE` here; loopback and link-local interfaces are skipped                                                                                                                           |

## Credential-free controller identification (no unifi-cli source)

Not ported from unifi-cli: a check that runs before `createUnifi` and sends no credential, built on the detection requests `src/lib/probe.mjs` already makes after login (`/proxy/network/api`, `/proxy/protect/api`, `redirect: "manual"`) plus the unauthenticated root and `/status` answers community clients use.

| request                                                                           | lib-unifi export                           | status                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /` (200 console, 302 `/manage` standalone)                                   | `identifyController` signals `root-*`      | done — verified: Kane610/aiounifi `check_unifi_os` and its `/manage/` base-href marker, unpoller/unifi `checkNewStyleAPI`, Art-of-WiFi/UniFi-API-client `login`                                                                  |
| `GET /status` (`meta.up`)                                                         | `identifyController` signal `status-meta`  | done — verified: unpoller/unifi `ServerStatus`, Art-of-WiFi/UniFi-API-client `stat_status` (no login on a standalone controller)                                                                                                 |
| `GET /proxy/network/api`, `GET /proxy/protect/api` (a 404 with `Cannot GET /api`) | `identifyController` signals `proxy-*-api` | done — unverified: only unifi-cli's own detection is a source; reported as `verified: false` and listed in the result's `unverified`. Only the console's own 404 matches: a 200, or a page that only mentions the text, does not |

## Areas with no endpoints on either surface

| area                    | status                       | why                                                                                                                                                                                                                                                                                   |
| ----------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Routing (static routes) | **skipped**                  | The Integration API v11 carries no routing endpoints and unifi-cli covers none; when a surface appears, it lifts into `src/api/routing/`                                                                                                                                              |
| Port forwarding         | **skipped**                  | No official endpoint in v11 and no unifi-cli row (unifi-cli's `port_config` is switch port profiles, not port forwarding)                                                                                                                                                             |
| Events / alarms         | **skipped**                  | No official endpoint in v11 and no unifi-cli row                                                                                                                                                                                                                                      |
| DHCP (as its own area)  | **covered through networks** | DHCP has no dedicated endpoints on either surface: the DHCP server, range, leases and DNS overrides ride the network config (`rest/networkconf`'s `dhcpd_*` on legacy, `ipv4Configuration.dhcpConfiguration` on official) — all reachable through `networks.list` / `networks.update` |
| Protect (cameras, NVRs) | **skipped (later version)**  | The Protect application has its own API surface; the legacy `camera_*` rows stay in `src/lib/endpoints.mjs` per PLAN §6.2                                                                                                                                                             |
