/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/rows/handlers.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:00:00-08:00 (1796889600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The row handlers: `rowId -> { normalise, build }`, assembled from the version drivers (lib-unifi#63, step 3). Each
 * driver's `<name>.mjs` file holds the reader and body builder of the routes its `<name>.routes.mjs` file holds, keyed by route id;
 * this file maps them together and refuses a route two drivers hold. A route with a reader answers through `normalise(data)` — the
 * collection mapped through the driver's `read`, one row at a time, dropping the rows it refuses (null). A route with a builder
 * answers through `build({ vars, input, read, form })` (`form` is the payload form being sent, for a row with `forms`; `read(op,
 * vars)` reads another operation of the same lane through the walk — the official network update reads the stored network first).
 *
 * The table (`table.mjs`) stays pure data and the auth closures read only that table: nothing here is reachable from a closure, so a
 * row id a caller names can never run caller-reachable code in the transport. The drivers' function files are loaded by this module,
 * never by the table's import graph.
 */

import baseDriver from "../drivers/network/controller/base.mjs";
import console74Driver from "../drivers/network/controller/console-7.4.mjs";
import console82Driver from "../drivers/network/controller/console-8.2.mjs";
import consoleAnyDriver from "../drivers/network/controller/console-any.mjs";
import consolePre74Driver from "../drivers/network/controller/console-pre-7.4.mjs";
import standaloneDriver from "../drivers/network/controller/standalone.mjs";
import integration90Driver from "../drivers/network/integration/9.0.mjs";

/** Maps a collection through a route's reader and drops the rows it refuses (null). */
const each = (read) => (rows) => (Array.isArray(rows) ? rows.map((row) => read(row)).filter(Boolean) : rows);

/** The drivers' route functions, in no particular order. */
const DRIVERS = [baseDriver, consoleAnyDriver, consolePre74Driver, console74Driver, console82Driver, standaloneDriver, integration90Driver];

/**
 * Assembles the handlers from the drivers, refusing a route two drivers hold or an entry with neither a reader nor a builder.
 * @param {ReadonlyArray<Record<string, { read?: Function, build?: Function }>>} drivers
 * @returns {Record<string, { normalise?: Function, build?: Function }>}
 */
export function assembleHandlers(drivers) {
	const handlers = Object.assign(Object.create(null), {});
	for (const driver of drivers) {
		for (const [id, entry] of Object.entries(driver)) {
			if (id in handlers) throw new Error(`route ${id} has functions in two drivers`);
			if (entry?.read === undefined && entry?.build === undefined) throw new Error(`route ${id} has neither a reader nor a builder`);
			handlers[id] = {
				...(entry.read ? { normalise: each(entry.read) } : {}),
				...(entry.build ? { build: entry.build } : {})
			};
		}
	}
	return handlers;
}

/** @type {Readonly<Record<string, { normalise?: Function, build?: Function }>>} */
const HANDLERS = Object.freeze(assembleHandlers(DRIVERS));

/**
 * The handler of a row.
 * @param {string} rowId
 * @returns {{ normalise?: Function, build?: Function }|null}
 */
export function handlerFor(rowId) {
	return HANDLERS[rowId] ?? null;
}
