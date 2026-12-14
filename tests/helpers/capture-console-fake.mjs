/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/helpers/capture-console-fake.mjs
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
 * @fileoverview A fake console on local https for the capture tool's tests (DESIGN-70): it answers by path suffix from the given
 * answers, records every request's method, path, headers and body, counts connections, and can hold a request open forever. This is
 * the console stand-in, not tool code — it deliberately lives outside `tests/capture-ui/`, whose one-way-out check forbids network
 * modules there. Node's own transport headers (host, connection, content-length, transfer-encoding) are not recorded, so a test sees
 * exactly the headers the caller set. All planted values are documentation values (RFC 2606 / 5737 / 3849 / 7042).
 */

import { createServer } from "node:https";

/** The answer for a path nothing names: an empty, well-formed Network answer. */
const DEFAULT_ANSWER = {
	status: 200,
	headers: { "content-type": "application/json" },
	body: JSON.stringify({ meta: { rc: "ok" }, data: [] })
};

/** The headers Node's own client adds; a test wants the caller's headers, not the transport's. */
const TRANSPORT_HEADERS = new Set(["host", "connection", "content-length", "transfer-encoding", "keep-alive", "expect"]);

/**
 * Starts the fake console.
 * @param {{ cert: { cert: string, key: string }, answers?: Record<string, { status?: number, headers?: object, body: string|object }>, hang?: string[] }} options
 *   `answers` maps a path suffix to the answer; the longest matching suffix wins. `hang` lists path suffixes whose request is
 *   recorded and then never answered.
 * @returns {{ url: string, requests: { method: string, path: string, headers: Record<string, string>, body?: string }[], connections: () => number, close: () => Promise<void> }}
 */
export async function startFakeConsole({ cert, answers = {}, hang = [] }) {
	const requests = [];
	let connections = 0;
	const server = createServer({ cert: cert.cert, key: cert.key });
	server.on("connection", () => {
		connections++;
	});

	server.on("request", (req, res) => {
		const pathname = (req.url ?? "/").split("?")[0];
		const chunks = [];
		req.on("data", (chunk) => chunks.push(chunk));
		req.on("end", () => {
			requests.push({
				method: req.method ?? "GET",
				path: req.url,
				headers: Object.fromEntries(
					Object.entries(req.headers)
						.filter(([key]) => !TRANSPORT_HEADERS.has(key))
						.map(([key, value]) => [key.charAt(0).toUpperCase() + key.slice(1), value])
				),
				body: chunks.length ? Buffer.concat(chunks).toString("utf8") : undefined
			});
			// A hung request is recorded and then never answered: the caller's own limit has to end it.
			if (hang.some((suffix) => pathname.endsWith(suffix))) return;
			const answer = answerFor(pathname, answers);
			res.writeHead(answer.status, answer.headers);
			res.end(answer.body);
		});
		req.on("error", () => res.destroy());
	});

	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const { port } = server.address();

	const close = async () => {
		server.closeAllConnections?.();
		await new Promise((resolve) => server.close(resolve));
	};
	return { url: `https://127.0.0.1:${port}`, requests, connections: () => connections, close };
}

/** Picks the answer for a request path: the answers map first (so a test can refuse the login), then the login and logout by
 * path, then the default. */
function answerFor(pathname, answers) {
	const normalize = (answer) => ({
		status: answer.status ?? 200,
		headers: { "content-type": "application/json", ...answer.headers },
		body: typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body)
	});
	const keys = Object.keys(answers).sort((a, b) => b.length - a.length);
	const key = keys.find((candidate) => pathname.endsWith(candidate));
	if (key) return normalize(answers[key]);
	if (pathname === "/api/auth/login") {
		return {
			status: 200,
			headers: { "content-type": "application/json", "set-cookie": "TOKEN=made-up-session-token-0001; Path=/" },
			body: JSON.stringify({ meta: { rc: "ok" }, csrfToken: "made-up-csrf-token-0001" })
		};
	}
	if (pathname === "/api/auth/logout") {
		return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ meta: { rc: "ok" } }) };
	}
	return normalize(DEFAULT_ANSWER);
}
