import { defineEnvVars } from '@sveltejs/kit/env';

// All of these are read when the server starts (none is `static`), so a Fly
// secret takes effect on the restart that setting it triggers, with no rebuild.
// None is required: each one's absence is a supported state rather than a
// misconfiguration.
export const variables = defineEnvVars({
	ALERT_WEBHOOK_URL: {
		description:
			'Discord webhook for error alerts. Unset or blank: errors are recorded, not posted.',
		schema: (input) => input
	},
	ADMIN_TOKEN: {
		description: 'Bearer secret for /admin. Unset: the admin page reports itself unconfigured.',
		schema: (input) => input
	},
	ADMIN_DIRECT: {
		description:
			'Emergency switch for when Cloudflare is down. 1 or true: numbrrs.fly.dev serves the whole site directly instead of redirecting to numbrrs.app, /admin skips the Cloudflare Access check and needs only the token, and an alert is raised at every boot. Unset: the redirect and the Access check are both on.',
		schema: (input) => input === '1' || input?.toLowerCase() === 'true'
	},
	EDGE_TOKEN: {
		description:
			'Secret shared with the cache Worker, which sends it as a bearer token when it reports page views or its own errors to the origin. Unset: those reports are refused.',
		schema: (input) => input
	},
	CLOUDFLARE_PURGE_TOKEN: {
		description:
			'Cloudflare API token with the Cache Purge permission on the numbrrs.app zone, and nothing else. Lets the server take changed pages out of the edge cache. Unset, or CLOUDFLARE_ZONE_ID unset: nothing is purged, so the edge goes on serving a page as it was, after a roster change or a deploy, for up to 12 hours.',
		schema: (input) => input
	},
	CLOUDFLARE_ZONE_ID: {
		description:
			"Zone ID of numbrrs.app, from the zone's Overview page in the Cloudflare dashboard. Not a secret, but needed alongside CLOUDFLARE_PURGE_TOKEN.",
		schema: (input) => input
	},
	FLY_APP_NAME: {
		description:
			"Set by Fly on its machines, never by hand. Only the app named in fly.toml purges the edge cache: a local build or another Fly app that holds the purge secrets syncs into a database of its own, and would empty the real site's cache over changes the real site never made.",
		schema: (input) => input
	},
	DATABASE_URL: {
		description:
			'SQLite file path. Unset: local.db in the working directory, in dev only; a production build refuses to start without it.',
		schema: (input) => input
	}
});
