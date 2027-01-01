/**
 * Deploys a Cloudflare Worker from master: `pnpm run cf:deploy` for the cache
 * Worker, `pnpm run cf:deploy:uptime` for the uptime monitor, either with
 * `--dry-run` to do every check and stop short of deploying.
 *
 * `wrangler deploy` on its own bundles whatever is in the working directory,
 * from any branch. This refuses on the same terms as the app's deploy (see
 * release-checks.ts). After the cache Worker it lists the routes to set back
 * to fail open, which a deploy resets and nothing but the dashboard can set,
 * and checks that a page is being answered from the edge cache.
 */
import { readFileSync } from 'node:fs';
import https from 'node:https';
import { SITE_ORIGIN } from '#lib/site.ts';
import { refuse, requireReleasable, run } from './release-checks.ts';

const CONFIGS: Record<string, string> = { cache: 'wrangler.toml', uptime: 'wrangler.uptime.toml' };

/** A page the cache Worker covers, and that every deploy leaves in place. */
const PROBE_URL = `${SITE_ORIGIN}/privacy`;
const PROBE_DEADLINE_MS = 60_000;
const PROBE_INTERVAL_MS = 5_000;

/**
 * Cloudflare's own answer to whether a response came from the cache, which the
 * Cache API sets on what `cache.match` returns.
 */
function cacheStatus(): Promise<string> {
	return new Promise((resolve) => {
		const request = https.request(
			PROBE_URL,
			{
				headers: { 'accept-language': 'en', 'user-agent': 'numbrrs-deploy-check' },
				agent: false,
				timeout: 10_000
			},
			(response) => {
				response.resume();
				const status = response.headers['cf-cache-status'];
				resolve(
					`${response.statusCode} ${typeof status === 'string' ? status : 'no cf-cache-status'}`
				);
			}
		);
		request.on('timeout', () => request.destroy(new Error('timed out')));
		request.on('error', (err) => resolve(err.message));
		request.end();
	});
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The second of two requests should be a hit: the first stores the page if it
 * wasn't already. Tried until the deadline, since a new version takes a moment
 * to reach every data centre. Returns what came back instead, or null on a hit.
 */
async function probeCache(): Promise<string | null> {
	const deadline = Date.now() + PROBE_DEADLINE_MS;
	for (;;) {
		await cacheStatus();
		const got = await cacheStatus();
		if (got === '200 HIT') return null;
		if (Date.now() + PROBE_INTERVAL_MS > deadline) return got;
		await sleep(PROBE_INTERVAL_MS);
	}
}

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const [worker = 'cache', ...extra] = args.filter((arg) => arg !== '--dry-run');
const config = CONFIGS[worker];
if (!config || extra.length > 0) {
	refuse(`usage: node scripts/cf-deploy.ts [${Object.keys(CONFIGS).join('|')}] [--dry-run]`);
}

const sha = requireReleasable();
const deployArgs = ['exec', 'wrangler', 'deploy', '-c', config];
const routes = [...readFileSync(config, 'utf8').matchAll(/pattern\s*=\s*"([^"]+)"/g)].map(
	(match) => match[1]
);

if (dryRun) {
	console.log(`\nDry run. Every check passed; this would now run:\n  pnpm ${deployArgs.join(' ')}`);
	process.exit(0);
}

if (run('pnpm', deployArgs) !== 0) refuse('wrangler deploy failed');

if (routes.length > 0) {
	console.log(
		'\nThe deploy has reset every route to fail closed. Set each back to fail open:\nCloudflare dashboard → Workers & Pages → the Worker → Settings → Domains & Routes.'
	);
	for (const route of routes) console.log(`  [ ] ${route}`);
}

if (worker === 'cache') {
	console.log(`\nChecking that ${PROBE_URL} is answered from the edge cache...`);
	const failed = await probeCache();
	if (failed) {
		refuse(
			`the Worker deployed, but a second request still came back as "${failed}", not "200 HIT". Check the routes in the dashboard and \`pnpm exec wrangler tail\`.`
		);
	}
	console.log('  ok    200 HIT');
}

console.log(`\nDeployed ${sha.slice(0, 7)} to the ${worker} Worker.`);
