import { expect, type Locator, type Page } from '@playwright/test';

/**
 * What the specs share about finding their way around the game page. Kept in
 * one place because each encodes a piece of its markup: when the card or the
 * level menu changes, this is the one file to follow it.
 */

/** A team's game page, as the fixture's teams are addressed. */
export function gamePath(team: { league: string; code: string }): string {
	return `/game/${team.league}/${team.code}`;
}

/** The text of a card's number, as the card shows it: `#27`. */
export const NUMBER_PATTERN = /^#\d+$/;

export function fullName(player: { firstName: string; lastName: string }): string {
	return `${player.firstName} ${player.lastName}`;
}

/** The progress bar, when what it says starts with this: the count of players
 *  left, which is said and not shown. */
export const progressSays = (page: Page, text: string) =>
	page.locator(`[role="progressbar"][aria-valuetext^="${text}"]`);

/** And when it says this anywhere: what has become of the medal. */
export const progressMentions = (page: Page, text: string) =>
	page.locator(`[role="progressbar"][aria-valuetext*="${text}"]`);

/** The front of the card in the draw pile — the first of the two card slots.
 *  Once it is on screen the page has hydrated: the server's markup holds an
 *  undealt deck, and the first card is only turned up by the browser. */
export function drawnCard(page: Page) {
	return page.locator('.card-slot').first().getByText(NUMBER_PATTERN).first();
}

/** The number on the card being asked about. */
export async function drawnNumber(page: Page): Promise<number> {
	return Number((await drawnCard(page).innerText()).slice(1));
}

/** Switch level through the menu in the site nav. */
export async function chooseLevel(page: Page, level: string): Promise<void> {
	await page.getByRole('button', { name: 'Level' }).click();
	await page.getByRole('menuitemradio', { name: level }).click();
}

/** A player's row in the roster drawer. */
export function rosterEntry(page: Page, player: { firstName: string; lastName: string }) {
	return page.locator('li').filter({ hasText: fullName(player) });
}

/**
 * At least 24 px each way: the WCAG 2.5.8 minimum, met by size rather than by
 * the room left around the button, which a later change nearby could take away.
 */
export async function expectTapTarget(target: Locator) {
	const box = await target.boundingBox();
	expect(box).not.toBeNull();
	expect(box!.width).toBeGreaterThanOrEqual(24);
	expect(box!.height).toBeGreaterThanOrEqual(24);
}

/** The end-of-game summary, however it is headed: see `expectEndHeading`. */
export function endSummary(page: Page) {
	return page.getByRole('group').and(page.locator('[data-summary]'));
}

/** The summary's heading, which is also its name: praise for a run without a
 *  miss, and a plain "Finished!" after any other. */
export async function expectEndHeading(page: Page, perfect: boolean) {
	await expect(endSummary(page)).toHaveAccessibleName(perfect ? 'Congratulations!' : 'Finished!');
}
