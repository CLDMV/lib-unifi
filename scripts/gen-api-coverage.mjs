/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: scripts/gen-api-coverage.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T19:24:27-08:00 (1797132267)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Writes the generated section of `docs/api-coverage.md`: the row table and the fallback rule, from `src/lib/rows/table.mjs`
 * (lib-unifi#33). Everything between the two markers is replaced; the rest of the doc is written by hand and left alone.
 *
 * Usage: `npm run docs:coverage`. `tests/api-coverage-doc.test.vitest.mjs` renders the same section and compares it with the committed doc, so
 * a change to the table that is not followed by this script fails the suite.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ROWS } from "../src/lib/rows/table.mjs";
import { DRIVER_OF } from "../src/lib/drivers/index.mjs";
import { OFFICIAL_QUERY_SLOTS } from "../src/lib/rows/plans.mjs";

/** The marker that opens the generated section. */
export const BEGIN =
	"<!-- api-coverage:generated:begin (written by scripts/gen-api-coverage.mjs from src/lib/rows/table.mjs; run `npm run docs:coverage`) -->";

/** The marker that closes the generated section. */
export const END = "<!-- api-coverage:generated:end -->";

const DOC = fileURLToPath(new URL("../docs/api-coverage.md", import.meta.url));

/** The fallback rule, as the walk applies it (`src/lib/walk.mjs`, `src/lib/classify.mjs`). One paragraph per line: markdown soft-wraps. */
const FALLBACK_RULE = [
	"A leaf does not know which route a controller serves. Every operation has one or more rows in the table below, newest first, and one shared walk (`src/lib/walk.mjs`) sends them. It starts at the row that answered last on this instance, else the row whose version range covers the controller, else the newest row, and then tries the rest from newest to oldest. A row marked not ready is listed and reported but never sent.",
	"- **Refusal or terminal.** One classifier (`src/lib/classify.mjs`) decides, for both lanes. A refusal moves the walk to the next row: a 404 or 405, a legacy 400, an official 400 that is not a validation problem, and a legacy 2xx whose body is an error envelope (or a v2 body with an error code) that does not name the session, a permission or the site. Everything else is terminal and is rethrown as it came, with the attempts: a 401 after the one re-login, a 403, any other 4xx, a 5xx, a redirect, a network, timeout or TLS failure, and a shutdown. A later page of a paged read that fails is terminal too: the route has already answered.",
	"- **List reads go official first.** `networks.list`, `clients.list`, `devices.list`, `dns.records.list` and `sites.list` try the official row and then the legacy rows, per call.",
	"- **Id and read-modify-write operations stay in the lane that gave the id.** An official id is a UUID and a legacy one a MAC or an ObjectId, so `get`, `update` and `delete` by id, and the writes that read first, stay in the lane of the list that returned the id, and walk every row of that lane. An id in the other lane's format is refused before anything is sent.",
	"- **A create walks on only a 404 or 405.** A 400 or an error envelope on a create is the controller judging the body, so it is terminal and not applied; the create is never sent to another collection. Updates and deletes walk on a 400 as well.",
	"- **Payload forms and batches.** Inside one row a refused form moves to the next form of the same row (the fixed-IP write tries `with-network-id`, then `without-network-id`), and a 404 or 405 skips the row's remaining forms. A batch walks on its first request only: once one request has answered, the row is pinned, and a later failure is a `BatchError`, never a switch of collection.",
	"- **Empty answers.** On the `admins.list` rows an empty 2xx list is not an answer: the read is admin-only, so a complete list holds at least the caller, and the walk moves on. A row that says where its list is (`devices.list@legacy:v2-device`: the `network_devices` key; `clients.list@legacy:v2-clients-active`: the body itself) gives no answer when that array is missing, and the walk moves on; an empty array there is an empty list. Every other empty list is a real empty list.",
	"- **Fallback rows.** A row whose version range is unknown is never the first choice, so it is reached only after the rows before it refused (any refusal: a 404, a 405, a 400 or an error envelope). `devices.list@legacy:v2-device` and `clients.list@legacy:v2-clients-active` are two: their rows lack what `stat/device` and `stat/sta` have (`port_table` and `config_network` on a device, the client's `_id`), so a fallback row is never remembered as the row to start with (every call asks the main row first, and the report still shows which row answered), and the reads that decide about writes from those rows (`devices.ip.set`, `devices.ip.apply`, `devices.ip.plan`, `clients.fixed.ip.set`) and `topology.build` stay on `stat/device` and `stat/sta` and never read them. The probe's static-DNS and clients verdicts try their rows in the walk's order too, moving on only after a refusal, so a controller with no `stat/sta` is still `clients: legacy` when the v2 row answers; a 401, 403, 5xx, network error or a body that is not a list leaves the verdict `none`.",
	"- **Unavailable only after every row.** When two or more rows were tried and none answered, the call fails with `CAPABILITY_UNAVAILABLE`, carrying every attempt. When exactly one row was tried (every official-only operation has one), that row's own error is rethrown with the attempt. When no row could be tried at all, nothing is sent and the leaf's own refusal is raised.",
	"- **Writes.** A failed write carries `writeState`: `not-applied` after a refusal, a 4xx or a TLS pin failure, `unknown` after a 5xx, a redirect, a timeout, a transport failure or a shutdown after the request was sent, where the controller may have applied it. A write that answered carries `row` and `attempts`. `{ dryRun: true }` sends nothing; it names the row the walk would try first and the order of the rest (`candidates`).",
	"- **Not walked.** The login and detection routes, the probe's own `info` read and the Protect rows belong to the closures and are listed for the record."
];

