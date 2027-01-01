import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';
import { initDb } from '#lib/server/db/index.ts';
import { seedTeam } from '#lib/server/testing.ts';
import { GET } from './+server.ts';

async function sitemap(): Promise<string> {
	const response = await GET({} as Parameters<typeof GET>[0]);
	return response.text();
}

const locs = (xml: string) => [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1]);

beforeEach(() => {
	initDb(new Database(':memory:'));
});

describe('sitemap.xml', () => {
	it('lists the fixed pages and every team, in both languages', async () => {
		seedTeam('nhl', 'TOR');

		expect(locs(await sitemap())).toEqual([
			'https://numbrrs.app/',
			'https://numbrrs.app/fr',
			'https://numbrrs.app/how-to-play',
			'https://numbrrs.app/fr/how-to-play',
			'https://numbrrs.app/privacy',
			'https://numbrrs.app/fr/privacy',
			'https://numbrrs.app/game/nhl/TOR',
			'https://numbrrs.app/fr/game/nhl/TOR'
		]);
	});

	it('quotes a team code from a feed instead of trusting it as markup', async () => {
		// Codes are whatever a league's feed says they are. One that carries XML
		// syntax must come out as text, not break the document or add to it.
		seedTeam('ohl', 'A&W');
		seedTeam('ohl', '</loc><loc>https://example.com/');
		seedTeam('ohl', `Q"'`);

		const xml = await sitemap();

		expect(xml).toContain('<loc>https://numbrrs.app/game/ohl/A&amp;W</loc>');
		expect(xml).toContain(
			'<loc>https://numbrrs.app/game/ohl/&lt;/loc&gt;&lt;loc&gt;https://example.com/</loc>'
		);
		expect(xml).toContain('<loc>https://numbrrs.app/game/ohl/Q&quot;&apos;</loc>');
		// Three fixed pages and three teams, each in two languages, and nothing more.
		expect(locs(xml)).toHaveLength(12);
		expect(xml).not.toMatch(/&(?!(amp|lt|gt|quot|apos);)/);
	});
});
