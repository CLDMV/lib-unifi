/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui/page.mjs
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
 * @fileoverview The capture tool's page boundary (DESIGN-70): the one place where a page request becomes a tool answer. Playwright
 * answers every browser request itself — `route.fulfill` or `route.abort`, never anything that would hand the request to the
 * network. A made-up row's id is answered from the made-up rows; a refusal is aborted and listed; an allowed read is fetched by the
 * gate, its answer is masked, and the page gets the status, the checked content type and `Cache-Control: no-store` — nothing else.
 * The design's limits hold here: data reads 4 at a time and 5 a second, 150 per step and 600 per run, the same GET three times per
 * step and then from memory; page files at most 1,000 in memory and 8 at a time; a 429, a 401 or three 5xx in a row end the run.
 * The routes sit on the context, so a popup's and an iframe's requests come through here too.
 */

import { classifyRequest } from "./rules.mjs";
import { maskForPage, buildMadeUpRows } from "./mask.mjs";

/** The design's numbers. */
export const LIMITS = {
	dataConcurrency: 4,
	dataPerSecond: 5,
	dataPerStep: 150,
	dataPerRun: 600,
	sameGetPerStep: 3,
	pageConcurrency: 8,
	pageFiles: 1000
};

/** The error the run reads when a limit has been reached. */
export class LimitReached extends Error {
	constructor(message, scope) {
		super(message);
		this.scope = scope;
	}
}

/** Which kind of made-up row a path wants (the same rule the mask uses). */
const kindOf = (path) => (/radius|account/i.test(path) ? "radius" : /static-dns/i.test(path) ? "dns" : "clients");

/** A request's field summary: the top-level keys with their types, names only, capped at forty. */
function summarizeFields(body) {
	const value = Array.isArray(body) ? { data: body } : body;
	if (value === null || typeof value !== "object") return [];
	return Object.entries(value)
		.slice(0, 40)
		.map(([name, entry]) => ({ name, type: Array.isArray(entry) ? "array" : entry === null ? "null" : typeof entry }));
}

/**
 * The words an answer still carries after masking — the kept known words and the made-up names. These are what the new-name
 * collection compares against: a path segment that is also one of these words is offered with the note saying so. Capped.
 */
function collectStringValues(body, out, depth = 0) {
	if (out.size >= 2000 || depth > 6 || body === null || typeof body !== "object") return out;
	if (Array.isArray(body)) {
		for (const entry of body) collectStringValues(entry, out, depth + 1);
		return out;
	}
	for (const value of Object.values(body)) {
		if (typeof value === "string" && value !== "") out.add(value);
		else if (value !== null && typeof value === "object") collectStringValues(value, out, depth + 1);
	}
	return out;
}

/**
 * Wires one context. Returns the recorder, the step switch and the limit state.
 * @param {{
 *   context: import("playwright").BrowserContext,
 *   gate: { read: (url: string, init?: object) => Promise<{ status: number, body: string, headers: object }> },
 *   site: string,
 *   mode: "exact"|"discover",
 *   isSessionValue?: (text: string) => boolean,
 *   networks: { _id: string, ip_subnet: string }[],
 *   madeUpIds: string[],
 *   madeUpRows: { clients?: unknown[], radius?: unknown[], dns?: unknown[] },
 *   onSeen?: (entry: { method: string, url: string, outcome: string, kind?: string, listed?: string, reason?: string }) => void,
 *   onAnswer?: (entry: { url: string, status: number, fields: { name: string, type: string }[], list: boolean, madeUp?: boolean, words: string[] }) => void,
 *   onBlocked?: (entry: { method: string, url: string, reason: string, fields?: string[] }) => void,
 *   limits?: object
 * }} options the design's numbers come from LIMITS; a test may pass its own
 * @returns {Promise<{ nextStep: () => void, counts: () => object, end: () => LimitReached|null, stop: () => Promise<void> }>}
 */
