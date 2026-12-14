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

## Build `#68` round 1 (wip/glm-libunifi-68-r1) — two lines, APPLIED on the branch

The round fixes #66's Forward Domain reasons and makes `dns.forward.set` refuse the same way `dns.forward.list` does (built from
`forwardReason`). Two existing tests pinned the old behaviour; the branch's first push shipped them red on purpose (the lines were
recorded here, unapplied), and the fresh review required landing them — applied as proposed:

1. `tests/dns.test.vitest.mjs` (was :198) — `dns.forward.set`'s refusal on a 7.3 controller is now the shared `forwardListUnavailable`
   refusal (reason-carrying), whose hint is the console update alone: `reason: "version-too-old"` and
   `hint: "the console update is a step for the operator"` replace `hint: expect.stringContaining("9.x")`. Reason: `dns.forward.set` and
   `dns.forward.list` refuse the same way, built from `forwardReason` (review S4); the shared refusal's `version-too-old` hint no longer
   carries the "9.x" wording (it moved into the message, as it always was on the list side).
2. `tests/version-refresh-previous.test.vitest.mjs` (was :317) — after the retry, `forwardReason` is recomputed from the merged report:
   `expect(retried.dns).toEqual({ ...refreshed.dns, forwardReason: "dns-unread" })` replaces `expect(retried.dns).toEqual(refreshed.dns)`.
   Reason: review S5 — the kept dns block must not keep the refresh's `version-unread` reason once the retry read the version; the
   verdicts themselves are still the refresh's (the store got worse), only the reason is recomputed.

## Build `#63` step 7a (wip/glm-libunifi-63-step7a) — proposal (sign-off lines; the step stops here)

The step implements the closure changes (status read before the body is parsed; a 200 whose text is not JSON throws
`TRANSPORT_BODY_NOT_JSON` carrying the route, the status and `bodyKind`; the official error message no longer quotes a page) and
the data check (`row.valid` per route, the `wrong-data` outcome, also in the probe: wrong data leaves the API open). The design's
existing-tests column marks the lines below sign-off; none is applied. Each entry records the exact pinned line, the new value the
build produces, and the reason. Nothing else in the 122-file targeted run broke (the step's own new tests,
`tests/data-check.test.vitest.mjs`, are green).

### Sign-off lines (the design's table)

