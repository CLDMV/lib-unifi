/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/recorder-protect-shapes.test.vitest.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T16:57:51-08:00 (1797123471)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The Protect-only mode's answer summarizer (tests/recorder.mjs `summarizeAnswer`): the field names and types of a
 * JSON answer, with no values at all — except version fields, and only when the value is digits and dots. Objects keyed by an id,
 * a MAC or a name have their keys replaced with `{key}`. All planted values below are documentation values (RFC 2606 / 5737 / 3849
 * / 7042).
 */

import { describe, expect, test } from "vitest";
import { summarizeAnswer } from "./recorder.mjs";

const P = {
	mac: "00:00:5e:00:53:a1",
	ip: "192.0.2.77",
	host: "planted-host.home.arpa",
	person: "Planted Person Name",
	kebabName: "planted-camera-name",
	token: "planted-token-0001",
	stream: "rtsps://planted-stream.example.com:7441/planted",
	hex24: "abcdef0123456789abcdef01",
	hex12: "abcdef012345",
	uuid: "9f8e7d6c-5b4a-4321-8abc-0123456789ab",
	serial: "PLANTED-SERIAL-9"
};
const MARKERS = Object.values(P);

const summary = (body, { contentType = "application/json", status = 200, controlText = null } = {}) =>
	summarizeAnswer({ status, contentType, text: JSON.stringify(body), controlText });

describe("field names and types, no values", () => {
	test("a flat object: every field's type, no field's value", () => {
		const out = summary({ name: P.person, count: 3, enabled: false, nothing: null, empty: "" });
		expect(out.fields).toEqual({ name: "string", count: "number", enabled: "boolean", nothing: "null", empty: "string" });
	});

	test("nested objects and arrays keep their shape; an empty array stays empty", () => {
		const out = summary({
			uplink: { ip: P.ip, mac: P.mac, speed: 1000 },
			rows: [{ a: P.host }, { a: P.host }],
			empty: [],
			deep: { middle: { leaf: P.token } }
		});
		expect(out.fields).toEqual({
			uplink: { ip: "string", mac: "string", speed: "number" },
			rows: [{ a: "string" }],
			empty: [],
			// `deep` is a one-entry map of objects (lib-unifi#69 M2): its one key is replaced like any row-map's, over-hiding on the safe side.
			deep: { "{key}": { leaf: "string" } }
		});
	});

	test("a JSON array body is summarized as its first element's shape", () => {
		const out = summary([{ mac: P.mac, name: P.person }], { contentType: "application/json" });
		expect(out.fields).toEqual([{ mac: "string", name: "string" }]);
	});
});

describe("objects keyed by data have their keys replaced", () => {
	test("an id, a MAC, a bare MAC and a name with a space are data keys", () => {
		const out = summary({
			cameras: { [P.hex24]: { name: P.person } },
			byMac: { [P.mac]: { ip: P.ip } },
			bare: { [P.hex12]: 1 },
			byName: { "Planted Camera Name": { role: "admin" } }
		});
		expect(out.fields.cameras).toEqual({ "{key}": { name: "string" } });
		expect(out.fields.byMac).toEqual({ "{key}": { ip: "string" } });
		expect(out.fields.bare).toEqual({ "{key}": "number" });
		expect(out.fields.byName).toEqual({ "{key}": { role: "string" } });
	});

	test("an object whose values are rows of one shape is keyed by data, whatever its keys look like", () => {
		const out = summary({ bySite: { default: { role: "admin" }, office: { role: "admin" } }, counts: { one: { n: 1 }, two: { n: 2 } } });
		expect(out.fields.bySite).toEqual({ "{key}": { role: "string" } });
		expect(out.fields.counts).toEqual({ "{key}": { n: "number" } });
	});

	test("a flat row of same-typed fields keeps its field names (the sysinfo case)", () => {
		const out = summary({ version: "9.3.43", hostname: P.host, name: P.person, serial: P.serial });
		expect(out.fields).toEqual({ version: "9.3.43", hostname: "string", name: "string", serial: "string" });
	});

	test("mixed keys: the field names stay, the data key is replaced once", () => {
		const out = summary({ name: P.person, [P.mac]: { ip: P.ip }, note: P.token });
		expect(out.fields).toEqual({ name: "string", "{key}": { ip: "string" }, note: "string" });
	});

	test("a single-entry map keyed by a name is replaced too (lib-unifi#69 M2)", () => {
		// Nested under a sibling — the bootstrap's shape — the map's own key is the one replaced.
		const nested = summary({ cameras: { [P.kebabName]: { host: P.host, rtsps: P.stream } }, sites: { count: 2 } });
		expect(Object.keys(nested.fields.cameras)).toEqual(["{key}"]);
		expect(nested.fields.cameras["{key}"]).toEqual({ host: "string", rtsps: "string" });
		// As the whole body, the rule applies at both levels: the field name and the row key are both hidden (the safe side).
		const whole = summary({ users: { [P.host]: { role: "admin" } } });
		expect(whole.fields).toEqual({ "{key}": { "{key}": { role: "string" } } });
	});

	test("a map keyed by names whose values are primitives is the known trade-off: the keys are written (lib-unifi#69 M2)", () => {
		// No shape rule can tell a name→primitive map from a flat row of fields. Nested under a sibling, keys shaped like field
		// names stay, and the mode's README says the owner checks such maps; it is not a claim that nothing needs looking at.
		// (As the whole body, or under a key whose values are all objects, it collapses into `{key}` like any row-map.)
		const roles = summary({ roles: { alice: "admin", bob: "viewer" }, counts: { cameras: 3 } });
		expect(roles.fields.roles).toEqual({ alice: "string", bob: "string" });
		const one = summary({ roles: { alice: "admin" }, counts: { cameras: 3 } });
		expect(one.fields.roles).toEqual({ alice: "string" });
	});

	test("a uuid key, a hyphenated name and a dotted name are data keys too", () => {
		const out = summary({ a: { [P.uuid]: 1 }, b: { [P.kebabName]: 1 }, c: { [P.host]: 1 } });
		expect(Object.keys(out.fields.a)).toEqual(["{key}"]);
		expect(Object.keys(out.fields.b)).toEqual(["{key}"]);
		expect(Object.keys(out.fields.c)).toEqual(["{key}"]);
	});

	test("a key the shape cannot vouch for is replaced, and nothing is thrown on", () => {
		const out = summary({ "": 1, "with space": "s", "UPPER WORD": true, ok_field: 2 });
		expect(Object.keys(out.fields)).toEqual(["{key}", "ok_field"]);
	});
});

