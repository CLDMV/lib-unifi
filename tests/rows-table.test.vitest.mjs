/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/rows-table.test.vitest.mjs
 *	@Date: 2026-12-09T23:32:11-08:00 (1796887931)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T23:35:35-08:00 (1796888135)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { describe, expect, test } from "vitest";
import { ROWS, ROWS_BY_ID, rowsForOp } from "../src/lib/rows/table.mjs";

/** Independent of src/lib/version.mjs: stage 1 must stand on its own. */
const DOTTED = /^\d+(\.\d+)*$/;
const parseVersion = (v) => (DOTTED.test(v) ? v.split(".").map(Number) : null);
const compareVersions = (a, b) => {
	const x = parseVersion(a);
	const y = parseVersion(b);
	for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
		const d = (x[i] ?? 0) - (y[i] ?? 0);
		if (d !== 0) return d;
	}
	return 0;
};

const LANES = ["legacy", "official"];
const KINDS = ["read", "read-command", "create", "update", "delete", "action"];
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const PREFIXES = ["session", "official-site", "official-root", "origin-root"];
const SURFACES = ["unifi-os", "standalone", "any"];
const CONFIDENCE = ["rec", "doc", "cli", "guess"];
const OUTCOMES = ["answered", "empty", "refused", "denied"];

/** Operations the table may carry that no leaf serves. */
const NON_LEAF = /^(session|detect|protect)\./;

const countByOp = () => {
	const counts = new Map();
	for (const row of ROWS) counts.set(row.op, (counts.get(row.op) ?? 0) + 1);
	return counts;
};

describe("row table: shape", () => {
	test("the table and every row are deeply frozen", () => {
		expect(Object.isFrozen(ROWS)).toBe(true);
		expect(Object.isFrozen(ROWS_BY_ID)).toBe(true);
		for (const row of ROWS) {
			expect(Object.isFrozen(row), row.id).toBe(true);
			expect(Object.isFrozen(row.sources), row.id).toBe(true);
			expect(Object.isFrozen(row.evidence), row.id).toBe(true);
			expect(Object.isFrozen(row.compat), row.id).toBe(true);
			expect(Object.isFrozen(row.forms), row.id).toBe(true);
			if (row.network) expect(Object.isFrozen(row.network), row.id).toBe(true);
		}
	});

	test("the id index has a null prototype and holds every row once", () => {
		expect(Object.getPrototypeOf(ROWS_BY_ID)).toBe(null);
		expect(Object.keys(ROWS_BY_ID)).toHaveLength(ROWS.length);
		for (const row of ROWS) expect(ROWS_BY_ID[row.id]).toBe(row);
		expect(ROWS_BY_ID["constructor"]).toBeUndefined();
	});

	test("rows are pure data: no functions anywhere", () => {
		const walk = (value, where) => {
			expect(typeof value, where).not.toBe("function");
			if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, `${where}.${k}`);
		};
		for (const row of ROWS) walk(row, row.id);
	});

	test("every row carries every required field with a legal value", () => {
		for (const row of ROWS) {
			const where = row.id;
			expect(typeof row.id, where).toBe("string");
			expect(row.id.startsWith(`${row.op}@${row.lane}:`), where).toBe(true);
			expect(typeof row.op, where).toBe("string");
			expect(LANES, where).toContain(row.lane);
			expect(typeof row.family, where).toBe("string");
			expect(row.family.length, where).toBeGreaterThan(0);
			expect(KINDS, where).toContain(row.kind);
			expect(METHODS, where).toContain(row.method);
			expect(PREFIXES, where).toContain(row.prefix);
			expect(SURFACES, where).toContain(row.surface);
			expect(Array.isArray(row.forms), where).toBe(true);
			expect(typeof row.batch, where).toBe("boolean");
			expect(["conclusive", "inconclusive"], where).toContain(row.empty);
			expect(typeof row.ready, where).toBe("boolean");
			expect(CONFIDENCE, where).toContain(row.confidence);
			expect(Array.isArray(row.sources), where).toBe(true);
			expect(typeof row.verified, where).toBe("boolean");
			expect(Array.isArray(row.evidence), where).toBe(true);
			expect(Array.isArray(row.compat), where).toBe(true);
			expect(row.blockedBy === null || typeof row.blockedBy === "string", where).toBe(true);
			expect(row.network === null || (typeof row.network === "object" && "min" in row.network && "max" in row.network), where).toBe(true);
			expect(row.os === null || (typeof row.os === "object" && "min" in row.os && "max" in row.os), where).toBe(true);
			// A path may be absent only while the row is not ready (it holds a gap) or when the row is derived (it sends no request of its own).
			expect(typeof row.derived, where).toBe("boolean");
			if (row.path === null) expect(!row.ready || row.derived, where).toBe(true);
			else expect(typeof row.path, where).toBe("string");
		}
	});

	test("ids are unique", () => {
		const ids = ROWS.map((r) => r.id);
		expect(new Set(ids).size).toBe(ids.length);
	});

	test("every operation has at least one row, and rowsForOp returns them in table order", () => {
		const counts = countByOp();
		expect(counts.size).toBeGreaterThan(0);
		for (const [op, n] of counts) {
			const rows = rowsForOp(op);
			expect(rows, op).toHaveLength(n);
			expect(rows.every((r) => r.op === op)).toBe(true);
			expect(rows.map((r) => ROWS.indexOf(r))).toEqual([...rows.map((r) => ROWS.indexOf(r))].sort((a, b) => a - b));
		}
		expect(rowsForOp("no.such.op")).toEqual([]);
	});

	test("the leaves the library serves each have a row on the lane that serves them", () => {
		for (const op of [
			"networks.list",
			"clients.list",
			"devices.list",
			"dns.records.list",
			"sites.list",
			"radius.users.list",
			"admins.list"
		]) {
			expect(rowsForOp(op).length, op).toBeGreaterThan(0);
		}
		expect(rowsForOp("networks.list").map((r) => r.lane)).toEqual(["official", "legacy"]);
	});
});

