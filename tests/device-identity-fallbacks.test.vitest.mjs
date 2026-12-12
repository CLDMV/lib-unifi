/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/device-identity-fallbacks.test.vitest.mjs
 *	@Date: 2026-12-11T19:00:00-08:00 (1797044400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-11T22:55:26-08:00 (1797058526)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { readDevice as read } from "../src/lib/devices/row.mjs";
import { classifyDevice } from "../src/lib/devices/classify.mjs";
import { normalizeMac } from "../src/lib/normalize/client.mjs";
import { repairedIpv4 } from "../src/lib/ipv4.mjs";

// CLDMV/lib-unifi#37: the identity fields unifi-cli fell back to. Hand-written rows only: documentation MACs (RFC 7042) and
// documentation addresses (RFC 5737).
const mac = (n) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const fixture = (path) => JSON.parse(readFileSync(new URL(`./fixtures/${path}`, import.meta.url), "utf8")).data;

/** With the fallbacks on (what `devices.classify` and `topology.build` ask for); `readDevice` alone reads today's fields only. */
/** `classifyDevice` with the later fallbacks on (what `devices.classify` and `topology.build` ask for). */
const classifyOn = (row) => classifyDevice(row, { fallbacks: true });
const readDevice = (row) => read(row, { fallbacks: true });

describe("readDevice: MAC fallbacks (unverified: unifi-cli, no recording yet)", () => {
	test.each(["mac_address", "system_mac", "client_mac"])("a row that carries only %s gives its MAC", (field) => {
		expect(readDevice({ [field]: mac(1).toUpperCase() }).mac).toBe(mac(1));
	});
	test("the order is mac_address, system_mac, client_mac", () => {
		expect(readDevice({ client_mac: mac(3), system_mac: mac(2), mac_address: mac(1) }).mac).toBe(mac(1));
		expect(readDevice({ client_mac: mac(3), system_mac: mac(2) }).mac).toBe(mac(2));
	});
	test("a field that is not a MAC is skipped, not returned", () => {
		expect(readDevice({ mac_address: "not-a-mac", system_mac: mac(2) }).mac).toBe(mac(2));
		expect(readDevice({ mac_address: "not-a-mac", system_mac: 7, client_mac: "" }).mac).toBeNull();
	});
	test("today's fields win: macAddress, mac and the ucore mac come first", () => {
		expect(readDevice({ macAddress: mac(1), mac_address: mac(9) }).mac).toBe(mac(1));
		expect(readDevice({ mac: mac(2), system_mac: mac(9) }).mac).toBe(mac(2));
		expect(readDevice({ unifi_device_info_from_ucore: { mac: mac(3) }, client_mac: mac(9) }).mac).toBe(mac(3));
	});
});

describe("readDevice: the fallbacks are opt-in, and say where the MAC came from", () => {
	test("by default only today's fields are read", () => {
		expect(read({ client_mac: mac(1), system_mac: mac(2), mac_address: mac(3), host: "192.0.2.9" })).toMatchObject({
			mac: null,
			macFrom: null,
			ip: null
		});
	});
	test("macFrom is fields for today's fields and fallback for the later ones", () => {
		expect(read({ mac: mac(1) }, { fallbacks: true })).toMatchObject({ mac: mac(1), macFrom: "fields" });
		expect(read({ client_mac: mac(1) }, { fallbacks: true })).toMatchObject({ mac: mac(1), macFrom: "fallback" });
		expect(read({ name: "x" }, { fallbacks: true })).toMatchObject({ mac: null, macFrom: null });
	});
});

describe("readDevice: IP fallback `host` (unverified)", () => {
	test("an IPv4 host gives the ip, in canonical form", () => {
		expect(readDevice({ host: " 192.0.2.010 " }).ip).toBe("192.0.2.10");
	});
	test("a hostname in host never becomes the ip", () => {
		expect(readDevice({ host: "device.example.com" }).ip).toBeNull();
		expect(readDevice({ host: "2001:db8::1" }).ip).toBeNull();
		expect(readDevice({ host: 7 }).ip).toBeNull();
	});
	test("ipAddress and ip win over host", () => {
		expect(readDevice({ ipAddress: "192.0.2.1", host: "192.0.2.9" }).ip).toBe("192.0.2.1");
		expect(readDevice({ ip: "192.0.2.2", host: "192.0.2.9" }).ip).toBe("192.0.2.2");
	});
});

describe("serial and the ucore product_line (unverified)", () => {
	test("serial is the row's own, then the ucore serial, and never the MAC", () => {
		const ucore = { serial: "DOC-UCORE-1" };
		expect(readDevice({ serial: " DOC-ROW-1 ", unifi_device_info_from_ucore: ucore, mac: mac(1) }).serial).toBe("DOC-ROW-1");
		expect(readDevice({ unifi_device_info_from_ucore: ucore, mac: mac(1) }).serial).toBe("DOC-UCORE-1");
		expect(readDevice({ mac: mac(1) }).serial).toBeNull();
		expect(readDevice({ client_mac: mac(2) }).serial).toBeNull();
		expect(readDevice({ serial: 12345 }).serial).toBeNull();
	});
	test("devices.classify answers a serial only when the row has one of its own", () => {
		expect(classifyOn({ mac: mac(1), type: "usw", serial: "DOC-1" }).serial).toBe("DOC-1");
		expect(classifyOn({ mac: mac(1), type: "usw", unifi_device_info_from_ucore: { serial: "DOC-2" } }).serial).toBe("DOC-2");
		expect("serial" in classifyOn({ mac: mac(1), type: "usw" })).toBe(false);
		expect("serial" in classifyOn({ client_mac: mac(1), type: "usw" })).toBe(false);
		expect("serial" in classifyOn({ mac: mac(1), type: "usw", serial: 7 })).toBe(false);
	});
	test("product_line is read from the ucore block only", () => {
		expect(readDevice({ unifi_device_info_from_ucore: { product_line: "unifi-protect", device_state: 1 } })).toMatchObject({
			productLine: "unifi-protect"
		});
		expect("deviceState" in readDevice({})).toBe(false);
		expect(readDevice({ product_line: "PROTECT" }).productLine).toBeNull();
	});
	test("a Protect row nothing else could place is a camera or a recorder, source product-line", () => {
		const ucore = { product_line: "unifi-protect" };
		expect(classifyOn({ mac: mac(1), model: "Doc Cam G4 Bullet", unifi_device_info_from_ucore: ucore })).toMatchObject({
			kind: "camera",
			source: "product-line"
		});
		expect(classifyOn({ mac: mac(2), model: "Doc Network Video Recorder", unifi_device_info_from_ucore: ucore })).toMatchObject({
			kind: "nvr",
			source: "product-line"
		});
	});
	test("the product-line step is off unless asked for: classifyDevice alone answers as it did", () => {
		const row = { mac: mac(1), model: "Doc Cam G4 Bullet", unifi_device_info_from_ucore: { product_line: "unifi-protect" } };
		expect(classifyDevice(row)).toMatchObject({ kind: "unknown", source: null });
		expect(classifyDevice(row, { fallbacks: true })).toMatchObject({ kind: "camera", source: "product-line" });
		expect("macFrom" in classifyDevice({ client_mac: mac(2), type: "uap" })).toBe(false);
		expect(classifyDevice({ client_mac: mac(2), type: "uap" }, { fallbacks: true })).toMatchObject({ mac: mac(2), macFrom: "fallback" });
	});
	test("without a Protect product line the same rows stay unknown", () => {
		expect(classifyOn({ mac: mac(1), model: "Doc Cam G4 Bullet" }).kind).toBe("unknown");
		expect(classifyOn({ mac: mac(1), model: "Doc Cam G4 Bullet", unifi_device_info_from_ucore: { product_line: "network" } }).kind).toBe(
			"unknown"
		);
	});
	test("a Protect row whose model carries no camera or recorder token stays unknown", () => {
		expect(classifyOn({ mac: mac(1), model: "Doc Sensor", unifi_device_info_from_ucore: { product_line: "unifi-protect" } }).kind).toBe(
			"unknown"
		);
	});
	test("the model table and the patterns still win over the product line", () => {
		const ucore = { product_line: "unifi-protect" };
		expect(classifyOn({ mac: mac(1), model: "UVC-G4-Doc", unifi_device_info_from_ucore: ucore })).toMatchObject({
			source: "model-pattern"
		});
		expect(classifyOn({ mac: mac(1), type: "usw", unifi_device_info_from_ucore: ucore })).toMatchObject({
			kind: "switch",
			source: "type"
		});
	});
	test("chimes, readers and other accessories with a camera token are not cameras; a doorbell camera is", () => {
		const ucore = { product_line: "unifi-protect" };
		const kind = (model) => classifyOn({ mac: mac(1), model, unifi_device_info_from_ucore: ucore }).kind;
		for (const model of ["Doc Chime G4", "Doc G5 Reader", "Doc Doorbell Chime G4", "Doc Access Hub G4", "Doc Sensor G3", "Doc NVR Drive"])
			expect([model, kind(model)]).toEqual([model, "unknown"]);
		expect(kind("Doc G4 Doorbell")).toBe("camera");
		expect(kind("Doc Doorbell Pro G4")).toBe("camera");
	});
});

describe("characterization: a row that resolves today reads the same", () => {
	const rows = [
		...fixture("legacy/devices.json"),
		...fixture("legacy/device-detail.json"),
		...fixture("official/devices-page.json"),
		...fixture("official/pending-devices.json"),
		{
			id: "doc-1",
			macAddress: mac(1),
			ipAddress: "192.0.2.1",
			name: "A",
			model: "Doc",
			state: "ONLINE",
			host: "192.0.2.99",
			client_mac: mac(9)
		},
		{ _id: "doc-2", mac: mac(2), ip: " 192.0.2.002", hostname: "b", type: "usw", mac_address: mac(9), system_mac: mac(8) }
	];
	test("mac and ip are what dev's reader gave", () => {
		// dev's two reads, verbatim (6ac4a80): the first non-empty of three MAC fields, the first non-empty of two IP fields.
		const text = (value) => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);
		const first = (...values) => values.map(text).find(Boolean) ?? null;
		for (const row of rows) {
			const info = row.unifi_device_info_from_ucore ?? {};
			const devMac = normalizeMac(first(row.macAddress, row.mac, info.mac) ?? "");
			const devIp = repairedIpv4(first(row.ipAddress, row.ip));
			const got = readDevice(row);
			if (devMac !== null) expect(got.mac).toBe(devMac);
			if (devIp !== null) expect(got.ip).toBe(devIp);
		}
	});
	test("no existing row is placed by the product-line fallback", () => {
		for (const row of rows) expect(classifyOn(row).source).not.toBe("product-line");
	});
});
