# @cldmv/lib-unifi

UniFi Network client library — one interface over the official UniFi Integration API and the legacy controller API, with a capability probe and dry-run writes. A slothlet API package: `createUnifi` composes the library's own slothlet instance over the package's `api/` and returns that api — the returned object **is** the library's slothlet api. Credentials and config enter through the factory and stay inside the library's own instance (per-instance credential isolation), so any project can use the library. It owns the protocol only — no policy, no Digby concepts.

It covers the whole UniFi **Network** application (Protect cameras and NVRs are out of scope for now — see `docs/api-coverage.md` for the full endpoint inventory and what is skipped):

```js
import { createUnifi } from "@cldmv/lib-unifi";
const unifi = await createUnifi({
	baseUrl: "https://192.0.2.1",
	fetch, // the fetch the library uses; it never opens sockets itself
	credentials: { apiKey, legacy: { username, password } }, // plain values — or a getter/promise, resolved once at compose time
	tls: { spkiPins } // counted on the capabilities report; pinning itself is the injected fetch's business
});
await unifi.capabilities(); // { networks, clients, fixedIp, dns: { records, forward }, official, officialError, tls, version, … }
await unifi.networks.list(); // every network/VLAN: id, name, vlan, cidr, gateway, dhcp { range, leaseSec }, dns { servers, domain }, kind
await unifi.networks.update(id, { dns: ["192.0.2.53"], domain: "homelab.example.com" });
await unifi.clients.list({ active: true }); // mac, ip, hostname, network, fixed — the official list is enriched from the legacy records when both paths serve
await unifi.clients.fixed.ip.set("00:00:5e:00:53:01", "192.0.2.10"); // resolves the MAC to the controller _id first; answers { ok, payloadForm, … }
await unifi.dns.records.list();
await unifi.dns.forward.set({ domain, target }); // the Forward Domain rules
await unifi.devices.list(); // APs, switches, gateways (legacy stat/device or the Integration API)
await unifi.firewall.policies.list(); // the Integration API's firewall surface (zones, ACL rules, traffic matching lists)
await unifi.radius.users.list(); // RADIUS user accounts (legacy surface; profiles on the official one)
await unifi.admins.list(); // controller login accounts (legacy surface)
await unifi.sites.list(); // every site, normalized
```

Every write takes `{ dryRun: true }` and answers the change it would make — `{ dryRun: true, capability, request: { method, url, body } }` — without sending anything, and never carries credentials in the answer.

## The two API paths

The **official Integration API** (`/proxy/network/integration/v1`, an API key created on the console, `X-API-KEY` header) is preferred: sites resolve to their UUID, networks read through `/sites/{siteId}/networks` with the DHCP DNS override in `ipv4Configuration.dhcpConfiguration.dnsServerIpAddressesOverride`, DNS records are `/sites/{siteId}/dns/policies` policies — `FORWARD_DOMAIN` is one of its types — and the firewall, WLAN, device, VPN, WAN, switching and hotspot surfaces are official-only collections. The **legacy controller API** (a local account login: UniFi OS `POST /api/auth/login` with the session cookie and CSRF token, falling back to the legacy `POST /api/login` on `:8443` with the `unifises` cookie) fills in what the official API cannot do: `rest/networkconf` network configs, `stat/sta` clients, the fixed-IP write `PUT rest/user/{id}` (the `stat/user/{mac}` and `stat/device/{mac}` reads send the lowercased MAC with its colons raw, as the community clients do; the fixture shapes come from unifi-cli's source), the static-DNS collection (`v2/api/site/{site}/static-dns` on UniFi OS, `api/s/{site}/rest/static-dns` on older controllers), RADIUS user accounts, admin accounts, switch port profiles, and the `stat/device` inventory.

`capabilities()` probes both and classifies each capability `official | legacy | none`. `dns.forward` is `official` when the official policies endpoint answers (Forward Domain is a policy type there), `legacy` when the legacy static-DNS collection answers **and** the Network application version is known to be 9 or later (Forward Domain needs 9.x), `none` otherwise. The fixed-IP write and the RADIUS/admin/port-profile reads are legacy-only capabilities. The report also says whether the official surface is usable at all (`official`), why not when it isn't (`officialError` — a refused API key is never silent), and how many SPKI pins were configured (`tls.spkiPins`). Neither credential is required at compose time — a dry-run-only caller may compose first; reads and sends fail with typed errors until one path has credentials.

**TLS pinning lives in the caller's fetch.** The library never opens sockets itself, so a caller that needs SPKI pinning binds it into the fetch it hands in; `tls.spkiPins` is only counted on the capability report (the values are not stored or reported anywhere).

## Errors

Credentials never leak: the API key and the legacy account are sealed into per-instance auth closures bound in a module-private registry, keyed by a per-instance handle the instance's context carries (`context.unifi.handle` — a frozen nullary function; the context carries non-secret config only), so nothing the returned api exposes (`context.get()`, `JSON.stringify`, `util.inspect`) reaches a credential value. They are never logged, never put in error messages or thrown objects (an auth failure's error names URLs, not values), never written to disk, and dry-run answers carry no credentials and no session headers. `credentials` may also arrive as a function (sync or async) or a promise — resolved once when the instance composes; nothing is ever read from the environment.