describe("row table: ranges", () => {
	const ranges = ROWS.flatMap((r) => [
		["network", r],
		["os", r]
	]).filter(([key, r]) => r[key]);

	test("every range parses, and min is below max when both are present", () => {
		for (const [key, row] of ranges) {
			const { min, max } = row[key];
			for (const bound of [min, max]) {
				if (bound !== null) expect(parseVersion(bound), `${row.id} ${key}`).not.toBe(null);
			}
			if (min !== null && max !== null) expect(compareVersions(min, max), `${row.id} ${key}`).toBeLessThan(0);
		}
	});

	test("an official row always has a known network range", () => {
		for (const row of ROWS) if (row.lane === "official") expect(row.network, row.id).not.toBe(null);
	});

	test("an official row never has the session prefix, and a legacy row never has an official prefix", () => {
		for (const row of ROWS) {
			if (row.lane === "official") expect(row.prefix, row.id).not.toBe("session");
			else expect(["official-site", "official-root"], row.id).not.toContain(row.prefix);
		}
	});

	test("batch and forms never share a row", () => {
		for (const row of ROWS) expect(row.batch && row.forms.length > 0, row.id).toBe(false);
	});

	test("table order within an op is newest first where both floors are known", () => {
		for (const op of countByOp().keys()) {
			const known = rowsForOp(op).filter((r) => r.network?.min);
			for (let i = 1; i < known.length; i += 1) {
				expect(
					compareVersions(known[i - 1].network.min, known[i].network.min),
					`${op}: ${known[i - 1].id} before ${known[i].id}`
				).toBeGreaterThanOrEqual(0);
			}
		}
	});
});

describe("row table: provenance", () => {
	test("every row has a source and a confidence, and verified matches the evidence", () => {
		for (const row of ROWS) {
			expect(row.sources.length, row.id).toBeGreaterThan(0);
			for (const s of row.sources) expect(typeof s === "string" && s.length > 0, row.id).toBe(true);
			const answered = row.evidence.some((e) => e.outcome === "answered" || e.outcome === "empty");
			expect(row.verified, row.id).toBe(answered);
			for (const e of row.evidence) {
				expect(OUTCOMES, row.id).toContain(e.outcome);
				expect(typeof e.status, row.id).toBe("number");
				expect(typeof e.surface, row.id).toBe("string");
				expect(typeof e.network, row.id).toBe("string");
				expect(typeof e.ref, row.id).toBe("string");
			}
		}
	});

	test("a row that is not ready says what blocks it, and a ready row does not", () => {
		for (const row of ROWS) {
			if (row.ready) expect(row.blockedBy, row.id).toBe(null);
			else expect(typeof row.blockedBy === "string" && row.blockedBy.length > 0, row.id).toBe(true);
		}
	});

	test("an operation name is a dotted leaf name, or a session, detect or protect op", () => {
		for (const row of ROWS) {
			if (NON_LEAF.test(row.op)) continue;
			expect(row.op, row.id).toMatch(/^[a-z]+(\.[a-z]+)*$/);
		}
	});
});

