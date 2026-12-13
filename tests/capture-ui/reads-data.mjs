/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui/reads-data.mjs
 *	@Date: 2026-12-13T00:00:00-08:00 (1765622400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Shinrai <CLDMV>
 *	@Last modified time: 2026-12-13T00:00:00-08:00 (1765622400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The capture tool's data file (DESIGN-70): the exact read templates the admin run sends, the per-path query lists, the
 * lists whose rows are replaced with made-up ones, the discovery rules' words and patterns, and the role fields. Everything here is
 * data; the rules live in `rules.mjs`, the network in `gate.mjs`. The lists grow between runs by review — the exact list starts with
 * the reads the recorder already sends plus the reads the design names.
 */

/** The exact path templates the admin run may GET. `{site}` is the one chosen site; `{mac}` and `{id}` carry their own patterns. */
export const EXACT_READS = [
	{ path: "/proxy/network/api/s/{site}/stat/sysinfo", queries: [] },
	{ path: "/proxy/network/api/stat/sites", queries: [] },
	{ path: "/proxy/network/api/s/{site}/stat/device", queries: [] },
	{ path: "/proxy/network/api/s/{site}/stat/device/{mac}", queries: [], id: "mac" },
	{ path: "/proxy/network/api/s/{site}/stat/sta", queries: [] },
	{ path: "/proxy/network/api/s/{site}/stat/alluser", queries: [] },
	{ path: "/proxy/network/api/s/{site}/rest/user", queries: [] },
	{ path: "/proxy/network/api/s/{site}/rest/networkconf", queries: [] },
	{ path: "/proxy/network/api/s/{site}/rest/portconf", queries: [] },
	{ path: "/proxy/network/v2/api/site/{site}/static-dns", queries: [] },
	{ path: "/proxy/network/api/s/{site}/rest/static-dns", queries: [] },
	{ path: "/proxy/network/v2/api/site/{site}/radius/users", queries: [] },
	{ path: "/proxy/network/v2/api/site/{site}/user", queries: [] },
	{ path: "/proxy/network/v2/api/site/{site}/user/{id}", queries: [], id: "hex24" },
	{ path: "/proxy/network/api/s/{site}/rest/admin", queries: [] },
	{ path: "/proxy/network/api/stat/admin", queries: [] },
	{ path: "/proxy/protect/api/bootstrap", queries: [] },
	{ path: "/proxy/network/v2/api/site/{site}/devices", queries: [] },
	{ path: "/proxy/network/v2/api/site/{site}/device", queries: [] },
	{ path: "/proxy/network/v2/api/site/{site}/clients/active", queries: [] },
	{ path: "/proxy/network/v2/api/site/{site}/clients/history", queries: ["within", "hours", "limit", "offset"] },
	{ path: "/proxy/network/status", queries: [] },
	{ path: "/proxy/network/api/s/{site}/rest/radiususer", queries: [] },
	{ path: "/proxy/network/api/s/{site}/rest/account", queries: [] },
	{ path: "/proxy/network/api/s/{site}/stat/user/{id}", queries: [], id: "hex24" },
	{ path: "/api/users/self", queries: [] },
	{ path: "/api/system", queries: [] },
	{ path: "/proxy/network/api/s/{site}/self", queries: [] }
];

/** The paths whose list answers are replaced with made-up rows (DESIGN-70 R4). */
export const REPLACED_LISTS = [
	"/proxy/network/api/s/{site}/stat/sta",
	"/proxy/network/api/s/{site}/stat/alluser",
	"/proxy/network/api/s/{site}/rest/user",
	"/proxy/network/api/s/{site}/stat/user/{id}",
	"/proxy/network/v2/api/site/{site}/clients/active",
	"/proxy/network/v2/api/site/{site}/clients/history",
	"/proxy/network/v2/api/site/{site}/radius/users",
	"/proxy/network/api/s/{site}/rest/radiususer",
	"/proxy/network/api/s/{site}/rest/account",
	"/proxy/network/v2/api/site/{site}/static-dns",
	"/proxy/network/api/s/{site}/rest/static-dns"
];

/** The reads that are device reads: a client-shaped row there keeps its shape (its values are still masked). */
export const DEVICE_READS = [
	"/proxy/network/api/s/{site}/stat/device",
	"/proxy/network/api/s/{site}/stat/device/{mac}",
	"/proxy/network/v2/api/site/{site}/devices",
	"/proxy/network/v2/api/site/{site}/device",
	"/proxy/protect/api/bootstrap"
];

/** The two prefixes discovery's data reads may range over. */
export const DISCOVERY_PREFIXES = ["/proxy/network/api/", "/proxy/network/v2/api/"];

/** The reads that stay exact in discovery: the console's own api answers the role and the system questions. */
export const DISCOVERY_EXACT = ["/api/users/self", "/api/system", "/proxy/protect/api/bootstrap"];

/** Bad words, matched as part of the path and of the query names, in lower case with `-` and `_` removed. */
export const BAD_WORDS = [
	"cmd",
	"logout",
	"reboot",
	"restart",
	"upgrade",
	"update",
	"backup",
	"download",
	"export",
	"scan",
	"locate",
	"test",
	"capture",
	"wake"
];

/** Query names that never pass, and the words a query name must not contain, in lower case without `-` and `_`. */
export const FORBIDDEN_QUERY_WORDS = ["method", "override", "cmd", "command", "action", "json"];

/** Static file extensions: a path with one of these (and no api/proxy segment) is a page file in discovery. `json` is a language file. */
export const STATIC_EXTENSIONS = [
	"js",
	"mjs",
	"css",
	"map",
	"woff",
	"woff2",
	"ttf",
	"otf",
	"eot",
	"svg",
	"png",
	"jpg",
	"jpeg",
	"gif",
	"ico",
	"webp",
	"json"
];

/** The role fields the design fixes: where the role word is read, which flags block, and what the stop report names. */
export const ROLE_ROW_FIELDS = ["role", "site_role"];
export const ROLE_ADMIN_FLAGS = ["is_super", "isSuper", "isOwner"];
export const ROLE_KNOWN_FIELDS = ["role", "site_role", "is_super", "isSuper", "isOwner", "is_admin", "readonly"];
export const ROLE_READONLY_WORD = "readonly";

/** The role words a report may name as they are; anything else is `{word}`. */
export const ROLE_KNOWN_WORDS = ["readonly", "admin", "view-only", "read only", "view only", "super admin"];

/** The made-up rows: two clients, one RADIUS user, one Forward Domain, all named with this prefix. */
export const MADE_UP_MACS = ["00:00:5e:00:53:01", "00:00:5e:00:53:02"];
export const MADE_UP_NAME_PREFIX = "lib-unifi-capture-";

/** The one secret exception: the page may get a made-up csrf token in that header, never the real one. */
export const CSRF_HEADER = "x-csrf-token";

/** The output's query-name numbers: only these four names may show a number. */
export const QUERY_NUMBER_NAMES = ["within", "hours", "limit", "offset"];
