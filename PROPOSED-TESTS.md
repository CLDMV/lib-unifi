# PROPOSED-TESTS.md — proposed changes to existing tests

Changes to existing tests and test helpers land only with an approved line (file, old text, new text, reason).
This file records what a build needed, or that it needed nothing.

## Build `#59` (wip/glm-libunifi-59) — no proposal

No existing test or helper needed a change. The build adds `discoverController` (src/lib/discover.mjs, a new file), two
answer rules the design's kind decision explicitly needs in `src/lib/drivers/unifi-os/console.mjs` (`isManagePage`,
`isStatusShape` — the latter moved out of `identify.mjs`'s private copy, behaviour identical), and exports
`identify.mjs`'s request plumbing for `discover.mjs` to share. `identifyController` itself is untouched beyond the
export keywords and the two rule imports; its #61 fix was already on dev2.

Proof: `git diff 59d8732..HEAD -- tests/` touches only the two NEW test files (`tests/discover.test.vitest.mjs`,
`tests/discover-tls.test.vitest.mjs`), and the targeted regression run passes unmodified — identify (4 files),
unifi-os-console, tls-pins, tls-integration, tls-inflight, timeout-range, config-redaction, dropped-stream-error,
detect-host, detect-host-apps (16 files, 392 tests, exit 0), plus `npm run test:cjs` against the built dist.

## Build `#58` (wip/glm-libunifi-58) — six files, eight lines, all from the two behaviour changes the design states

The build adds the report's `applications` block and the Protect-only device. The design (DESIGN-59 §"In the capabilities report") requires
two changes that existing tests pin the old shape of: `detectCheck` returns what the read got instead of `null` ("The detection helpers have
to return what they got instead of `null` for this"), and a UniFi OS probe sends one uncredentialed application round (the control, Network,
Protect, Access) plus, when the comparison leaves Protect unknown, the Protect bootstrap read. Eight lines in six files need the sign-off;
nothing else in the existing suite moved (3890 of 3898 tests pass unmodified).

1. `tests/auth-client-drop-body.test.vitest.mjs:60` — a 500 on the sysinfo detection read now answers the outcome, not `null`:
   - old: `expect(await entry.call("detect.sysinfo", { table: "legacy" })).toBeNull();`
   - new: `expect(await entry.call("detect.sysinfo", { table: "legacy" })).toMatchObject({ data: null, body: null, status: 500, got: "5xx" });`
   - reason: `detectCheck`'s return shape changed from `{ data, body } | null` to `{ data, body, status, got }` (#58); the release
     assertions on the same test (`seen.cancelled`) are untouched and still pass.
2. `tests/drop-body-node-stream.test.vitest.mjs:64` — same shape change, same fixture (a 500):
   - old: `expect(await entry.call("detect.sysinfo", { table: "legacy" })).toBeNull();`
   - new: `expect(await entry.call("detect.sysinfo", { table: "legacy" })).toMatchObject({ data: null, body: null, status: 500, got: "5xx" });`
3. `tests/dropped-stream-error.test.vitest.mjs:52` and `:66` — same shape change; the name says "answers null":
   - old (line 52): `test("legacy detection check: the non-2xx answer's late error is swallowed and the check still answers null", async () => {`
   - new (line 52): `test("legacy detection check: the non-2xx answer's late error is swallowed and the check answers no data", async () => {`
   - old (line 66): `expect(result).toBeNull();`
   - new (line 66): `expect(result).toMatchObject({ data: null, body: null, status: 500, got: "5xx" });`
4. `tests/legacy-body-cap.test.vitest.mjs:75` and `:79` — a detection read over the body cap now answers `got: "failed"`:
   - old (line 75): `test("a detection check over the limit is cut off and answers null", async () => {`
   - new (line 75): `test("a detection check over the limit is cut off and answers no data", async () => {`
   - old (line 79): `expect(await entry.call("detect.sysinfo", { table: "legacy" })).toBeNull();`
   - new (line 79): `expect(await entry.call("detect.sysinfo", { table: "legacy" })).toMatchObject({ data: null, body: null, status: null, got: "failed" });`
5. `tests/helpers/context-snapshot-wire.mjs` — the probe's request list on a UniFi OS login gains the application round (control, Network,
   Protect, Access) and the Protect bootstrap read the block sends when the comparison leaves Protect unknown (here the control is answered
   by the mock's default 404, so it is not a start page). Two entries change, in `WIRE.legacy["networks.list"].wire` and
   `WIRE.both["networks.list"].wire`, identically:
   - old: `"GET /proxy/network/api": 1,`
   - new:
     ```js
     "GET /proxy/access/api": 1,
     "GET /proxy/network/api": 2,
     "GET /proxy/no-such-app/api": 1,
     "GET /proxy/protect/api": 1,
     "GET /proxy/protect/api/bootstrap": 1,
     ```
6. `tests/probe-static-dns-families.test.vitest.mjs:120` — the whole-probe request list gains the same five reads, appended in send order
   after `"GET /proxy/network/api/s/default/stat/sta"`:
   - new list entries: `"GET /proxy/no-such-app/api"`, `"GET /proxy/network/api"`, `"GET /proxy/protect/api"`, `"GET /proxy/access/api"`,
     `"GET /proxy/protect/api/bootstrap"`.