describe("version fields are the one value that is written", () => {
	test("digits and dots pass; anything else stays a type", () => {
		const out = summary({ version: "9.3.43", applicationVersion: "9.0.114", protectVersion: "4.1.13", build: "8123" });
		expect(out.fields).toEqual({ version: "9.3.43", applicationVersion: "9.0.114", protectVersion: "4.1.13", build: "string" });
	});

	test("a version key with anything else in it is a type, never the value", () => {
		const out = summary({
			version: "v4.1.13",
			firmwareVersion: "1.2.3.4",
			server_version: "see 203.0.113.9",
			version2: P.serial,
			osVersion: `${P.host}`
		});
		expect(out.fields).toEqual({
			version: "string",
			firmwareVersion: "string",
			server_version: "string",
			version2: "string",
			osVersion: "string"
		});
	});

	test("a version value in a version key is written in a nested object too", () => {
		// A sibling keeps the parent from collapsing into `{key}` (lib-unifi#69 M2), so the nested version rule is visible.
		const out = summary({ app: { version: "4.1.13", name: P.person }, other: { count: 1 } });
		expect(out.fields).toEqual({ app: { version: "4.1.13", name: "string" }, other: { count: "number" } });
	});

	test("a version key holding a number is a type", () => {
		const out = summary({ version: 9.3 });
		expect(out.fields).toEqual({ version: "number" });
	});
});

describe("no planted value reaches the summary", () => {
	test("every marker, as a value or as a data key, is gone from the fields", () => {
		const body = {
			name: P.person,
			host: P.host,
			ip: P.ip,
			mac: P.mac,
			serial: P.serial,
			token: P.token,
			stream: P.stream,
			byId: { [P.hex24]: { note: P.person } },
			byMac: { [P.mac]: { ip: P.ip } },
			byUuid: { [P.uuid]: P.token },
			byName: { [P.kebabName]: P.host, "Planted Camera Name": P.ip },
			rows: [{ note: P.person, mac: P.mac }]
		};
		const out = summary(body);
		const rendered = JSON.stringify(out.fields);
		for (const marker of MARKERS) expect(rendered.includes(marker), `leaked ${marker}`).toBe(false);
	});
});

describe("the summary facts around the fields", () => {
	test("status, media type, start page and equals-control", () => {
		const page = "<!DOCTYPE html><html><head><title>UniFi OS</title></head></html>";
		const control = summarizeAnswer({ status: 200, contentType: "text/html", text: page, controlText: null });
		expect(control).toMatchObject({ http: 200, mediaType: "text/html", startPage: true, equalsControl: null });
		expect(control.fields).toBe(null);
		const same = summarizeAnswer({ status: 200, contentType: "text/html", text: page, controlText: page });
		expect(same.equalsControl).toBe(true);
		const other = summarizeAnswer({ status: 200, contentType: "text/html", text: `${page} `, controlText: page });
		expect(other.equalsControl).toBe(false);
		const refused = summarizeAnswer({ status: 404, contentType: "text/html", text: "Cannot GET /x", controlText: page });
		expect(refused).toMatchObject({ http: 404, startPage: false, equalsControl: false });
	});

	test("a media type's parameters and case do not change the reading; a missing header is null", () => {
		const out = summary({ a: 1 }, { contentType: "Application/JSON; charset=utf-8" });
		expect(out.mediaType).toBe("application/json");
		const bare = summarizeAnswer({ status: 200, contentType: null, text: JSON.stringify({ a: 1 }) });
		expect(bare.mediaType).toBe(null);
		// A headerless body that parses still gives its fields.
		expect(bare.fields).toEqual({ a: "number" });
	});

	test("a media type is written only as type/subtype (letters, digits, .+-); anything else is other (lib-unifi#69 S1)", () => {
		const planted = summary({ a: 1 }, { contentType: `${P.host}; charset=utf-8` });
		expect(planted.mediaType).toBe("other");
		const half = summary({ a: 1 }, { contentType: "application/" });
		expect(half.mediaType).toBe("other");
		const spaced = summary({ a: 1 }, { contentType: "application/json ; charset=utf-8" });
		expect(spaced.mediaType).toBe("application/json");
		const rich = summary({ a: 1 }, { contentType: "application/x-protect-v1.2+json" });
		expect(rich.mediaType).toBe("application/x-protect-v1.2+json");
	});

	test("a body that is not JSON gives no fields and no body text", () => {
		const out = summarizeAnswer({ status: 200, contentType: "application/json", text: "not json at all {{{", controlText: null });
		expect(out.fields).toBe(null);
		expect(JSON.stringify(out)).not.toContain("not json");
	});

	test("an empty body gives no fields", () => {
		const out = summarizeAnswer({ status: 200, contentType: "application/json", text: "   ", controlText: null });
		expect(out.fields).toBe(null);
	});
});
