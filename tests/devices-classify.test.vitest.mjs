/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/devices-classify.test.vitest.mjs
 *	@Date: 2026-12-09T09:20:00-08:00 (1796836800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV> (git+npm@cldmv.net)
 *	@Last modified time: 2026-12-09T09:20:00-08:00 (1796836800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createUnifi } from "@cldmv/lib-unifi";
import { MODEL_TABLE, lookupModel, modelKey } from "../src/lib/devices/models.mjs";
import { officialRoutes, mockFetch, CONTROLLER } from "./helpers/routes.mjs";

// Hand-written rows only: documentation MACs (RFC 7042) and addresses (RFC 5737).
const MAC = "00:00:5e:00:53:0a";

let unifi;
let fetch;
beforeAll(async () => {
	fetch = mockFetch(officialRoutes());
	unifi = await createUnifi({ baseUrl: CONTROLLER, fetch, credentials: { apiKey: "doc-api-key" } });
});
afterAll(async () => {
	// The classification leaves are pure: nothing was sent to the controller.
	expect(fetch.calls).toHaveLength(0);
	await unifi.slothlet.shutdown();
});

describe("devices.classify — the legacy lane (type first)", () => {
	test.each([
		["uap", "ap"],
		["ubb", "other"],
		["usw", "switch"],
		["ugw", "gateway"],
		["udm", "gateway"],
		["uxg", "gateway"],
		["ucg", "gateway"],
		["uck", "other"],
		["usp", "other"]
	])("type %s is a %s", async (type, kind) => {
		const result = await unifi.devices.classify({ _id: "b1a2b3c4d5e6f7a8b9c0d1e2", mac: MAC, model: "Mystery-1", type });
		expect(result).toMatchObject({ kind, source: "type", lane: "legacy" });
	});

	test("the type beats the model: a usw row whose model reads like an AP is a switch", async () => {
		const result = await unifi.devices.classify({ mac: MAC, model: "U7PG2", type: "usw" });
		expect(result).toMatchObject({ kind: "switch", source: "type", product: "UAP-AC-Pro" });
	});

	test("the MAC comes back in the lowercase colon form and the IP in canonical form when it is IPv4, as sent otherwise", async () => {
		const upper = await unifi.devices.classify({ mac: "00:00:5E:00:53:0A", ip: "192.0.2.11", type: "uap" });
		expect(upper).toMatchObject({ mac: MAC, ip: "192.0.2.11" });
		const odd = await unifi.devices.classify({ mac: "00-00-5E-00-53-0A", ip: "not-an-ip", type: "uap" });
		expect(odd).toMatchObject({ mac: MAC, ip: "not-an-ip" });
	});
});

describe("devices.classify — the model table", () => {
	test("a legacy short code resolves to the product and kind", async () => {
		expect(await unifi.devices.classify({ mac: MAC, model: "U7PG2" })).toMatchObject({
			kind: "ap",
			source: "model-table",
			product: "UAP-AC-Pro"
		});
		expect(await unifi.devices.classify({ mac: MAC, model: "UGW3" })).toMatchObject({ kind: "gateway", product: "USG" });
		expect(await unifi.devices.classify({ mac: MAC, model: "US16P150" })).toMatchObject({ kind: "switch", product: "US-16-150W" });
	});

	test("an Integration API product name resolves, spelled loosely", async () => {
		for (const model of ["USW-Pro-24", "USW Pro 24", "usw pro 24"]) {
			expect(await unifi.devices.classify({ id: "d3c4d5e6-f7a8-4b9c-0d1e-3c4d5e6f7a8b", macAddress: MAC, model })).toMatchObject({
				kind: "switch",
				source: "model-table",
				product: "USW-Pro-24"
			});
		}
	});

	test("Protect rows: camera and NVR, by model string, model table or modelKey", async () => {
		expect(await unifi.devices.classify({ type: "UVC G4 Pro" })).toMatchObject({ kind: "camera", source: "model-pattern" });
		expect(await unifi.devices.classify({ model: "UVC-G4-Pro" })).toMatchObject({ kind: "camera", source: "model-table" });
		expect(await unifi.devices.classify({ model: "UNVR-Pro" })).toMatchObject({ kind: "nvr", source: "model-table" });
		expect(await unifi.devices.classify({ modelKey: "camera" })).toMatchObject({ kind: "camera", source: "model-key" });
		expect(await unifi.devices.classify({ modelKey: "nvr" })).toMatchObject({ kind: "nvr", source: "model-key" });
	});

	// unifi-cli fix: detectProtectDeviceType matched `UVC|G3|G4|G5|UAC` ANYWHERE in the model, so
	// door-access readers (UA-G3-…) and accessories (UACC-…) came out as cameras.
	test("door access and accessories are not cameras", async () => {
		for (const model of ["UA-G3-SK-Pro", "UA-Hub", "UACC-PanicBar", "UACC-Cable-DoorLockRelay"]) {
			expect(await unifi.devices.classify({ model })).toMatchObject({ kind: "other", source: "model-pattern" });
		}
	});

	// unifi-cli fix: the camera test ran first and `UVC` matched `UVC-NVR`, so the legacy NVR was a camera.
	test("UVC-NVR is an NVR, not a camera", async () => {
		expect(await unifi.devices.classify({ model: "UVC-NVR" })).toMatchObject({ kind: "nvr", source: "model-table" });
		expect(await unifi.devices.classify({ model: "UVC-NVR-Future" })).toMatchObject({ kind: "nvr", source: "model-pattern" });
	});

	// unifi-cli fix: UCK-G2(-Plus) was in the gateway regex; a Cloud Key is a console, not a gateway.
	test("a Cloud Key is not a gateway", async () => {
		expect(await unifi.devices.classify({ model: "UCK-G2-Plus" })).toMatchObject({ kind: "other" });
		expect(await unifi.devices.classify({ model: "UCK-Future" })).toMatchObject({ kind: "other", source: "model-pattern" });
	});

	// unifi-cli fix: the switch regex only knew `USW…`, so the US-/USL/US<digit> families fell through,
	// and gateways only matched USG/UDM/UDR/UCK, so UXG/UCG/EFG fell through (the raw `type` was returned).
	test("name prefixes cover the families unifi-cli missed", async () => {
		expect(await unifi.devices.classify({ model: "US8P999" })).toMatchObject({ kind: "switch", source: "model-pattern" });
		expect(await unifi.devices.classify({ model: "US-99-999W" })).toMatchObject({ kind: "switch", source: "model-pattern" });
		expect(await unifi.devices.classify({ model: "USL99P" })).toMatchObject({ kind: "switch", source: "model-pattern" });
		expect(await unifi.devices.classify({ model: "UXG-Future" })).toMatchObject({ kind: "gateway", source: "model-pattern" });
		expect(await unifi.devices.classify({ model: "UCG-Future" })).toMatchObject({ kind: "gateway", source: "model-pattern" });
		expect(await unifi.devices.classify({ model: "U6-Future" })).toMatchObject({ kind: "ap", source: "model-pattern" });
		expect(await unifi.devices.classify({ model: "UAP-Future" })).toMatchObject({ kind: "ap", source: "model-pattern" });
	});

	test("a USG is a gateway, not a switch (US prefix patterns must not swallow USG)", async () => {
		expect(await unifi.devices.classify({ model: "USG-Future" })).toMatchObject({ kind: "gateway", source: "model-pattern" });
	});
});

describe("devices.classify — the official lane (no type)", () => {
	test("reads macAddress / ipAddress and reports the lane", async () => {
		const result = await unifi.devices.classify({
			id: "b1a2b3c4-d5e6-4f7a-8b9c-1a2b3c4d5e6f",
			macAddress: "00:00:5E:00:53:0A",
			ipAddress: "192.0.2.11",
			model: "U7-Pro",
			name: "Example AP",
			features: { accessPoint: null }
		});
		expect(result).toMatchObject({ kind: "ap", lane: "official", mac: MAC, ip: "192.0.2.11", name: "Example AP", product: "U7-Pro" });
	});

	test("features decide an unrecognised model: switching alone is a switch, accessPoint alone an AP", async () => {
		const base = { id: "d3c4d5e6-f7a8-4b9c-0d1e-3c4d5e6f7a8b", macAddress: MAC, model: "Mystery-1" };
		expect(await unifi.devices.classify({ ...base, features: { switching: null } })).toMatchObject({ kind: "switch", source: "features" });
		expect(await unifi.devices.classify({ ...base, features: ["accessPoint"] })).toMatchObject({ kind: "ap", source: "features" });
	});

	test("both features on an unrecognised model is not guessed", async () => {
		const result = await unifi.devices.classify({ macAddress: MAC, model: "Mystery-1", features: { switching: null, accessPoint: null } });
		expect(result).toMatchObject({ kind: "unknown", source: null });
	});

	test("a gateway with both features is still a gateway through the table", async () => {
		const result = await unifi.devices.classify({ macAddress: MAC, model: "UDM-Pro", features: { switching: null, accessPoint: null } });
		expect(result).toMatchObject({ kind: "gateway", source: "model-table" });
	});
});

describe("devices.classify — hostile and odd rows", () => {
	// unifi-cli fix: dataDetect.serial() called .replace on whatever it found and crashed on a non-string.
	test("non-string fields never throw", async () => {
		const result = await unifi.devices.classify({ mac: 12345, ip: 7, model: 99, name: {}, serial: 7, type: ["usw"], features: 3 });
		expect(result).toMatchObject({ kind: "unknown", mac: null, ip: null, model: null, name: null });
	});

	test("a client-shaped row is unknown, not a device", async () => {
		expect(await unifi.devices.classify({ mac: MAC, hostname: "laptop", ip: "192.0.2.50" })).toMatchObject({
			kind: "unknown",
			source: null
		});
	});

	test("the ucore block unifi-cli reads is honoured when present", async () => {
		const result = await unifi.devices.classify({
			unifi_device_info_from_ucore: { product_shortname: "U6-Lite", name: "Example", mac: MAC }
		});
		expect(result).toMatchObject({ kind: "ap", name: "Example", mac: MAC });
	});

	test.each([[null], [undefined], ["usw"], [42], [[]]])("%j is a VALIDATION_ROW_REQUIRED error", async (value) => {
		await expect(unifi.devices.classify(value)).rejects.toMatchObject({ code: "VALIDATION_ROW_REQUIRED" });
	});
});

describe("devices.classify — the official lane: name patterns outrank features (review M-1)", () => {
	const base = { id: "d3c4d5e6-f7a8-4b9c-0d1e-3c4d5e6f7a8b", macAddress: MAC };

	test("a gateway missing from the table with LAN ports is a gateway, not a switch", async () => {
		const result = await unifi.devices.classify({ ...base, model: "UCG-Future", features: ["switching"] });
		expect(result).toMatchObject({ kind: "gateway", source: "model-pattern" });
		expect(await unifi.devices.classify({ ...base, model: "UXG-Future", features: { switching: null } })).toMatchObject({
			kind: "gateway"
		});
	});

	test("a switch-named model with radio features stays a switch, an AP-named one with switching stays an AP", async () => {
		expect(await unifi.devices.classify({ ...base, model: "USW-Future", features: ["accessPoint"] })).toMatchObject({
			kind: "switch",
			source: "model-pattern"
		});
		expect(await unifi.devices.classify({ ...base, model: "U6-Future", features: ["switching"] })).toMatchObject({
			kind: "ap",
			source: "model-pattern"
		});
	});

	test("the gateway feature decides an unrecognised model (unverified key)", async () => {
		expect(await unifi.devices.classify({ ...base, model: "Mystery-1", features: ["gateway"] })).toMatchObject({
			kind: "gateway",
			source: "features"
		});
		expect(await unifi.devices.classify({ ...base, model: "Mystery-1", features: { gateway: null, switching: null } })).toMatchObject({
			kind: "gateway",
			source: "features"
		});
	});

	test("features still decide when nothing earlier answers", async () => {
		expect(await unifi.devices.classify({ ...base, model: "Mystery-1", features: ["switching"] })).toMatchObject({
			kind: "switch",
			source: "features"
		});
		expect(await unifi.devices.classify({ ...base, model: "Mystery-1", features: ["accessPoint"] })).toMatchObject({
			kind: "ap",
			source: "features"
		});
	});

	test("the repo's official gateway fixture row classifies as a gateway", async () => {
		const page = JSON.parse(readFileSync(new URL("./fixtures/official/devices-page.json", import.meta.url), "utf8"));
		const gateway = page.data.find((row) => JSON.stringify(row.features).includes("gateway"));
		expect(gateway).toBeTruthy();
		expect(await unifi.devices.classify(gateway)).toMatchObject({ kind: "gateway" });
	});
});

describe("devices.classify — ids and the model table by lane (review N-5, S-2)", () => {
	test("the id is returned: the official UUID, or the legacy _id", async () => {
		expect(await unifi.devices.classify({ id: "d3c4d5e6-f7a8-4b9c-0d1e-3c4d5e6f7a8b", macAddress: MAC, model: "U7-Pro" })).toMatchObject({
			id: "d3c4d5e6-f7a8-4b9c-0d1e-3c4d5e6f7a8b"
		});
		expect(await unifi.devices.classify({ _id: "b1a2b3c4d5e6f7a8b9c0d1e2", mac: MAC, type: "uap" })).toMatchObject({
			id: "b1a2b3c4d5e6f7a8b9c0d1e2"
		});
		expect(await unifi.devices.classify({ model: "UNVR" })).toMatchObject({ id: null });
	});

	test("a legacy short code that is also a newer product name resolves to the legacy product", async () => {
		expect(await unifi.devices.classify({ mac: MAC, model: "U7LR" })).toMatchObject({ product: "UAP-AC-LR", kind: "ap", lane: "legacy" });
		expect(await unifi.devices.classify({ mac: MAC, model: "U7IW" })).toMatchObject({ product: "UAP-AC-IW", kind: "ap", lane: "legacy" });
	});

	test("an official row resolves product names, so the same string is the newer product", async () => {
		const base = { id: "d3c4d5e6-f7a8-4b9c-0d1e-3c4d5e6f7a8b", macAddress: MAC };
		expect(await unifi.devices.classify({ ...base, model: "U7-LR" })).toMatchObject({ product: "U7-LR", lane: "official" });
		expect(await unifi.devices.classify({ ...base, model: "U7-IW" })).toMatchObject({ product: "U7-IW", lane: "official" });
		expect(await unifi.devices.classify({ ...base, model: "U7LR" })).toMatchObject({ product: "U7-LR" });
	});

	// Which spelling each lane really carries is unverified, so each lane tries its own map first and the other second.
	test("a legacy row whose model is a product name still resolves it, after the code map", async () => {
		expect(await unifi.devices.classify({ mac: MAC, model: "U7-Pro" })).toMatchObject({
			kind: "ap",
			source: "model-table",
			product: "U7-Pro"
		});
	});

	test("an official row whose model is a short code still resolves it, after the name map", async () => {
		const base = { id: "d3c4d5e6-f7a8-4b9c-0d1e-3c4d5e6f7a8b", macAddress: MAC };
		expect(await unifi.devices.classify({ ...base, model: "UAL6" })).toMatchObject({
			kind: "ap",
			source: "model-table",
			product: "U6-Lite"
		});
		expect(await unifi.devices.classify({ ...base, model: "BZ2" })).toMatchObject({ product: "UAP", lane: "official" });
	});

	test("a legacy row with a ucore marketing name still resolves its row.model code", async () => {
		const row = { mac: MAC, model: "UAL6", unifi_device_info_from_ucore: { product_shortname: "Marketing Name X" } };
		expect(await unifi.devices.classify(row)).toMatchObject({ kind: "ap", source: "model-table", product: "U6-Lite", model: "UAL6" });
	});

	test("an official row keeps the ucore strings ahead of row.model", async () => {
		const row = { macAddress: MAC, model: "UAL6", unifi_device_info_from_ucore: { product_shortname: "U7-Pro" } };
		expect(await unifi.devices.classify(row)).toMatchObject({ product: "U7-Pro" });
	});

	// Each model candidate is looked up in turn: a legacy row.model that misses the table must not hide a ucore name that hits.
	test("a legacy row whose model misses the table still resolves a ucore name", async () => {
		const row = { mac: MAC, model: "Unlisted-Code", unifi_device_info_from_ucore: { product_shortname: "U6-Lite" } };
		expect(await unifi.devices.classify(row)).toMatchObject({
			kind: "ap",
			source: "model-table",
			product: "U6-Lite",
			model: "Unlisted-Code"
		});
	});

	test("the name-prefix patterns also try each candidate", async () => {
		const row = { mac: MAC, model: "Unlisted-Code", unifi_device_info_from_ucore: { product_shortname: "UXG-Future" } };
		expect(await unifi.devices.classify(row)).toMatchObject({ kind: "gateway", source: "model-pattern" });
	});

	test("UDR7 has a name entry and no guessed code", async () => {
		expect(MODEL_TABLE.find((row) => row.model === "UDR7")).toMatchObject({ kind: "gateway", codes: [] });
	});

	test("the wrong codes from the first draft are gone", async () => {
		for (const code of ["UDMSE", "USWF"]) {
			expect(MODEL_TABLE.flatMap((row) => row.codes).map((entry) => entry.toUpperCase())).not.toContain(code);
		}
	});

	test.each([
		["U6ENT", "U6-Enterprise"],
		["UAE6", "U6-Extender"],
		["UDMPROSE", "UDM-SE"],
		["USF5P", "USW-Flex"],
		["UAM6", "U6-Mesh"],
		["UAPL6", "U6+"],
		["UX", "UX"],
		["UDRULT", "UCG-Ultra"]
	])("legacy code %s is the %s", async (code, product) => {
		expect(await unifi.devices.classify({ mac: MAC, model: code })).toMatchObject({ product, source: "model-table" });
	});

	test("devices.model.lookup takes the lane", async () => {
		expect(await unifi.devices.model.lookup("U7LR", { lane: "legacy" })).toMatchObject({ model: "UAP-AC-LR" });
		expect(await unifi.devices.model.lookup("U7-LR", { lane: "official" })).toMatchObject({ model: "U7-LR" });
		expect(await unifi.devices.model.lookup("U7PG2", { lane: "official" })).toMatchObject({ model: "UAP-AC-Pro" });
		expect(await unifi.devices.model.lookup("U7-Pro", { lane: "legacy" })).toMatchObject({ model: "U7-Pro" });
		expect(await unifi.devices.model.lookup("U7LR")).toMatchObject({ model: "UAP-AC-LR" });
		expect(await unifi.devices.model.lookup("UAP-AC-Pro")).toMatchObject({ model: "UAP-AC-Pro" });
	});
});

describe("devices.model.lookup and the table", () => {
	test("finds by name or code, ignoring case, dashes and spaces", async () => {
		expect(await unifi.devices.model.lookup("U7PG2")).toMatchObject({ model: "UAP-AC-Pro", kind: "ap", verified: true });
		expect(await unifi.devices.model.lookup("uap ac pro")).toMatchObject({ model: "UAP-AC-Pro" });
		expect(await unifi.devices.model.lookup("UAP-Outdoor+")).toMatchObject({ model: "UAP-Outdoor+" });
		expect(await unifi.devices.model.lookup("UAP-Outdoor")).toMatchObject({ model: "UAP-Outdoor" });
	});

	test("an unknown or non-string model is null", async () => {
		expect(await unifi.devices.model.lookup("No-Such-Model")).toBeNull();
		expect(await unifi.devices.model.lookup("")).toBeNull();
		expect(await unifi.devices.model.lookup(7)).toBeNull();
	});

	test("the leaf hands back a copy: mutating it does not change the table", async () => {
		const found = await unifi.devices.model.lookup("U7PG2");
		found.kind = "switch";
		found.codes.push("X");
		expect(lookupModel("U7PG2")).toMatchObject({ kind: "ap", codes: ["U7PG2"] });
	});

	test("each name and each code names one product, every kind is valid, and the catalogue carries no site data", () => {
		const kinds = new Set(["ap", "switch", "gateway", "camera", "nvr", "other"]);
		const names = new Map();
		const codes = new Map();
		const claim = (map, key, model) => {
			expect(map.get(key) ?? model).toBe(model);
			map.set(key, model);
		};
		for (const row of MODEL_TABLE) {
			expect(kinds.has(row.kind)).toBe(true);
			expect(row.model).toMatch(/^[A-Za-z0-9+.-]+$/);
			claim(names, modelKey(row.model), row.model);
			for (const code of row.codes) claim(codes, modelKey(code), row.model);
		}
		// Only the three codes seen in a published client library's fixtures are marked verified.
		expect(
			MODEL_TABLE.filter((row) => row.verified)
				.flatMap((row) => row.codes)
				.sort()
		).toEqual(["U7PG2", "UGW3", "US16P150"]);
	});
});
