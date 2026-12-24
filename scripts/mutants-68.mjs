/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: scripts/mutants-68.mjs
 *	@Date: 2026-12-13T00:00:00-08:00 (1797139200)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-13T00:00:00-08:00 (1797139200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The mutant battery for lib-unifi#68 round 1 (REVIEW-68 S10): applies each mutant that survived the round's targeted tests
 * alone, runs the test files that must catch it, restores the file, and reports caught/survived. Exit 1 when any mutant survives. Run with
 * the repo's own runner, from the repo root: `node scripts/mutants-68.mjs` (it shells out to `npm test -- <files>` per mutant).
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

/** The mutants: each `from` occurs exactly once in `file` (or, for the two same-shaped apply lines, first occurrence is the right one). */
const MUTANTS = [
	{
		name: "#65: a zero weight is dropped",
		file: "src/lib/normalize/dns-record.mjs",
		from: "if (row[field] !== undefined) data[field] = row[field];",
		to: "if (row[field]) data[field] = row[field];",
		tests: ["tests/mutant-battery.test.vitest.mjs"]
	},
	{
		name: "#65: a null the console sent is dropped",
		file: "src/lib/normalize/dns-record.mjs",
		from: "if (row[field] !== undefined) data[field] = row[field];",
		to: "if (row[field] != null) data[field] = row[field];",
		tests: ["tests/mutant-battery.test.vitest.mjs"]
	},
	{
		name: "#66: the too-old refusal says the dns-unread message",
		file: "src/lib/dns.mjs",
		from: '"the Network version the probe read is older than the 9 the Forward Domain record type needs"',
		to: '"the probe could not read the site\'s DNS store, so it does not know whether Forward Domain rules exist"',
		tests: ["tests/mutant-battery.test.vitest.mjs"]
	},
	{
		name: "#68: the meta.rc error envelope's ApiError carries no body",
		file: "src/lib/auth-client.mjs",
		from: "\t\t\t\t\t`${plan.method} ${requestUrl} answered ${res.status} with meta.rc error: ${message}`,\n\t\t\t\t\t{\n\t\t\t\t\t\tmethod: plan.method,\n\t\t\t\t\t\turl: requestUrl,\n\t\t\t\t\t\tbody",
		to: "\t\t\t\t\t`${plan.method} ${requestUrl} answered ${res.status} with meta.rc error: ${message}`,\n\t\t\t\t\t{\n\t\t\t\t\t\tmethod: plan.method,\n\t\t\t\t\t\turl: requestUrl,",
		tests: ["tests/radius-unparseable-answer.test.vitest.mjs"]
	},
	{
		name: "#68: the v2 errorCode ApiError carries no body",
		file: "src/lib/auth-client.mjs",
		from: "{ method: plan.method, url: requestUrl, body }\n\t\t\t\t\t),\n\t\t\t\t\t{ v2ErrorCode }",
		to: "{ method: plan.method, url: requestUrl }\n\t\t\t\t\t),\n\t\t\t\t\t{ v2ErrorCode }",
		tests: ["tests/radius-unparseable-answer.test.vitest.mjs"]
	},
	{
		name: "#68: envelopeError carries no body",
		file: "src/lib/drivers/controller.mjs",
		from: 'new ApiError(200, code, `${row.id} answered 200 with an error ${body.meta?.rc === "error" ? "envelope" : "code"}`, { body }),',
		to: 'new ApiError(200, code, `${row.id} answered 200 with an error ${body.meta?.rc === "error" ? "envelope" : "code"}`),',
		tests: ["tests/mutant-battery.test.vitest.mjs"]
	},
	{
		name: "#68: updateUser's message is not fixed",
		file: "src/lib/radius/ops.mjs",
		from: '"radius.users.update",\n\t\t{ vars: { id }, input: radiusRows(data), confine: CONFINE, unavailable, pin: pinOf("radius.users.update", options.family) },\n\t\t{ dryRun: options?.dryRun === true }\n\t).catch(rethrow);',
		to: '"radius.users.update",\n\t\t{ vars: { id }, input: radiusRows(data), confine: CONFINE, unavailable, pin: pinOf("radius.users.update", options.family) },\n\t\t{ dryRun: options?.dryRun === true }\n\t);',
		tests: ["tests/radius-unparseable-answer.test.vitest.mjs"]
	},
	{
		name: "#68: deleteUser's message is not fixed",
		file: "src/lib/radius/ops.mjs",
		from: '"radius.users.delete",\n\t\t{ vars: { id }, confine: CONFINE, unavailable, pin: pinOf("radius.users.delete", options.family) },\n\t\t{ dryRun: options?.dryRun === true }\n\t).catch(rethrow);',
		to: '"radius.users.delete",\n\t\t{ vars: { id }, confine: CONFINE, unavailable, pin: pinOf("radius.users.delete", options.family) },\n\t\t{ dryRun: options?.dryRun === true }\n\t);',
		tests: ["tests/radius-unparseable-answer.test.vitest.mjs"]
	},
	{
		name: "#68: the cause chain is not fixed",
		file: "src/lib/radius/ops.mjs",
		from: "\t\twalk(current.cause, depth + 1);",
		to: "",
		tests: ["tests/radius-unparseable-answer.test.vitest.mjs"]
	},
	{
		name: "#68: the BatchError message quotes the cause again",
		file: "src/lib/walk.mjs",
		from: "`${label} stopped at row ${index + 1} of ${batchSize}${why}; created before it: ${named}`",
		to: '`${label} stopped at row ${index + 1} of ${batchSize}; created before it: ${named}: ${next.error?.message ?? ""}`',
		tests: ["tests/radius-unparseable-answer.test.vitest.mjs"]
	},
	{
		name: "#68: a stopped batch's applied entries all get answers[0]",
		file: "src/api/radius/users/sync/apply.mjs",
		from: "? { answer: { status: error.answers[index].status ?? null, body: cloneAnswer(error.answers[index].body ?? null) } }",
		to: "? { answer: { status: error.answers[0].status ?? null, body: cloneAnswer(error.answers[0].body ?? null) } }",
		tests: ["tests/radius-unparseable-answer.test.vitest.mjs"]
	},
	{
		name: "#68: a stopped batch's middle answers are not pushed",
		file: "src/lib/walk.mjs",
		from: "\t\t\t\t\tstatuses.push(next.status);\n\t\t\t\t\tanswers.push({ status: next.status, body: cloneBody(next.body) });",
		to: "\t\t\t\t\tstatuses.push(next.status);",
		tests: ["tests/radius-unparseable-answer.test.vitest.mjs"]
	},
	{
		name: "#68: a standalone batch answers every entry with results[0]",
		file: "src/api/radius/users/sync/apply.mjs",
		from: "const answered = sent.results ? sent.results[index] : sent;",
		to: "const answered = sent.results ? sent.results[0] : sent;",
		tests: ["tests/radius-unparseable-answer.test.vitest.mjs"]
	},
	{
		name: "#68: a failed entry's answer.status is always 400",
		file: "src/api/radius/users/sync/apply.mjs",
		from: '\t\tconst answered = isUnifiError(error, "API_ERROR")\n\t\t\t? { status: error.status ?? null, body: error.body ?? null }',
		to: '\t\tconst answered = isUnifiError(error, "API_ERROR")\n\t\t\t? { status: 400, body: error.body ?? null }',
		tests: ["tests/radius-unparseable-answer.test.vitest.mjs"]
	},
	{
		name: "#68 r2: a standalone batch's every result status is statuses[0]",
		file: "src/lib/crud.mjs",
		from: "status: result.statuses[index]",
		to: "status: result.statuses[0]",
		tests: ["tests/write-answer-statuses.test.vitest.mjs"]
	},
	{
		name: "#68 r2: an applied update's answer.status is hard-coded to 200",
		file: "src/api/radius/users/sync/apply.mjs",
		from: "answer: { status: done.status ?? null, body: cloneAnswer(done.response ?? null) }",
		to: "answer: { status: 200, body: cloneAnswer(done.response ?? null) }",
		tests: ["tests/write-answer-statuses.test.vitest.mjs"]
	},
	{
		name: "#68 r2: an applied delete's answer.status is hard-coded to 200",
		file: "src/api/radius/users/sync/apply.mjs",
		from: 'const done = await deleteUser(entry.id, { dryRun: false, family });\n\t\t\tsettle(entry, { status: "applied", answer: { status: done.status ?? null, body: cloneAnswer(done.response ?? null) } });',
		to: 'const done = await deleteUser(entry.id, { dryRun: false, family });\n\t\t\tsettle(entry, { status: "applied", answer: { status: 200, body: cloneAnswer(done.response ?? null) } });',
		tests: ["tests/write-answer-statuses.test.vitest.mjs"]
	},
	{
		name: "#68 r2: the official 405 is dropped from the too-old rule",
		file: "src/lib/probe.mjs",
		from: "(policies.status === 404 || policies.status === 405)",
		to: "(policies.status === 404)",
		tests: ["tests/forward-reason-pins.test.vitest.mjs"]
	},
	{
		name: "#68 r2: a legacy store found after an official 403 keeps the official reason",
		file: "src/lib/probe.mjs",
		from: '\t\t\t\tresult.dns.forward = "legacy";\n\t\t\t\t// A store was found: no reason stands (the official half\'s dns-unread said the official policies endpoint refused).\n\t\t\t\tresult.dns.forwardReason = null;',
		to: '\t\t\t\tresult.dns.forward = "legacy";\n\t\t\t\t// A store was found: no reason stands (the official half\'s dns-unread said the official policies endpoint refused).',
		tests: ["tests/forward-reason-pins.test.vitest.mjs"]
	},
	{
		name: "#68 r2: forwardReasonOf loses its version-too-old branch",
		file: "src/lib/probe.mjs",
		from: '\tif (!Number.isNaN(num) && num < versionNumber(FORWARD_DOMAIN_SINCE)) return "version-too-old";\n',
		to: "",
		tests: ["tests/forward-reason-pins.test.vitest.mjs"]
	},
	{
		name: "#68 r2: the official transport never writes the status box",
		file: "src/lib/auth-client.mjs",
		from: "\t\t// The response's real status goes to the walk's status box (see answer-status.mjs) before the body is read.\n\t\tif (statusBox) statusBox.status = res.status;\n",
		to: "",
		tests: ["tests/write-answer-statuses.test.vitest.mjs"]
	}
];

// The union of the test files, run unmutated first: a red baseline (a broken npm ci, an environment failure) would make every
// mutant look "caught". A mutant's own output goes to tmp/mutants-68/<n>.log, so "caught" is never the only evidence.
const files = [...new Set(MUTANTS.flatMap((mutant) => mutant.tests))];

mkdirSync("tmp/mutants-68", { recursive: true });
try {
	execFileSync("npm", ["test", "--", ...files], { stdio: ["ignore", "pipe", "pipe"] });
} catch (err) {
	writeFileSync("tmp/mutants-68/baseline.log", `${err.stdout ?? ""}${err.stderr ?? ""}`);
	console.error("battery: the unmutated tests are not green — see tmp/mutants-68/baseline.log; no mutant was run");
	process.exit(1);
}
console.log(`baseline green: ${files.length} test files, unmutated`);

for (const [index, mutant] of MUTANTS.entries()) {
	const path = mutant.file;
	const original = readFileSync(path, "utf8");
	if (!original.includes(mutant.from)) {
		console.error(`SKIP ${mutant.name}: its anchor is not in ${path} any more — update the battery`);
		process.exitCode = 1;
		continue;
	}
	writeFileSync(path, original.replace(mutant.from, mutant.to));
	let output;
	let caught;
	try {
		output = execFileSync("npm", ["test", "--", ...mutant.tests], { stdio: ["ignore", "pipe", "pipe"] }).toString();
		caught = false;
	} catch (err) {
		output = `${err.stdout ?? ""}${err.stderr ?? ""}`;
		caught = true;
	}
	writeFileSync(path, original);
	writeFileSync(`tmp/mutants-68/${index + 1}.log`, output);
	console.log(`${caught ? "caught" : "SURVIVED"}  ${mutant.name}  (${mutant.tests.join(" ")})`);
	if (!caught) process.exitCode = 1;
}
console.log(process.exitCode === 1 ? "battery: FAILED — a mutant survived" : "battery: every mutant caught");
