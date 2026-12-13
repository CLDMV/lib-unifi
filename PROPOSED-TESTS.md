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
