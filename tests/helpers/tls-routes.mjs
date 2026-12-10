/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/helpers/tls-routes.mjs
 *	@Date: 2026-12-09T21:00:00-08:00 (1796878800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T21:00:00-08:00 (1796878800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Serves a mock-fetch route table (tests/helpers/routes.mjs) from a loopback HTTPS test
 * server, so a pinned `createUnifi` can be driven end to end against the recorded fixtures. Matching is the
 * mock's: the first route whose method and path match answers; no route answers 404.
 */

/**
 * Builds a `startTlsServer` handler from mock-fetch routes.
 *
 * @param {Array<{ method?: string, path: string|RegExp, status?: number, headers?: Record<string, string>, setCookie?: string[], body?: any }>} routes
 * @returns {(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void}
 */
export function routeHandler(routes) {
	return (req, res) => {
		const pathname = new URL(req.url, "https://controller.example").pathname;
		const route = routes.find((candidate) => {
			if (candidate.method && candidate.method.toUpperCase() !== req.method) return false;
			return typeof candidate.path === "string" ? pathname === candidate.path : candidate.path.test(pathname);
		});
		if (!route) {
			res.statusCode = 404;
			res.setHeader("content-type", "application/json");
			res.end(JSON.stringify({ statusCode: 404, code: "api.not-found", message: `no route for ${req.method} ${pathname}` }));
			return;
		}
		res.statusCode = route.status ?? 200;
		for (const [name, value] of Object.entries(route.headers ?? {})) res.setHeader(name, value);
		if ((route.setCookie ?? []).length > 0) res.setHeader("set-cookie", route.setCookie);
		let body = route.body;
		if (body !== null && typeof body === "object" && !Array.isArray(body)) {
			body = { ...body };
			// `_source` is fixture provenance for the reader, not controller data.
			delete body._source;
		}
		res.end(body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body));
	};
}
