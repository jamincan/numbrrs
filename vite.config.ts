import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	plugins: [
		tailwindcss(),
		sveltekit({
			adapter: adapter(),
			// Deploys rotate every chunk hash, so a tab left open across one asks for
			// modules that no longer exist and dies on the next lazy import. Polling
			// lets the client notice a new build; +layout.svelte turns that into a
			// reload. Five minutes is well under how long a game sits idle in a tab,
			// and the poll is one request for a few bytes.
			version: { pollInterval: 5 * 60 * 1000 },
			// SvelteKit hashes its own inline scripts to satisfy script-src. Hashes,
			// not nonces: the edge cache serves one copy of a page to everyone for
			// hours, and a nonce everyone has been sent protects nothing. A hash
			// belongs to the script's text, so a cached copy is as safe as a fresh one.
			// unsafe-inline is scoped to style-src-attr only: the team-color theming
			// is inline style attributes throughout, but nothing needs an injected
			// <style> element, so style-src-elem stays at style-src's default of
			// 'self'. Player headshots and feed logos come from the leagues' CDNs,
			// hence the broad img-src. form-action is spelled out because it is one
			// of the directives that does not inherit from default-src: left off,
			// an injected <form> could post anywhere.
			csp: {
				mode: 'hash',
				directives: {
					'default-src': ['self'],
					'script-src': ['self'],
					'style-src': ['self'],
					'style-src-attr': ['unsafe-inline'],
					'font-src': ['self'],
					'img-src': ['self', 'https:', 'data:'],
					'connect-src': ['self'],
					'object-src': ['none'],
					'base-uri': ['self'],
					// The second origin is the Cloudflare Access login (ACCESS_TEAM_DOMAIN
					// in cloudflare-access.ts). Chrome applies form-action to redirects
					// too, and posting the /admin login after the Access session has
					// lapsed is answered with a redirect there.
					'form-action': ['self', 'https://proud-brook-b283.cloudflareaccess.com'],
					'frame-ancestors': ['none']
				}
			}
		})
	],
	test: {
		include: ['src/**/*.test.ts', 'cloudflare/**/*.test.ts'],
		setupFiles: ['./src/test-setup.ts']
	}
});