describe("row table: derived and protect rows", () => {
	test("a derived row sends no request of its own: no path, a read kind, and a confidence that is not doc", () => {
		const derived = ROWS.filter((r) => r.derived);
		expect(derived.map((r) => r.id)).toEqual(["admins.get@legacy:from-list"]);
		for (const row of derived) {
			expect(row.path, row.id).toBe(null);
			expect(row.kind, row.id).toBe("read");
			expect(row.confidence, row.id).not.toBe("doc");
		}
		for (const row of ROWS.filter((r) => !r.derived)) expect(row.path === null && row.ready, row.id).toBe(false);
	});

	test("protect rows: a PATCH is an update, and each says Protect is served under /proxy/protect/, not the session prefix", () => {
		const protect = ROWS.filter((r) => r.op.startsWith("protect."));
		expect(protect).toHaveLength(7);
		expect(ROWS_BY_ID["protect.camera.patch@legacy:cameras-id"].kind).toBe("update");
		for (const row of protect) {
			expect(row.ready, row.id).toBe(false);
			expect(row.blockedBy, row.id).toMatch(/\/proxy\/protect\//);
		}
	});
});

describe("row table: seed content", () => {
	test("the recorded refusals stay as evidence and never narrow a range (ranges change only on a source or a success)", () => {
		const v2User = ROWS_BY_ID["admins.list@legacy:v2-user"];
		expect(v2User.network).toEqual({ min: "7.4", max: null });
		expect(v2User.evidence.some((e) => e.outcome === "refused" && e.status === 404)).toBe(true);
		const restDns = ROWS_BY_ID["dns.records.list@legacy:rest-static-dns"];
		expect(restDns.network).toEqual({ min: null, max: null });
		expect(restDns.evidence.some((e) => e.outcome === "refused" && e.status === 400)).toBe(true);
		const restAdmin = ROWS_BY_ID["admins.list@legacy:rest-admin"];
		expect(restAdmin.evidence.some((e) => e.outcome === "refused" && e.status === 404)).toBe(true);
	});

	test("the rows the design marks not ready are held back with their blocker", () => {
		for (const id of [
			"clients.records@legacy:v2-clients-history",
			"clients.records@legacy:stat-alluser",
			"devices.list@legacy:v2-devices",
			"clients.fixed.ip.set@legacy:v2-client-patch",
			"admins.list@legacy:console-users"
		]) {
			expect(ROWS_BY_ID[id].ready, id).toBe(false);
		}
		expect(ROWS_BY_ID["devices.list@legacy:v2-devices"].blockedBy).toBe(
			"answered 404 in the recording; the singular v2-device row serves this read"
		);
		expect(ROWS_BY_ID["admins.list@legacy:console-users"].blockedBy).toBe("lib-unifi#32");
		expect(ROWS_BY_ID["session.login@legacy:body-token"].blockedBy).toBe("lib-unifi#39");
	});

	test("the admins.list walk order is v2, stat/admin, sitemgr, rest/admin, console", () => {
		expect(rowsForOp("admins.list").map((r) => r.id)).toEqual([
			"admins.list@legacy:v2-user",
			"admins.list@legacy:stat-admin",
			"admins.list@legacy:cmd-sitemgr",
			"admins.list@legacy:rest-admin",
			"admins.list@legacy:console-users"
		]);
		expect(ROWS_BY_ID["admins.list@legacy:cmd-sitemgr"].kind).toBe("read-command");
		expect(ROWS_BY_ID["admins.list@legacy:stat-admin"].empty).toBe("inconclusive");
	});

	test("the radius users rows split on surface and the 7.4 floor", () => {
		expect(rowsForOp("radius.users.list").map((r) => [r.surface, r.network])).toEqual([
			["unifi-os", { min: "7.4", max: null }],
			["unifi-os", { min: null, max: "7.4" }],
			["standalone", { min: null, max: null }]
		]);
		expect(ROWS_BY_ID["radius.users.create@legacy:rest-account"].batch).toBe(true);
		expect(ROWS_BY_ID["clients.fixed.ip.set@legacy:rest-user-id"].forms).toEqual(["with-network-id", "without-network-id"]);
	});

	test("the official-only operations of OFFICIAL_PLANS each have an official row from 9.0", () => {
		for (const op of ["firewall.policies.list", "wlans.get", "hotspot.vouchers.purge", "countries.list", "devices.port.action", "info"]) {
			const rows = rowsForOp(op);
			expect(rows, op).toHaveLength(1);
			expect(rows[0].lane).toBe("official");
			expect(rows[0].network).toEqual({ min: "9.0", max: null });
		}
		expect(ROWS_BY_ID["sites.list@official:sites"].prefix).toBe("official-root");
		expect(ROWS_BY_ID["countries.list@official:countries"].prefix).toBe("official-root");
		expect(ROWS_BY_ID["networks.list@official:networks"].prefix).toBe("official-site");
	});

	test("the two static-DNS buckets are one row with two compat entries", () => {
		expect(ROWS_BY_ID["dns.records.list@legacy:rest-static-dns"].compat).toEqual([
			{ type: "network", bucket: "unifi_os_v1", key: "static_dns_list" },
			{ type: "network", bucket: "legacy", key: "static_dns_list" }
		]);
	});
});
