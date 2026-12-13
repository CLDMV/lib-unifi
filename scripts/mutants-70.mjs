/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: scripts/mutants-70.mjs
 *	@Date: 2026-12-13T00:00:00-08:00 (1797148800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-13T00:00:00-08:00 (1797148800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The proof's mutation battery (lib-unifi#70 r1 should-fix 1): each mutant breaks one guard in the proof itself or in
 * the browser's launch flags, and the proof's own tests must fail against it — a guard that survives its own mutation proves
 * nothing. Run it after the proof's tests pass on the unmutated tree, with a browser installed: `node scripts/mutants-70.mjs`. Each
 * mutant's test output lands in `tmp/mutants-70/<name>.log` for reading; the working tree is restored after every run, whatever the
 * outcome. The mutants are the review's three: a `waitFor` that never records its failure, the routes-off block deleted, and the
 * WebRTC policy flag changed.
 */

import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TMP = join(root, "tmp", "mutants-70");

/** One mutant: the file it edits, the exact text to find, what replaces it, and why it must be caught. */
const MUTANTS = [
	{
		name: "waitfor-drops-failures",
		file: join(root, "tests", "capture-ui", "proof.mjs"),
		from: "\t\tfailures.push(message);\n\t\treturn false;",
		to: "\t\treturn false;",
		why: "a waitFor that never records its failure lets every timeout pass silently"
	},
	{
		name: "routes-off-block-deleted",
		file: join(root, "tests", "capture-ui", "proof.mjs"),
		from: `\t\tconst listenerCountBefore = listenerRequests.length;
		for (const { name } of ATTEMPTS) {
			const before = proxy.count();
			await attemptInPage(page, name);
			await waitFor(() => proxy.count() > before, EFFECT_TIMEOUT_MS, failures, \`\${name} (routes off): the dead proxy's count never rose\`);
		}
		if (listenerRequests.length !== listenerCountBefore) failures.push("with the routes off, something reached the listener");
		if (proxy.count() === 0) failures.push("the dead proxy saw nothing at all; the attempts prove nothing");`,
		to: "\t\tconst listenerCountBefore = listenerRequests.length;",
		why: "without the routes-off block the proof never shows the requests die at the proxy"
	},
	{
		name: "webrtc-policy-flag-changed",
		file: join(root, "tests", "capture-ui", "browser.mjs"),
		from: '"--force-webrtc-ip-handling-policy=disable_non_proxied_udp"',
		to: '"--force-webrtc-ip-handling-policy=default"',
		why: "without the policy WebRTC may send UDP of its own, which the proof's empty port must catch"
	}
];

let failures = 0;
mkdirSync(TMP, { recursive: true });
for (const mutant of MUTANTS) {
	const original = readFileSync(mutant.file, "utf8");
	const occurrences = original.split(mutant.from).length - 1;
	if (occurrences !== 1) {
		console.error(`${mutant.name}: the mutant's anchor matches ${occurrences} times, not once; fix the anchor`);
		failures++;
		continue;
	}
	try {
		writeFileSync(mutant.file, original.replace(mutant.from, mutant.to));
		const log = join(TMP, `${mutant.name}.log`);
		let caught;
		try {
			execFileSync("npm", ["test", "--", "tests/capture-ui-proof.test.vitest.mjs"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
			caught = false;
		} catch (err) {
			writeFileSync(log, `${err.stdout ?? ""}\n${err.stderr ?? ""}`);
			caught = true;
		}
		if (caught) console.log(`${mutant.name}: caught (the proof's tests fail against it)`);
		else {
			console.error(`${mutant.name}: NOT caught — the proof passed with ${mutant.why}`);
			failures++;
		}
	} finally {
		writeFileSync(mutant.file, original);
	}
}
rmSync(TMP, { recursive: true, force: true });
if (failures > 0) {
	console.error(`${failures} mutant(s) survived`);
	process.exitCode = 1;
} else {
	console.log("every mutant was caught");
}
