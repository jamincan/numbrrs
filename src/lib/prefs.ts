/**
 * The settings a visitor's browser keeps between visits: the level they play
 * at, and whether they have sent away the hint about the level menu. Both live
 * in localStorage.
 */

import { browser } from '$app/env';
import { DEFAULT_LEVEL, isLevelKey, type LevelKey } from '#lib/game.ts';

// Named for what it held before the levels had names: the number of answers on
// a card. The key is kept so a returning visitor's setting carries over, and
// because the privacy page names it.
const LEVEL_STORAGE_KEY = 'numbrrs_difficulty';

// Set once the hint that points out the level menu has been sent away, so
// that it is not shown again. The privacy page names this key too.
const LEVEL_HINT_KEY = 'numbrrs_level_hint';

/** What the setting used to be stored as, and the level nearest each one. */
const LEGACY_LEVELS: Partial<Record<string, LevelKey>> = {
	'2': 'learn',
	'4': 'easy',
	'8': 'medium',
	Infinity: 'hard'
};

// Reading and writing are both wrapped because localStorage throws rather
// than degrading when storage is unavailable — Safari private browsing, site
// data blocked, iOS under storage pressure. The first write happens while the
// game is being constructed, so an unguarded throw wouldn't just lose the
// setting, it would take the whole game down with it. Someone who can't
// persist a preference should still be able to play.
//
// Anything unexpected in storage (a hand-edited value) falls back to Learn.
export function loadLevel(): LevelKey {
	if (!browser) return DEFAULT_LEVEL;
	try {
		const stored = localStorage.getItem(LEVEL_STORAGE_KEY);
		if (isLevelKey(stored)) return stored;
		return (stored !== null && LEGACY_LEVELS[stored]) || DEFAULT_LEVEL;
	} catch {
		return DEFAULT_LEVEL;
	}
}

/**
 * Whether the hint about the level menu has been sent away in this browser.
 * Where storage can't be read it has not, as far as anyone can tell: the hint
 * is shown, and sending it away lasts for the page.
 */
export function levelHintSeen(): boolean {
	if (!browser) return false;
	try {
		return localStorage.getItem(LEVEL_HINT_KEY) !== null;
	} catch {
		return false;
	}
}

export function markLevelHintSeen(): void {
	if (!browser) return;
	try {
		localStorage.setItem(LEVEL_HINT_KEY, '1');
	} catch {
		// Then it is only gone for this page.
	}
}

export function saveLevel(value: LevelKey): void {
	if (!browser) return;
	try {
		localStorage.setItem(LEVEL_STORAGE_KEY, value);
	} catch {
		// Nothing else reads this, so the setting simply stays in memory for
		// the session rather than surviving a reload.
	}
}
