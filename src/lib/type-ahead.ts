/**
 * Type to find, for the answers on a card: the letters typed move focus to
 * the first answer with a name that starts with them, the way a list box or a
 * menu does. It only moves focus — Enter still has to answer — so a stray key
 * is never a guess.
 */

/** How long a pause starts the typing over, in ms: the usual list-box figure. */
export const TYPE_AHEAD_PAUSE = 800;

/** Lower case with the accents off, so "el" finds Élie and "o" finds Ólafur. */
export function fold(text: string): string {
	return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/**
 * Whether a key is one that spells a name. A space is not, since it presses
 * the button that has focus; nor is anything held with Ctrl, Alt or Cmd,
 * which belongs to the browser.
 */
export function spellsName(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'altKey' | 'metaKey'>) {
	if (event.ctrlKey || event.altKey || event.metaKey) return false;
	return event.key.length === 1 && /[\p{L}'’.-]/u.test(event.key);
}

/**
 * Which of `names` the letters typed so far go to, or -1 for none. Each entry
 * is one answer's names (first and last); it matches when either starts with
 * what was typed. The search starts at `current` and wraps, so typing more of
 * the name that has focus keeps it there.
 *
 * The same letter over and over is the exception, as it is in a list box: it
 * steps from one answer starting with that letter to the next.
 */
export function typeAheadMatch(
	names: readonly (readonly string[])[],
	typed: string,
	current: number
): number {
	const first = typed[0];
	if (first === undefined || names.length === 0) return -1;
	const stepping = [...typed].every((letter) => letter === first);
	const query = fold(stepping ? first : typed);
	const from = stepping ? current + 1 : Math.max(current, 0);
	for (let step = 0; step < names.length; step++) {
		const index = (from + step) % names.length;
		if (names[index]!.some((name) => fold(name).startsWith(query))) return index;
	}
	return -1;
}