/** Text for a table cell: no pipes, no line breaks. */
const cell = (text) => String(text).replaceAll("|", "\\|").replaceAll("\n", " ");

/** A row's network range as text. */
function rangeOf(range) {
	if (range === null) return "unknown";
	if (range.min === null && range.max === null) return "any";
	return [range.min !== null ? `>=${range.min}` : null, range.max !== null ? `<${range.max}` : null].filter(Boolean).join(" ");
}

/** A row's request as text: the method and the path template (with the names of its required query parameters), and where the path starts when it is not the session's. */
function requestOf(row) {
	if (row.derived) return "derived from the list read";
	if (row.path === null || row.path === undefined) return "no route known yet";
	const prefix = row.prefix === "official-root" ? "root " : "";
	const slots = row.lane === "official" ? (OFFICIAL_QUERY_SLOTS[row.op] ?? []) : [];
	return `\`${row.method} ${prefix}${row.path}${slots.length > 0 ? `?${slots.join("&")}` : ""}\``;
}

/** The first segment of an operation's name: the group its rows are listed under. */
const groupOf = (op) => op.split(".")[0];

/**
 * The generated section: the markers, the fallback rule and the row table.
 * @param {ReadonlyArray<import("../src/lib/rows/table.mjs").Row>} rows
 * @returns {string}
 */
export function generatedSection(rows) {
	const groups = new Map();
	for (const row of rows) {
		const key = groupOf(row.op);
		if (!groups.has(key)) groups.set(key, []);
		groups.get(key).push(row);
	}
	const operations = new Set(rows.map((row) => row.op)).size;
	const lines = [
		BEGIN,
		"<!-- prettier-ignore-start -->",
		"",
		"## Fallback rule",
		"",
		FALLBACK_RULE[0],
		"",
		...FALLBACK_RULE.slice(1),
		"",
		"## Row table",
		"",
		`Every route the library can send, one row per operation, lane and route: ${rows.length} rows for ${operations} operations. Within an operation the rows are in walk order, newest first. **Network** is the version range the row is known to serve (\`unknown\` is reached only by the walk). **Driver** is the version driver that holds the row (\`<app>/<api>/<name>\`, lib-unifi#63). **Ready** is \`no\` for a row that is kept for the record and not sent yet, with the issue that makes it ready. **Confidence** is the strongest source for the range: \`rec\` a recording, or an answer seen on a real console and cited on the row; \`doc\` a documented route, \`cli\` unifi-cli's own check, \`guess\` unverified. **Verified** means a recording, or an answer seen on a real console and cited on the row, shows the row answering. Paths are relative to the session prefix (legacy) or the site (official), \`root\` meaning the Integration API root.`,
		""
	];
	for (const [group, groupRows] of groups) {
		lines.push(
			`### ${group}`,
			"",
			"| Operation | # | Row | Request | Lane | Surface | Network | Driver | Ready | Confidence | Verified |",
			"| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |"
		);
		const seen = new Map();
		for (const row of groupRows) {
			const order = (seen.get(row.op) ?? 0) + 1;
			seen.set(row.op, order);
			const ready = row.ready ? "yes" : `no${row.blockedBy ? ` (${row.blockedBy})` : ""}`;
			lines.push(
				`| \`${row.op}\` | ${order} | \`${row.id}\` | ${cell(requestOf(row))} | ${row.lane} | ${row.surface} | ${rangeOf(row.network)} | ${DRIVER_OF[row.id] ?? "?"} | ${cell(ready)} | ${row.confidence} | ${row.verified ? "yes" : "no"} |`
			);
		}
		lines.push("");
	}
	lines.push("<!-- prettier-ignore-end -->", END);
	return lines.join("\n");
}

/**
 * Replaces the generated section of a doc with the one the rows give.
 * @param {string} doc the doc's text
 * @param {ReadonlyArray<import("../src/lib/rows/table.mjs").Row>} [rows]
 * @returns {string}
 * @throws {Error} when the doc has no generated section (the markers are the only place the script writes)
 */
export function renderApiCoverage(doc, rows = ROWS) {
	const start = doc.indexOf(BEGIN);
	const end = doc.indexOf(END);
	if (start === -1 || end === -1 || end < start) {
		throw new Error(`docs/api-coverage.md has no generated section: it needs the markers ${BEGIN} and ${END}`);
	}
	return `${doc.slice(0, start)}${generatedSection(rows)}${doc.slice(end + END.length)}`;
}

// Run as `node scripts/gen-api-coverage.mjs`: write the doc in place.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	const current = readFileSync(DOC, "utf8");
	const next = renderApiCoverage(current);
	if (next !== current) writeFileSync(DOC, next);
	process.stdout.write(`${next === current ? "docs/api-coverage.md is up to date" : "docs/api-coverage.md written"}\n`);
}
