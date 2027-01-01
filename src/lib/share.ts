import type { Medal } from '#lib/game.ts';

const MEDAL_EMOJI: Record<Medal, string> = { bronze: '🥉', silver: '🥈', gold: '🥇' };

/** Numbers to a line: two short lines read better in a chat than one long one. */
const PER_LINE = 13;

export interface ShareResult {
	/** The team's name in the page's language. */
	team: string;
	/** The level the run counts as, in the page's language. */
	level: string;
	/** Only when the run earned it. */
	medal: Medal | null;
	found: number;
	total: number;
	/** By sweater number: see `GameState.scorecard`. */
	scorecard: readonly { sweaterNumber: number; hit: boolean }[];
	/**
	 * The team's page, without a query string: a link with one is not routed
	 * through the cache Worker, so every friend who followed it would reach the
	 * origin.
	 */
	url: string;
}

/**
 * A finished run as plain text, for pasting anywhere. A square beside each
 * number says whether it was named on the first try: a chat cannot colour
 * the number itself.
 */
export function shareText(result: ShareResult): string {
	const heading = ['Numbrrs', result.team, result.level].join(' · ');
	const cells = result.scorecard.map(
		({ sweaterNumber, hit }) => `${hit ? '🟩' : '🟥'} ${sweaterNumber}`
	);
	const rows: string[] = [];
	for (let i = 0; i < cells.length; i += PER_LINE)
		rows.push(cells.slice(i, i + PER_LINE).join(' '));
	return [
		result.medal ? `${heading} ${MEDAL_EMOJI[result.medal]}` : heading,
		`${result.found}/${result.total}`,
		...rows,
		result.url
	].join('\n');
}