**Instance lifecycle.** Each `createUnifi` call composes its own slothlet instance with its own credentials, session state and registry binding; two instances in one process never share them. `api.slothlet.shutdown()` (or `destroy()`) is **terminal**: the registry entry is closed — an entry captured before the shutdown refuses every dispatch and sends nothing — the credentials and every session are dropped inside the auth closures, and no later `init`, with any token, revives the instance; a fresh `createUnifi()` is the only way back. The refusal covers the in-flight half too: a login or a 401 re-login already on the wire when the shutdown lands is refused at its next await boundary, so no session write, no step-2 password POST, no re-login and no retry goes out after it. It covers the mid-dispatch half as well: a request body or page offset whose caller code (`toJSON`, `toString`) runs the terminal shutdown from inside a dispatch is refused after the body and query-string serialization and before the session or API key is read into the headers, so nothing credentialed — and nothing at all — goes out after the shutdown even then. The lifecycle token itself is not a secret: slothlet hands it to public `lifecycle.on` subscribers too, so a caller holding the composed api (or its context store) can capture it and, with a fake `restart: true`, release and re-bind a **live** instance — an accepted denial-of-service, and one that yields no use of the credentials after a genuine shutdown. With the same token a caller can also end a **live** instance for good: a `shutdown` with `restart` not true runs the terminal path — the token's permanent denial-of-service, the flip side of it never reviving a shut-down instance. A `restart()` after a terminal shutdown resolves but re-binds nothing: the instance stays unbound and the leaves refuse. And when such a stranger pins its own lifecycle token before the factory's init, the poisoned compose fails closed and slothlet logs two `WARNING_LIFECYCLE_HANDLER_ERROR` entries — the genuine init and shutdown refuse by throw against the stranger's token; that noise is an accepted signal, kept loud on purpose. A real `restart()` (`shutdown{restart:true}` → `init`) keeps the credentials, and the binding survives `reload()` and `reload({ keepInstanceID: true })` (that option becomes `reload({ instance: "keep" })` at the slothlet 4.0 bump). Known limitation: after `reload()` on an already-shut-down instance, slothlet emits no `init`, so the library refuses calls — it fails closed rather than reviving the credentials. A composed api that is dropped without a shutdown keeps its binding reachable (slothlet's own context store pins the instance); shutting instances down is the caller's job. Retention: each compose→shutdown cycle keeps about 1 MB of memory — every instance imports its files under its own cache-busted URL and Node never unloads an ES module, so those module records stay resident (slothlet-confirmed, expected on 3.22.1 and next; slothlet#1080 is where it is being documented). The registry entry and the context handle themselves are collected, and the library does not build around the per-instance module cost.

