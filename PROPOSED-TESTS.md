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