export async function wirePage({
	context,
	gate,
	site,
	mode,
	isSessionValue = () => false,
	scrubSession: scrubSessionOption,
	networks,
	madeUpIds,
	madeUpRows,
	onSeen,
	onAnswer,
	onBlocked,
	limits = LIMITS
}) {
	const dataCache = new Map();
	const pageCache = new Map();
	const stepFetches = new Map();
	let step = 0;
	let dataRun = 0;
	let dataInFlight = 0;
	let pageInFlight = 0;
	let recentServerErrors = 0;
	let lastSecond = -1;
	let thisSecond = 0;
	let ended = null;

	// The session's own values live in the gate; the page bodies are scrubbed with the gate's own scrubber unless the caller hands
	// one over (the tests do, the way they hand over isSessionValue).
	const scrubSession = scrubSessionOption ?? (typeof gate?.scrubSession === "function" ? gate.scrubSession : (text) => text);

	const record = (entry) => {
		if (onSeen) onSeen(entry);
	};
	const blocked = (entry) => {
		if (onBlocked) onBlocked(entry);
	};

	/** The run's end, once: the first limit that is reached wins. */
	const tooMany = (scope, what) => {
		ended = ended ?? new LimitReached(what, scope);
	};

	/**
	 * The per-second rate gate and the concurrency gate for data reads. Over the per-second rate the read waits for the next second
	 * instead of ending the step (lib-unifi#70 r1 M1) — a throw here would be a handler error and, before the handler caught, an
	 * unhandled rejection; the step's and the run's own limits still end it.
	 */
	const dataGate = async () => {
		for (;;) {
			const now = Math.floor(Date.now() / 1000);
			if (now !== lastSecond) {
				lastSecond = now;
				thisSecond = 0;
			}
			if (thisSecond < limits.dataPerSecond) {
				thisSecond++;
				break;
			}
			await new Promise((resolve) => setTimeout(resolve, Math.max(25, 1050 - (Date.now() % 1000))));
		}
		if (ended) throw ended;
		while (dataInFlight >= limits.dataConcurrency) await new Promise((resolve) => setTimeout(resolve, 25));
		dataInFlight++;
	};

	const dataDone = () => {
		dataInFlight--;
	};

	/**
	 * The page's content type, checked against the answer's own; null when it does not fit. A page address must answer HTML, and a
	 * static file's type must match its extension (lib-unifi#70 r1 should-fix 5); the rest is the design's list.
	 */
	const STATIC_TYPE_OF = {
		js: "javascript",
		mjs: "javascript",
		css: "css",
		map: "json",
		json: "json",
		woff: "font",
		woff2: "font",
		ttf: "font",
		otf: "font",
		eot: "font",
		svg: "svg",
		png: "png",
		jpg: "jpeg",
		jpeg: "jpeg",
		gif: "gif",
		ico: "image",
		webp: "webp"
	};
	const typeFits = (given, kind, path) => {
		if (kind === "page") return given === "text/html";
		if (kind === "static") {
			const ext = path.split(".").pop()?.toLowerCase() ?? "";
			const want = STATIC_TYPE_OF[ext];
			if (want === "font") return given.startsWith("font/");
			if (want === "image") return given.startsWith("image/");
			if (!want) return false;
			return given.includes(want);
		}
		return (
			["application/json", "text/html", "text/css"].includes(given) || /^(?:text|application)\/javascript|^image\/|^font\//.test(given)
		);
	};
	const checkedType = (headers, kind, path) => {
		const given = String(headers["content-type"] ?? "")
			.split(";")[0]
			.trim()
			.toLowerCase();
		return typeFits(given, kind, path) ? given || "application/octet-stream" : null;
	};

	const checkStatus = (status) => {
		if (status === 429) tooMany("run", "the console answered 429");
		if (status === 401) tooMany("run", "the console answered 401");
		if (status >= 500) {
			recentServerErrors++;
			if (recentServerErrors >= 3) tooMany("run", "three 5xx answers in a row");
		} else {
			recentServerErrors = 0;
		}
	};

	/**
	 * One browser request, as Playwright brings it. A handler error must never become an unhandled rejection, which would end the
	 * process without the teardown (lib-unifi#70 r1 M1): whatever the handler throws, the request is aborted, never continued.
	 */
	const handle = async (route) => {
		try {
			await handleRequest(route);
		} catch {
			await route.abort("blockedbyclient").catch(() => {});
		}
	};

	/** The handler's own body, under the catch. */
	const handleRequest = async (route) => {
		const request = route.request();
		const url = request.url();
		const method = request.method();
		const verdict = classifyRequest({ url, mode, site, method });
		record({
			method,
			url,
			outcome: verdict.allowed ? (verdict.madeUp ? "made-up" : verdict.kind) : "aborted",
			kind: verdict.kind,
			listed: verdict.listed,
			reason: verdict.reason
		});

		if (!verdict.allowed) {
			// A refused write is never sent, but its shape is the run's answer: the method, the path and the body's field names —
			// names only, never values.
			let fields;
			try {
				const body = request.postData();
				if (body) fields = Object.keys(JSON.parse(body));
			} catch {
				// The write's body is not JSON, or there is none: no field names to report.
			}
			blocked({ method, url, reason: verdict.reason, fields });
			await route.abort("blockedbyclient");
			return;
		}

		if (verdict.madeUp && method !== "GET") {
			// A write is never sent, not even for one of the made-up ids: the page gets the error, not a save. Its shape is the
			// run's answer, as with any refused write.
			let fields;
			try {
				const body = request.postData();
				if (body) fields = Object.keys(JSON.parse(body));
			} catch {
				// The write's body is not JSON, or there is none: no field names to report.
			}
			blocked({ method, url, reason: "a write is never sent, not even for a made-up id", fields });
			await route.abort("blockedbyclient");
			return;
		}

		if (verdict.madeUp) {
			// A made-up row's id: answered from the made-up rows, never fetched.
			const rows = madeUpRows[kindOf(verdict.path)] ?? buildMadeUpRows({ kind: kindOf(verdict.path), real: [], networks }).rows;
			if (onAnswer)
				onAnswer({
					url,
					status: 200,
					fields: summarizeFields(rows),
					list: true,
					madeUp: true,
					words: [...collectStringValues(rows, new Set())]
				});
			await route.fulfill({
				status: 200,
				contentType: "application/json",
				headers: { "cache-control": "no-store" },
				body: JSON.stringify({ meta: { rc: "ok" }, data: rows })
			});
			return;
		}

		if (verdict.kind === "page" || verdict.kind === "static") {
			const cached = pageCache.get(url);
			if (cached) {
				await route.fulfill({ ...cached.fulfill, headers: { ...cached.fulfill.headers, "cache-control": "no-store" } });
				return;
			}
			if (pageCache.size >= limits.pageFiles) tooMany("run", "more than 1,000 page files in memory");
			if (ended) {
				await route.abort("blockedbyclient");
				return;
			}
			while (pageInFlight >= limits.pageConcurrency) await new Promise((resolve) => setTimeout(resolve, 25));
			pageInFlight++;
			try {
				let answer;
				try {
					answer = await gate.read(url);
				} catch {
					// The gate refused (a redirect to a refused path, its own limits): the page gets nothing, and nothing hangs. The
					// reason is a fixed word (lib-unifi#70 r1 M3) — the gate's own sentence can name the console's origin.
					blocked({ method, url, reason: "the gate refused it" });
					await route.abort("blockedbyclient");
					return;
				}
				checkStatus(answer.status);
				const type = checkedType(answer.headers, verdict.kind, verdict.path);
				if (type === null) {
					blocked({ method, url, reason: `the answer's content type is not one the page gets` });
					await route.abort("blockedbyclient");
					return;
				}
				// A page or a static file is text the page reads directly: the session's own values are replaced wherever they sit in it
				// (lib-unifi#70 r2 L6) — the console's shell can carry the csrf token, a static .json the cookie's token.
				const body = typeof answer.body === "string" ? scrubSession(answer.body) : answer.body;
				const fulfill = { status: answer.status, contentType: type, body };
				pageCache.set(url, { fulfill });
				await route.fulfill({ ...fulfill, headers: { "cache-control": "no-store" } });
			} finally {
				pageInFlight--;
			}
			return;
		}

		// A data read: the tool fetches it, the answer is masked, the page gets the masked body.
		const search = url.split("?")[1];
		const key = `${method} ${verdict.path}${search ? `?${search}` : ""}`;
		const fetched = stepFetches.get(`${step}:${key}`) ?? 0;
		const cached = dataCache.get(key);
		if (cached && fetched >= limits.sameGetPerStep) {
			await route.fulfill({ ...cached.fulfill, headers: { ...cached.fulfill.headers, "cache-control": "no-store" } });
			return;
		}
		if (dataRun >= limits.dataPerRun) tooMany("run", "more than 600 data reads in the run");
		if ((stepFetches.get(step) ?? 0) >= limits.dataPerStep) tooMany("step", "more than 150 data reads in the step");
		if (ended) {
			await route.abort("blockedbyclient");
			return;
		}
		await dataGate();
		dataRun++;
		stepFetches.set(step, (stepFetches.get(step) ?? 0) + 1);
		stepFetches.set(`${step}:${key}`, fetched + 1);
		try {
			let answer;
			try {
				answer = await gate.read(url);
			} catch {
				// The gate refused (a redirect to a refused path, its own limits): the page gets nothing, and nothing hangs. The
				// reason is a fixed word (lib-unifi#70 r1 M3) — the gate's own sentence can name the console's origin.
				blocked({ method, url, reason: "the gate refused it" });
				await route.abort("blockedbyclient");
				return;
			}
			checkStatus(answer.status);
			let parsed;
			try {
				parsed = JSON.parse(answer.body);
			} catch {
				blocked({ method, url, reason: "the answer is not JSON" });
				await route.abort("blockedbyclient");
				return;
			}
			const masked = maskForPage(parsed, { path: verdict.path, site, isSessionValue, scrubSession, networks, madeUpIds, madeUpRows });
			const madeUpAnswer =
				Array.isArray(masked.rows) && masked.rows.some((row) => typeof row?.name === "string" && row.name.startsWith("lib-unifi-capture-"));
			if (onAnswer)
				onAnswer({
					url,
					status: answer.status,
					fields: summarizeFields(masked.body),
					list: Array.isArray(parsed) || Array.isArray(parsed?.data),
					madeUp: madeUpAnswer || undefined,
					// The raw answer's strings, for the "also appears as a value" note only (lib-unifi#70 r1 should-fix 8): the note
					// compares a path word against what the answer carried, which the mask must not rewrite first. They stay in
					// memory; the output keeps the masked fields only.
					words: [...collectStringValues(parsed, new Set())]
				});
			const fulfill = { status: answer.status, contentType: "application/json", body: JSON.stringify(masked.body) };
			dataCache.set(key, { fulfill });
			await route.fulfill({ ...fulfill, headers: { "cache-control": "no-store" } });
		} finally {
			dataDone();
		}
	};

	await context.route("**/*", handle);
	return {
		/** A new step: the per-step counts start over, and a step's own end is forgotten (lib-unifi#70 r1 should-fix 9). */
		nextStep: () => {
			step++;
			if (ended?.scope === "step") ended = null;
		},
		counts: () => ({ dataRun, dataInFlight, pageInFlight, step, cacheSize: dataCache.size, pageFiles: pageCache.size }),
		/** The end a limit reached, or null. */
		end: () => ended,
		stop: () => context.unroute("**/*", handle)
	};
}