Every failure is a typed error from `src/lib/errors.mjs` — `ConfigError` (factory config), `AuthError` (legacy login; both attempts reported), `ApiError` (a non-2xx answer, or a legacy 2xx answer whose `meta.rc` is `"error"` or a `/v2/api/` body that carries an `errorCode`, so `status` can be a 2xx there; carries the controller's own code), `TransportError` (fetch failures, untrustworthy list pages), `BatchError` (a multi-request batch stopped partway: `created` lists the accepted rows as `{ index, name, _id }` and never the controller's answers, `failedIndex` is the row that failed, the cause is the underlying error; when the cause is a `TransportError` the failed row's state is unknown, so re-list before retrying), `FixedIpWriteError` (`clients.fixed.ip.set` sends the client record's `network_id` when it has one and, when the controller rejects that, retries once with the old `{ fixed_ip, use_fixedip }` payload; the result's `payloadForm` is `"with-network-id"` or `"without-network-id"`, and after a fallback the result's `rejected` carries the first attempt's rejection as `{ form, code, status, controllerCode, message }`, so the fallback is never silent. On the `network_id` lane a rejection, a 404 included, surfaces as `FixedIpWriteError` when both attempts fail, and its `attempts[*].status` carries each attempt's status; the lane with no `network_id` still throws `ApiError`. `attempts` holds no request bodies. A transport error is never retried: the write state is unknown, so it is rethrown as it is. The `network_id` form is unverified against a real controller until the #1 recording), `CapabilityError` (the probed capability is unavailable, with a fix-step hint), `ValidationError` (a bad MAC, IP, domain or patch). `isUnifiError(err, code?)` is the type guard. Result shapes: a write answers `{ ok: true, capability, response }` (a dry run `{ dryRun: true, capability, request }`); the one exception is a multi-row `radius.users.create` on a standalone legacy controller, which sends one request per row and answers `{ ok: true, capability, results: [{ index, response }] }` (a dry run `{ dryRun: true, capability, requests: [...] }`). The library never exits the process.

Requests time out: `timeoutMs` (default 10 s) bounds every read and write, `loginTimeoutMs` (default 8 s) the login attempts, via `AbortSignal.timeout` on each fetch — a hung controller fails a call instead of hanging it.

## Requirements

Node.js `>=24.15.0` at runtime (`engines`) and for the dev toolchain (`devEngines`) — the same floor the CJS shim's `require(esm)` entry needs. From CommonJS:

```js
const createUnifi = require("@cldmv/lib-unifi"); // the factory itself (single-export unwrap)
// or: const { createUnifi } = require("@cldmv/lib-unifi");
```

## In a checkout

Tests run against `src/` through the `lib-unifi-dev` condition (set it once per shell with `export NODE_OPTIONS=--conditions=lib-unifi-dev`, or let the vitest config set it for the workers):

| Run                                                    | Resolves to                                            |
| ------------------------------------------------------ | ------------------------------------------------------ |
| `node app.mjs`                                         | `dist/index.mjs` (`ERR_MODULE_NOT_FOUND` if not built) |
| `NODE_OPTIONS=--conditions=lib-unifi-dev node app.mjs` | `src/index.mjs`                                        |

`npm test` and `npm run coverage` go through `@cldmv/vitest-runner` (`tests/run-vitest.mjs`); the composed-leaf coverage is measured through the query-stripping provider in `.configs/coverage-provider.mjs`. `npm run build` builds `dist/` one file per module (slothlet scans the `api/` tree at runtime, so the build keeps it) and copies `src/index.cjs` verbatim; `npm run test:cjs` composes the built package and `npm run test:dist` runs the vitest suite against `dist/` (`prepack` builds before `npm pack`). Fixtures under `tests/fixtures/` are hand-written from UniFi's published documentation and unifi-cli's source — each fixture's `_source` field names where its shapes come from; no fixture is captured from a live controller. `tests/recorder.mjs` is the maintainer-only helper that reads a live controller and writes scrubbed answers to the gitignored `tmp/fixtures-recorded/` — the committed fixtures stay hand-written, and nothing recorded is ever committed.

## License

Apache-2.0 — see [LICENSE](LICENSE).