1. `tests/errors.test.vitest.mjs:219-228` — "an unparseable body is a TransportError"
   Old: `await expect(unifi.clients.list()).rejects.toMatchObject({ code: "TRANSPORT_BODY_UNPARSEABLE" });`
   New: `await expect(unifi.clients.list()).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });` — both clients rows answer the
   page, each attempt is `wrong-data` with errorCode `TRANSPORT_BODY_NOT_JSON`, and the walk exhausts. Rename the test to match ("a 200
   page is wrong data, and the call is unavailable").
   Reason: the closure changes — a 200 whose text is not JSON is wrong data on a read, not an unreadable body; the walk moves on.

2. `tests/devices-ip-apply-nonlist-records.test.vitest.mjs:104-122` — "on the first read, before any write: still rejects and nothing is written"
   Old: rejects `{ name: "TransportError", code: "TRANSPORT_BODY_UNPARSEABLE", message: "the records read answered with something that is not a list" }`.
   New: rejects `{ code: "CAPABILITY_UNAVAILABLE" }` (attempts: `clients.records@legacy:rest-user (wrong data)`). The reads and
   writes-nothing assertions stay.
   Reason: a non-list body on the records read is wrong data now; the walk's clear error is what surfaces.

3. `tests/devices-ip-apply-nonlist-records.test.vitest.mjs:85-101` — "on the re-read before step 2, after step 1 wrote: no throw, step 1's result is kept, the read failure is reported"
   Old: `result.readError` matches `{ name: "TransportError", code: "TRANSPORT_BODY_UNPARSEABLE", message: "the records re-read answered with something that is not a list" }`.
   New: `result.readError` matches `{ name: "CapabilityError", code: "CAPABILITY_UNAVAILABLE" }`. The applied/notAttempted/results
   shape stays exactly as pinned.
   Reason: same as 2.

4. `tests/devices-ip-apply-nonlist-records.test.vitest.mjs:125-146` — "a string body on the re-read before step 2, after step 1 wrote: one PUT, the read failure is reported" (`write: "device-config"`)
   Old: readError `TRANSPORT_BODY_UNPARSEABLE` as in 3.
   New: readError `{ code: "CAPABILITY_UNAVAILABLE" }`. The one PUT and the result shape stay.
   Reason: same as 2.

5. `tests/devices-ip-apply-first-read-list.test.vitest.mjs:104-131` — the client-reservation and device-config "the first rest/user read is not a list" families (48 parametrized cases)
   Old: `await expect(...apply(...)).rejects.toMatchObject(REFUSAL)` with `REFUSAL = { name: "TransportError", code: "TRANSPORT_BODY_UNPARSEABLE", message: "the records read answered with something that is not a list" }`.
   New: `await expect(...apply(...)).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" })`. The reads/writes counts and the
   sends-nothing assertions stay.
   Reason: same as 2 — the first read is a wrong-data read and the walk exhausts the ready rows.

6. `tests/walk.test.vitest.mjs:917-925` — "admins.list: a later row with data wins over an earlier empty one"
   Old: stat-admin answers `{ data: [] }` (empty), cmd-sitemgr answers `{ data: [{ name: "doc-admin" }] }`, and `out.row.id` is
   cmd-sitemgr.
   New: the walk answers `CAPABILITY_UNAVAILABLE` — the `{ name }` row has no `_id`, so it is wrong data now; the message reads
   `tried admins.list@legacy:v2-user (404), admins.list@legacy:stat-admin (empty), admins.list@legacy:cmd-sitemgr (wrong data),
admins.list@legacy:rest-admin (empty)`. Alternative that keeps the test's ordering intent unchanged: give the fake answer the
   required field (`{ data: [{ _id: "a1" }] }`) — then the test passes as written and the wrong-data walk is pinned by the step's new
   `tests/data-check.test.vitest.mjs` instead.
   Reason: the design's table — a list where no row has the required field is wrong.

7. `tests/walk.test.vitest.mjs:927-936` — "admins.list on Network 9.3: v2-user covers and goes first"
   Old: v2-user answers `{ data: [{ name: "doc-admin" }] }` and is the row that answered.
   New: same two options as 6 (the fake answer gains an `_id`, or the walk is unavailable with
   `tried admins.list@legacy:v2-user (wrong data), ...`).
   Reason: same as 6.

8. `tests/probe-static-dns-families.test.vitest.mjs:153-158` — "v2 answers with no body and rest would answer: verdict none, family null, only the one GET"
   Old: `caps.dns` is `{ records: "none", forward: "none", family: null }` and exactly one static-dns GET is sent.
   New: `caps.dns` is `{ records: "legacy", forward: "legacy", family: "static-dns:rest" }` and two static-dns GETs are sent (v2, then
   rest). Rename ("v2 answers with no body: the check asks rest").
   Reason: a null body on the v2 records row is wrong data; wrong data leaves the API open and the check asks the next family, which
   answers with right data and is named.

9. `tests/probe-clients-fallback.test.vitest.mjs:149-160` — the four "%s from v2 is no list: the verdict stays none" cases
   Old: `expect((await unifi.capabilities()).clients).toBe("none")`.
   New: `expect((await unifi.capabilities()).clients).toBe("legacy")` — the verdict opens (wrong data leaves the API open; no family is
   named for clients). Rename ("... the verdict is legacy: wrong data leaves the API open").
   Reason: the design's probe rule.

### Further proposals (breaks the sign-off list does not cover)

10. `tests/errors.test.vitest.mjs:82` — the parseOfficialError pin
    Old: `expect(parseOfficialError("<html>502</html>")).toEqual({ code: null, message: "<html>502</html>" });`
    New: `expect(parseOfficialError("<html>502</html>")).toEqual({ code: null, message: null });`
    Reason: the official API's error message no longer quotes a page; the fallback is an empty message and the caller's own method, url
    and status carry the report.

11. `tests/devices-ip-apply-first-read-list.test.vitest.mjs:155-171` — "a null body on the re-read before step 2 is a readError, not a refusal" (past the design's 101-121 range)
    Old: `result.readError` matches `{ name: "TransportError", code: "TRANSPORT_BODY_UNPARSEABLE", message: "the records re-read answered with something that is not a list" }`.
    New: `result.readError` matches `{ name: "CapabilityError", code: "CAPABILITY_UNAVAILABLE", message: "clients.records is unavailable: tried clients.records@legacy:rest-user (wrong data)" }`.
    Reason: a null body on the records read is wrong data now; the re-read's failure is the walk's clear error.

12. `tests/devices-ip-apply-first-read-list.test.vitest.mjs:199-207` — "devices.ip.plan on null body: fixedKnown null" (the `["null", "null", true]` case)
    Old: a null rest/user body reads as no records and `plan.fixedKnown` is `true`.
    New: the records read is wrong data, so the plan does not claim the fixed records are known: `plan.fixedKnown` is `false` (the
    param becomes `["null", "null", false]`, label updated). The plan still returns and writes nothing.
    Reason: the design's table — `null` where a list should be is wrong; whether null is right for a read is decided by the data check.

13. `tests/devices-ip-apply-first-read-list.test.vitest.mjs:212-218` — "clients.fixed.ip.set still reads a null rest/user body as no records"
    Old: the dry-run set rejects `{ status: 404 }`.
    New: it rejects `{ code: "CAPABILITY_UNAVAILABLE" }` (attempts: `clients.records@legacy:rest-user (wrong data)`). Rename ("a null
    rest/user body is wrong data: the set refuses before any write").
    Reason: same as 12.

14. `tests/rows-drivers.test.vitest.mjs:35-41` — the captured-table snapshot
    Old: `tests/fixtures/rows-snapshot.json` rows for the eleven legacy rows carry no `valid`.
    New: the same rows carry `valid` exactly as the drivers state it — `clients.list@legacy:stat-sta` and
    `clients.records@legacy:rest-user` and `devices.list@legacy:stat-device`: `{ list: "data", row: { mac: "mac" } }`;
    `clients.list@legacy:v2-clients-active`: `{ list: "$", row: { id: "string" } }`; `devices.list@legacy:v2-device`:
    `{ list: "network_devices", row: { _id: "string" } }`; `dns.records.list@legacy:v2-static-dns` and
    `dns.records.list@legacy:rest-static-dns`, `admins.list@legacy:v2-user`, `admins.list@legacy:stat-admin`,
    `admins.list@legacy:cmd-sitemgr`, `admins.list@legacy:rest-admin`: `{ list: "data", row: { _id: "string" } }`. No regeneration
    script exists for this fixture, so the eleven entries are updated by hand in the same shape.
    Reason: the rows now state what their answer can't do without; the snapshot is the capture of the table.

15. `tests/audit-r3-device-get.test.vitest.mjs:35-43` — "a list answer that is not an array falls through instead of throwing"
    Old: stat/device answers `{ meta: { rc: "ok" } }` and devices.get resolves the id through the v2 detail and answers the device row.
    New: devices.get rejects `{ code: "CAPABILITY_UNAVAILABLE" }` — the odd list answer is wrong data now, the devices.list walk
    exhausts (stat-device wrong data, v2-device 404), and the detail read is never reached. Rename ("a list answer that is not an array
    is wrong data: the read is unavailable instead of throwing").
    Reason: the design's table — no list where it should be is wrong. The TypeError guard the test was written for is unaffected: the
    odd answer can no longer reach the reader.

### Not a 7a break — pre-existing on the step-6 branch (surfaced, no proposal written)

`tests/lifecycle.test.vitest.mjs` — the two r8 S-2 sweep tests ("sweep, fresh call (login then send)" and "sweep, 401 → re-login →
retry") fail on `wip/glm-libunifi-63-step6` (8fe08c6) itself: `login`'s post-step-1 boundary fires for no k in the sweep. They pass on
dev2 (324c3ef, before step 6), and they fail identically with and without the 7a changes — the step-6 move of the login attempts into
the UniFi OS drivers shifted the microtask layout the sweep's k windows pin. 7a touches no login code, so this is step-6's to fix or
propose against; it is recorded here because neither step's targeted run had included the file.
