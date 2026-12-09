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
await unifi.networks.update(id, { dns: ["192.0.2.53"], domain: "lan.example.com" });
await unifi.clients.list({ active: true }); // mac, ip, hostname, network, fixed — the official list is enriched from the legacy records when both paths serve
await unifi.clients.fixed.ip.set("00:00:5e:00:53:01", "192.0.2.10"); // resolves the MAC to the controller _id first; answers { ok, payloadForm, … }
await unifi.dns.records.list();
await unifi.dns.forward.set({ domain, target }); // the Forward Domain rules
await unifi.devices.list(); // APs, switches, gateways (legacy stat/device or the Integration API)
await unifi.devices.classify(row); // { kind: "ap" | "switch" | "gateway" | "camera" | "nvr" | "other" | "unknown", source, product, … } — pure, no request
await unifi.firewall.policies.list(); // the Integration API's firewall surface (zones, ACL rules, traffic matching lists)
await unifi.radius.users.list(); // RADIUS user accounts (legacy surface; profiles on the official one)
await unifi.admins.list(); // controller login accounts (legacy surface)
await unifi.sites.list(); // every site, normalized
```

Every write takes `{ dryRun: true }` and answers the change it would make — `{ dryRun: true, capability, request: { method, url, body } }` — without sending anything, and never carries credentials in the answer.

## Finding the controller (opt-in, a guess)

`createUnifi` always needs an explicit `baseUrl`, and it never looks for one. A caller that has none can ask `detectController` for a candidate first. It is a separate named export, it sends no request, and it only reads the host's routing table or interface list:

```js
import { createUnifi, detectController } from "@cldmv/lib-unifi";
const { baseUrl, source } = await detectController(); // { baseUrl: "https://192.0.2.1", source: "gateway" }
// The answer is a guess. Show it to the user and get a yes before any credential goes to it.
if (await userConfirms(baseUrl)) {
	const unifi = await createUnifi({ baseUrl, fetch: pinnedFetch, credentials }); // a fetch that pins the controller's SPKI refuses a wrong host
}
```

- **Do not use `capabilities()` to confirm the guess.** It is the credentialed probe: with an API key its first request is `GET /info` with the key, and with a legacy account its first step is the login POST with the password. A wrong guess (an ISP router, another device on the LAN) would receive them. Controllers mostly serve self-signed certificates, so a caller's `fetch` often does not verify the host either. Confirm the address with the user, or out of band, before any credential goes to it, or hand `createUnifi` a `fetch` that pins the controller's SPKI. For a check that sends no credential at all, use `identifyController` (next section).
- `source: "gateway"` (the default) uses the host's default IPv4 gateway. `source: "interface"` uses the `.1` of the first non-internal IPv4 interface ("first" is the order `os.networkInterfaces()` reports). Loopback, link-local (`169.254/16`), multicast and broadcast addresses are never returned, from either variant.
- `.1` is the first three octets plus 1, whatever the netmask: it is a /24 convention, not computed from the network. A host that is itself `x.y.z.1` gets its own address back.
- `port` defaults to 443 and takes an integer from 1 to 65535; the port is left out of `baseUrl` when it is 443.
- Failure is a typed `DetectError` (`DETECT_NO_GATEWAY`, `DETECT_GATEWAY_INVALID`, `DETECT_NO_INTERFACE`, `DETECT_READ_FAILED`, `DETECT_UNSUPPORTED_PLATFORM`), and a bad option is a `ValidationError` (`DETECT_PORT_INVALID`, `DETECT_SOURCE_INVALID`, `DETECT_READER_INVALID`). It never falls back to a loopback address, never exits the process and never logs.
- The built-in gateway reader reads Linux's `/proc/net/route`, in the host's byte order. On any other platform pass your own reader: `detectController({ gateway: async () => "192.0.2.1" })`. `networkInterfaces` is injectable the same way (the `os.networkInterfaces()` shape), which is also how the tests run without touching the real host.

## Confirming an address before any credential goes to it

`identifyController` is the credential-free check: it tells you whether an address looks like a UniFi controller, and which kind, without sending a cookie, an API key, a password or a CSRF token. Like `detectController` it is a named export of the entry, not an api leaf, because it runs before `createUnifi`.

```js
import { createUnifi, detectController, identifyController } from "@cldmv/lib-unifi";
const { baseUrl } = await detectController();
const found = await identifyController({ baseUrl, fetch: pinnedFetch, timeoutMs: 5000 });
// { kind: "unifi-os", evidence: [{ signal: "root-ok", path: "/", status: 200, matched: true, verified: true }, ...], unverified: ["proxy-network-api"] }
if (found.kind === "unifi-os" || found.kind === "standalone") {
	const unifi = await createUnifi({ baseUrl, fetch: pinnedFetch, credentials });
}
```

- `kind` is `"unifi-os"` (a UniFi OS console), `"standalone"` (a standalone Network application), `"not-unifi"` (the address answered over HTTP and nothing looked like UniFi) or `"unknown"` (the answers were inconclusive: the address was unreachable or timed out, a server error, a 401/403 on the console paths, or a redirect to `/manage` that `/status` did not confirm). A network failure is `kind: "unknown"`, not a throw. `"not-unifi"` is a judgement from absence, so treat it as "do not send credentials here" rather than proof. A console whose proxy answers `/proxy/network/api` and `/proxy/protect/api` with a login wall (401/403) reads as `unknown`, and that is expected: only the console's own 404 for an unknown path matches.
- **A matching `kind` only shows that the address looks like UniFi, not that it is your controller.** Every signal is public, so any host can answer like one. Only a `fetch` that pins the controller's SPKI, or the user's own confirmation of the address, proves which host it is.
- Every request is a `GET` with `redirect: "manual"`, a timeout (`timeoutMs`, default 10000) and no credential. Each body is read through a 64 KiB limit, and both the wait for the response and every body read are tied to the timeout, so a host that never answers, or sends headers and then stalls or trickles, ends as `unknown` even when your `fetch` does not honour the signal. Releasing a body is never waited for. A response object that has no body stream (a fetch-like that only offers `text()`) is read through `text()` and cut to 64 KiB after it has been loaded whole, so the limit does not cap what such a fetch buffers. A response flagged `redirected`, or an opaque redirect, means the `fetch` followed a redirect anyway: that answer is `unknown` (`error: "Redirected"`). At most three requests are made, in this order: `GET /`, then either `GET /proxy/network/api` and `GET /proxy/protect/api` (a 200 root without the `/manage/` base href) or `GET /status` (any other root answer). A standalone starting page that names `/manage/` ends the check after one request.
- `evidence` lists each request in order as `{ signal, path, status, matched, verified }` (plus `error`, the failure class, when no answer came). No body or header value is returned.
- **Verified and unverified signals.** `root-ok`, `root-manage-page`, `root-redirect-manage` and `status-meta` follow community clients (Kane610/aiounifi, unpoller/unifi, Art-of-WiFi/UniFi-API-client). The console's `Cannot GET /api` answer on `/proxy/network/api` and `/proxy/protect/api` is taken from unifi-cli's own detection only (it matches a 404 whose body is exactly `Cannot GET /api`, or Express's error page holding it in a `<pre>`; a 200, or a page that only mentions the text, does not match): no community client or Ubiquiti document states it, so those signals carry `verified: false` and are listed in `unverified`. A `"unifi-os"` result always rests on one of them. A 200 on those paths does not match, because any catch-all site answers 200.
- A caller that pins the controller's SPKI passes that same `fetch` here, so a wrong host is refused before it can answer. Bad input (`baseUrl` missing, with a path, query, userinfo or plain http; `fetch` missing) is a `ConfigError` thrown before anything is sent. Any other option, such as a `credentials` object copied from a `createUnifi` config, is ignored and never sent.

## Device classification and naming rules

`devices.classify(row)` says what kind of device a row is, for a row from either lane (a legacy `stat/device` row or an Integration API device row), and sends nothing to the controller: `{ kind, source, id, product, model, lane, mac, ip, name }` (`id` is the row's own id, the official UUID or the legacy `_id`, which an uplink reference names). `kind` is `ap`, `switch`, `gateway`, `camera`, `nvr`, `other` (a recognised product outside those, such as a Cloud Key) or `unknown`; camera and NVR classification is read-side only (the Protect actions stay deferred). `source` names the rule that answered, in this order: the legacy `type` (`uap`, `usw`, `ugw`, `udm`, `uxg`, `ucg`; the controller's own answer; `ubb`, a building-to-building bridge, is `other` because it is a point-to-point link that serves no clients, so AP naming rules never re-address it), a Protect row's `modelKey`, the model table, a name-prefix pattern on the model, then the official `features` (`gateway`, then `switching` alone, then `accessPoint` alone). The features come last because a gateway with LAN ports that is not in the table yet advertises `switching`; the `gateway` feature key is unverified (the Integration API reference documents `switching` and `accessPoint` only, the repo's hand-written gateway fixture carries `gateway`). The legacy lane supplies `mac`, `ip`, `name`, the `model` short code and `type`; the official lane supplies `macAddress`, `ipAddress`, `name`, the `model` product name and `features`, and no `type`. `devices.model.lookup("U7PG2")` reads one entry of the model table (generic Ubiquiti catalogue data: product names and, where known, the short codes a legacy controller reports; the codes were cross-checked against a community model list and only the three seen in a published client library's fixtures are marked `verified`). The lookup is by lane because a legacy code can be a newer product's name (`U7LR` is the UAP-AC-LR code, `U7-LR` a WiFi 7 AP): a legacy row's `model` is looked up as a code and then as a name, an official row's as a name and then as a code, and `devices.model.lookup(model, { lane: "legacy" | "official" })` does the same. Which spelling each lane really carries (a short code or a product name; whether a legacy row's ucore block holds names) is unverified, which is why each lane falls back to the other map; the lane's own map wins, so `U7LR` stays the AC-LR on a legacy row and `U7-LR` the WiFi 7 AP on an official one.

A site's device naming convention and the target-IP calculation are site specific, so they are input. The library ships no default rules. A rules object lists section patterns and how a match becomes an address:

```js
const rules = {
	sections: [
		{
			id: "camera", // unique; names the rule in results
			pattern: "\\bPOD(?<pod>\\d{1,3})\\.(?<slot>\\d{1,2})\\b", // a JS regular expression source
			flags: "i", // optional: i m s u
			first: "pod", // optional: the capture (a name or a 1-based index) read as the first number, 0-255
			second: "slot", // optional: the capture read as the second number
			aliases: { X: 100 }, // optional: a capture string that stands for a number
			appliesTo: ["camera", "ap"], // optional: only for these device kinds
			ip: { third: "first", fourth: "second", fourthOffset: 40 } // optional: "first" | "second" | a literal 0-255
		}
	],
	ip: { prefix: "from-current" } // optional: "from-current" (the first two octets of the device's own address; the default) or "a.b"
};
await unifi.devices.rules.validate(rules); // { ok: true, rules: 1 }, or a VALIDATION_RULES_INVALID error naming the path
await unifi.devices.section.parse("POD100.07 Lobby", rules, { kind: "camera" }); // { rule: "camera", first: 100, second: 7, groups: { pod: "100", slot: "07" }, rest: "Lobby", … } or null
await unifi.devices.ip.target(row, rules, { offsets: { camera: 40 } }); // { ip: "198.51.100.47", rule: "camera", section, reason: null }
```

Rules are tried in order and the first match wins. A capture that is not a number 0-255 (and not an alias) skips the rule rather than yielding NaN. `devices.ip.target` answers `ip: null` with a `reason` (`no-name`, `name-too-long`, `no-section`, `pattern-timeout`, `rule-has-no-ip`, `no-current-ip`, `out-of-range`) when no valid address can be derived: the host octet must land on 1-254 (a /24 host octet is assumed), and `options.offsets` overrides a rule's `fourthOffset` by rule id. The patterns are compiled from data the caller passes, so they run under two guards. A scanner checks them when the rules are validated, and it checks exactly this: the pattern is at most 200 characters, the flags are `i`, `m`, `s` or `u` (no `g`/`y`), the pattern compiles, and it has no risky repeated group. A repeated group is a group followed by `*`, `+`, `{n,}`, `{n,m}` with m above 1, or `{n}` with n above 1; a group followed by `?`, `{0,1}` or `{1}` runs at most once and is not a repeat. A repeated group is risky, and rejected, when its body contains a quantifier (`*`, `+`, `?`, `{n,}` or `{n,m}`), a nested group or a `|`; the one exception is a fixed `{n}` with n up to 5 over a body that has only bounded quantifiers (no `*`, `+` or `{n,}`, no group, no `|`). So `(\w+\s?)+$` and `(a|aa)+$` are refused, while `(\d{2})+X`, `^(\d{1,3}|X)-Z`, `CAM(?:-\d+)?` and `(\d{1,3}\.){3}\d{1,3}` pass. Characters in a character class and escaped characters are text; `\p{..}`, `\u{..}` and `\k<..>` count as one token only with the `u` flag (`\k<..>` also when the pattern declares a named group). The scanner does not catch the rest, such as a chain of optional atoms (`.?.?.?`), large ranged quantifiers or several unbounded quantifiers in an unanchored pattern; those are slow, not rejected.

The time limit is what bounds them. The matching of one name against the applicable rules runs in a single call into a reused `node:vm` context with a timeout, so `options.timeoutMs` (default 50, an integer from 10 to 1000, on `devices.section.parse` and `devices.ip.target`) is the budget for the whole name, not for each rule. If it runs out, the answer is unknown: the search stops at the rule at which it stopped (the one running, or the next one if the budget ran out between rules) and no later rule is tried; a match that finishes after the budget ran out is also reported as a timeout (a later, looser rule answering would make the result depend on how loaded the machine is). Nothing is thrown. `devices.ip.target` answers `ip: null` with `reason: "pattern-timeout"` and names the rule in `rule` and `skipped`; `devices.section.parse` returns null, and `{ detail: true }` returns `{ section, skipped }`. The worst case for a pass over many devices is `timeoutMs` times the number of devices (500 devices at 50 ms is 25 s of blocked event loop if every name hits the limit), in blocks of at most `timeoutMs`. A row name over 256 characters is `reason: "name-too-long"` from `devices.ip.target` (so one odd device does not abort a batch); `devices.section.parse` throws `VALIDATION_NAME_TOO_LONG`. Rules belong to the operator, not to an untrusted party.

Errors are `ValidationError`s with these codes: `VALIDATION_RULES_INVALID` (a bad rules object, naming the path), `VALIDATION_ROW_REQUIRED` (not a device row), `VALIDATION_NAME_REQUIRED` and `VALIDATION_NAME_TOO_LONG` (the name), and `VALIDATION_OFFSET_INVALID` (an offset that is not an integer, or `options.offsets` that is not an object) and `VALIDATION_TIMEOUT_INVALID` (`options.timeoutMs` outside 10 to 1000). What the controller returns for a device (`type` values beyond those listed, `features` keys beyond `switching` and `accessPoint`, whether a UDM-class gateway's row carries `switch_caps` or radio fields) is not settled by the public documentation; the mapping is built from the Integration API reference, the community clients' enums and fixtures, and unifi-cli's source, and an unrecognised value is `unknown`, never guessed.

## The two API paths

The **official Integration API** (`/proxy/network/integration/v1`, an API key created on the console, `X-API-KEY` header) is preferred: sites resolve to their UUID, networks read through `/sites/{siteId}/networks` with the DHCP DNS override in `ipv4Configuration.dhcpConfiguration.dnsServerIpAddressesOverride`, DNS records are `/sites/{siteId}/dns/policies` policies — `FORWARD_DOMAIN` is one of its types — and the firewall, WLAN, device, VPN, WAN, switching and hotspot surfaces are official-only collections. The **legacy controller API** (a local account login: UniFi OS `POST /api/auth/login` with the session cookie and CSRF token, falling back to the legacy `POST /api/login` on `:8443` with the `unifises` cookie) fills in what the official API cannot do: `rest/networkconf` network configs, `stat/sta` clients, the fixed-IP write `PUT rest/user/{id}` (the `stat/user/{mac}` and `stat/device/{mac}` reads send the lowercased MAC with its colons raw, as the community clients do; the fixture shapes come from unifi-cli's source), the static-DNS collection (`v2/api/site/{site}/static-dns` on UniFi OS, `api/s/{site}/rest/static-dns` on older controllers), RADIUS user accounts, admin accounts, switch port profiles, and the `stat/device` inventory.

`capabilities()` probes both and classifies each capability `official | legacy | none`. `dns.forward` is `official` when the official policies endpoint answers (Forward Domain is a policy type there), `legacy` when the legacy static-DNS collection answers **and** the Network application version is known to be 9 or later (Forward Domain needs 9.x), `none` otherwise. The fixed-IP write and the RADIUS/admin/port-profile reads are legacy-only capabilities. The report also says whether the official surface is usable at all (`official`), why not when it isn't (`officialError` — a refused API key is never silent), and how many SPKI pins were configured (`tls.spkiPins`). Neither credential is required at compose time — a dry-run-only caller may compose first; reads and sends fail with typed errors until one path has credentials.

**TLS pinning lives in the caller's fetch.** The library never opens sockets itself, so a caller that needs SPKI pinning binds it into the fetch it hands in; `tls.spkiPins` is only counted on the capability report (the values are not stored or reported anywhere).

## Errors

Credentials never leak: the API key and the legacy account are sealed into per-instance auth closures bound in a module-private registry, keyed by a per-instance handle the instance's context carries (`context.unifi.handle` — a frozen nullary function; the context carries non-secret config only), so nothing the returned api exposes (`context.get()`, `JSON.stringify`, `util.inspect`) reaches a credential value. They are never logged, never put in error messages or thrown objects (an auth failure's error names URLs, not values), never written to disk, and dry-run answers carry no credentials and no session headers. `credentials` may also arrive as a function (sync or async) or a promise — resolved once when the instance composes; nothing is ever read from the environment.

**Instance lifecycle.** Each `createUnifi` call composes its own slothlet instance with its own credentials, session state and registry binding; two instances in one process never share them. `api.slothlet.shutdown()` (or `destroy()`) is **terminal**: the registry entry is closed — an entry captured before the shutdown refuses every dispatch and sends nothing — the credentials and every session are dropped inside the auth closures, and no later `init`, with any token, revives the instance; a fresh `createUnifi()` is the only way back. The refusal covers the in-flight half too: a login or a 401 re-login already on the wire when the shutdown lands is refused at its next await boundary, so no session write, no step-2 password POST, no re-login and no retry goes out after it. It covers the mid-dispatch half as well: a request body or page offset whose caller code (`toJSON`, `toString`) runs the terminal shutdown from inside a dispatch is refused after the body and query-string serialization and before the session or API key is read into the headers, so nothing credentialed — and nothing at all — goes out after the shutdown even then. The lifecycle token itself is not a secret: slothlet hands it to public `lifecycle.on` subscribers too, so a caller holding the composed api (or its context store) can capture it and, with a fake `restart: true`, release and re-bind a **live** instance — an accepted denial-of-service, and one that yields no use of the credentials after a genuine shutdown. With the same token a caller can also end a **live** instance for good: a `shutdown` with `restart` not true runs the terminal path — the token's permanent denial-of-service, the flip side of it never reviving a shut-down instance. A `restart()` after a terminal shutdown resolves but re-binds nothing: the instance stays unbound and the leaves refuse. And when such a stranger pins its own lifecycle token before the factory's init, the poisoned compose fails closed and slothlet logs two `WARNING_LIFECYCLE_HANDLER_ERROR` entries — the genuine init and shutdown refuse by throw against the stranger's token; that noise is an accepted signal, kept loud on purpose. A real `restart()` (`shutdown{restart:true}` → `init`) keeps the credentials, and the binding survives `reload()` and `reload({ keepInstanceID: true })` (that option becomes `reload({ instance: "keep" })` at the slothlet 4.0 bump). Known limitation: after `reload()` on an already-shut-down instance, slothlet emits no `init`, so the library refuses calls — it fails closed rather than reviving the credentials. A composed api that is dropped without a shutdown keeps its binding reachable (slothlet's own context store pins the instance); shutting instances down is the caller's job. Retention: each compose→shutdown cycle keeps about 1 MB of memory — every instance imports its files under its own cache-busted URL and Node never unloads an ES module, so those module records stay resident (slothlet-confirmed, expected on 3.22.1 and next; slothlet#1080 is where it is being documented). The registry entry and the context handle themselves are collected, and the library does not build around the per-instance module cost.

Every failure is a typed error from `src/lib/errors.mjs` — `ConfigError` (factory config; a `baseUrl` that carries userinfo is refused, and no `CONFIG_BASE_URL_*` message echoes the userinfo, so a logged error never holds the password), `DetectError` (controller address detection found nothing usable, see above), `AuthError` (legacy login; both attempts reported), `ApiError` (a non-2xx answer, or a legacy 2xx answer whose `meta.rc` is `"error"` or a `/v2/api/` body that carries an `errorCode`, so `status` can be a 2xx there; carries the controller's own code), `TransportError` (fetch failures, untrustworthy list pages), `BatchError` (a multi-request batch stopped partway: `created` lists the accepted rows as `{ index, name, _id }` and never the controller's answers, `failedIndex` is the row that failed, the cause is the underlying error; when the cause is a `TransportError` the failed row's state is unknown, so re-list before retrying), `FixedIpWriteError` (`clients.fixed.ip.set` sends the client record's `network_id` when it has one and, when the controller rejects that, retries once with the old `{ fixed_ip, use_fixedip }` payload; the result's `payloadForm` is `"with-network-id"` or `"without-network-id"`, and after a fallback the result's `rejected` carries the first attempt's rejection as `{ form, code, status, controllerCode, message }`, so the fallback is never silent. On the `network_id` lane a rejection, a 404 included, surfaces as `FixedIpWriteError` when both attempts fail, and its `attempts[*].status` carries each attempt's status; the lane with no `network_id` still throws `ApiError`. `attempts` holds no request bodies. A transport error is never retried: the write state is unknown, so it is rethrown as it is. The `network_id` form is unverified against a real controller until the #1 recording), `CapabilityError` (the probed capability is unavailable, with a fix-step hint), `ValidationError` (a bad MAC, IP, domain or patch). `isUnifiError(err, code?)` is the type guard. Result shapes: a write answers `{ ok: true, capability, response }` (a dry run `{ dryRun: true, capability, request }`); the one exception is a multi-row `radius.users.create` on a standalone legacy controller, which sends one request per row and answers `{ ok: true, capability, results: [{ index, response }] }` (a dry run `{ dryRun: true, capability, requests: [...] }`). The library never exits the process.

Requests time out: `timeoutMs` (default 10 s) bounds every read and write, `loginTimeoutMs` (default 8 s) the login attempts, via `AbortSignal.timeout` on each fetch — a hung controller fails a call instead of hanging it.

## Requirements

Node.js `>=24.15.0` at runtime (`engines`) and for the dev toolchain (`devEngines`) — the same floor the CJS shim's `require(esm)` entry needs. From CommonJS:

```js
const { createUnifi, detectController, identifyController } = require("@cldmv/lib-unifi"); // the entry has three exports, so require() gives the namespace (`.default` is createUnifi)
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
