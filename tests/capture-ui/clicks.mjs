/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/capture-ui/clicks.mjs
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
 * @fileoverview The capture tool's clicks (DESIGN-70, "Clicks"): only the words in the table below are ever clicked, with
 * Playwright's role and label lookups at `exact: true` and exactly one match — none or two, the step reports and does not click. A
 * menu word matches only a link, a tab or a menu item, never a switch, a checkbox or anything with a pressed state. The only switch
 * ever used is Fixed IP, inside our made-up row's form. Save and Apply are clicked only when the form shows our made-up name or
 * address, checked directly before the click. The save itself never reaches the console: the page boundary refuses it, and the step
 * reads the aborted shape. An aborted save gives an error or a spinner; the next step starts with a fresh page.
 */

/**
 * The steps, in the design's table's order. RADIUS and DNS creation are pass 2 and are not built; the admins and history steps only
 * walk the menus, because what they answer is the GETs they cause.
 * @type {{ name: string, actions: ({ click: string } | { clickRow: true } | { toggle: string } | { save: string[] })[] }[]}
 */
export const STEPS = [
	{
		name: "fixed-ip",
		actions: [{ click: "Clients" }, { clickRow: true }, { click: "Settings" }, { toggle: "Fixed IP" }, { save: ["Save", "Apply"] }]
	},
	{
		name: "admins",
		actions: [{ click: "Admins & Users" }, { click: "Admins" }]
	},
	{
		name: "history",
		actions: [{ click: "Clients" }, { click: "Offline/History" }]
	}
];

/** The roles a menu word may have. A switch, a checkbox or a pressed control never matches. */
const MENU_ROLES = ["link", "tab", "menuitem"];

/** The roles our own row may have. */
const ROW_ROLES = ["row", "link", "button", "cell"];

/** How long a step waits for a word to appear. */
const WORD_TIMEOUT_MS = 10000;

/**
 * Runs one step. Returns what the step did and saw; a word that is not found or matches twice is reported, not clicked, and the
 * step goes on. `ours` are the made-up row's names and addresses.
 * @param {{
 *   page: import("playwright").Page,
 *   step: { name: string, actions: object[] },
 *   ours: string[],
 *   onEvent?: (event: { kind: string, word?: string, detail?: string }) => void
 * }} options
 */
export async function runStep({ page, step, ours, onEvent }) {
	const events = [];
	const say = (event) => {
		events.push(event);
		onEvent?.(event);
	};
	for (const action of step.actions) {
		if (action.click !== undefined) await clickWord(page, action.click, MENU_ROLES, say, "word");
		else if (action.clickRow) await clickWord(page, ours[0], ROW_ROLES, say, "our-row");
		else if (action.toggle !== undefined) await clickWord(page, action.toggle, ["switch"], say, "switch");
		else if (action.save) await trySave(page, action.save, ours, say);
	}
	return events;
}

/** Clicks the one control whose accessible name is exactly the word, in one of the given roles. */
async function clickWord(page, word, roles, say, kind) {
	const found = await findExactlyOne(page, word, roles);
	if (!found.ok) {
		say({ kind: `${kind}-${found.count === 0 ? "not-found" : "ambiguous"}`, word });
		return false;
	}
	try {
		await found.locator.click({ timeout: WORD_TIMEOUT_MS });
		say({ kind: kind === "our-row" ? "clicked-our-row" : kind === "switch" ? "toggled" : "clicked", word });
		return true;
	} catch (err) {
		say({ kind: "click-failed", word, detail: String(err?.message ?? err).slice(0, 120) });
		return false;
	}
}

/**
 * Save or Apply, but only when the page shows one of our made-up names or addresses — checked directly before the click. The click
 * is the step's last act: the boundary refuses the write, the page shows an error or a spinner, and the run records the aborted
 * shape. A button that is missing on a View Only account is the design's "this account is View Only" case.
 */
async function trySave(page, words, ours, say) {
	let foundAny = false;
	for (const word of words) {
		const found = await findExactlyOne(page, word, ["button"]);
		if (!found.ok) continue;
		foundAny = true;
		let showsOurs = false;
		for (const marker of ours) {
			if (
				await page
					.getByText(marker, { exact: false })
					.first()
					.isVisible()
					.catch(() => false)
			) {
				showsOurs = true;
				break;
			}
		}
		if (!showsOurs) {
			say({ kind: "save-skipped", word, detail: "the form does not show a made-up name or address" });
			continue;
		}
		try {
			await found.locator.click({ timeout: WORD_TIMEOUT_MS });
			say({ kind: "save-clicked", word });
		} catch (err) {
			say({ kind: "click-failed", word, detail: String(err?.message ?? err).slice(0, 120) });
		}
		return;
	}
	if (!foundAny) say({ kind: "save-not-found", word: words.join("/") });
}

/** Every interactive role a word could match: the word must be unambiguous across all of them, not only the allowed ones. */
const ALL_ROLES = [
	"link",
	"tab",
	"menuitem",
	"button",
	"checkbox",
	"switch",
	"option",
	"menuitemcheckbox",
	"menuitemradio",
	"treeitem",
	"row",
	"cell"
];

/**
 * Counts the controls whose accessible name is exactly the word, over every interactive role. Exactly one may match, and it must be
 * one of the allowed roles for the action; a word that also sits on a control the action may never touch is ambiguous, and a word
 * that only sits on one is simply not there for this action.
 */
async function findExactlyOne(page, word, allowedRoles) {
	const countPass = async () => {
		let count = 0;
		let locator = null;
		for (const role of ALL_ROLES) {
			const candidates = page.getByRole(role, { name: word, exact: true });
			const found = await candidates.count();
			if (found > 0) {
				count += found;
				if (allowedRoles.includes(role)) locator = locator ?? candidates.first();
			}
		}
		return { count, locator };
	};
	// A view renders after its data arrives, so the count is polled, not taken once.
	const deadline = Date.now() + 3000;
	for (;;) {
		const { count, locator } = await countPass();
		if (count === 1 && locator) return { ok: true, locator, count };
		if (count > 1) return { ok: false, count, locator: null };
		if (Date.now() > deadline) return { ok: false, count: 0, locator: null };
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
}
