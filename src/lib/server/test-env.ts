/**
 * What tests see in place of `$app/env/private`: every variable src/env.ts
 * declares, each as the app sees it when unset, except the database, which is
 * pointed at memory so nothing can open a real file. src/test-setup.ts installs
 * it for every test file; see there for why the module is replaced outright.
 *
 * A file that needs a value mocks the module again, spreading this and setting
 * what it needs, so a new variable is added here and nowhere else:
 *
 *     vi.mock('$app/env/private', async () => ({
 *         ...(await import('#lib/server/test-env.ts')).UNSET_ENV,
 *         EDGE_TOKEN: 'a-token'
 *     }));
 *
 * Imported inside a mock factory, which runs before anything else in the file,
 * so this module must import nothing at run time: above all not the
 * environment it stands in for.
 */
export const UNSET_ENV = {
	ALERT_WEBHOOK_URL: undefined,
	ADMIN_TOKEN: undefined,
	ADMIN_DIRECT: false,
	EDGE_TOKEN: undefined,
	CLOUDFLARE_PURGE_TOKEN: undefined,
	CLOUDFLARE_ZONE_ID: undefined,
	FLY_APP_NAME: undefined,
	DATABASE_URL: ':memory:'
} satisfies typeof import('$app/env/private');
