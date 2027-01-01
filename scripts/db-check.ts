/**
 * Fails when schema.ts has changes no migration in drizzle/ carries: it runs
 * `drizzle-kit generate` and refuses if that wrote anything. Run by
 * `pnpm run db:check`, locally and in CI. On a clean checkout a failure leaves
 * the generated files behind, which are the migration that was forgotten.
 */
import { spawnSync } from 'node:child_process';

function output(command: string, args: string[]): string {
	// pnpm is a .cmd on Windows, which cannot be spawned without a shell, and
	// Node wants a shell's command as one string. None of these has a space.
	const result =
		process.platform === 'win32' && command === 'pnpm'
			? spawnSync([command, ...args].join(' '), { encoding: 'utf8', shell: true })
			: spawnSync(command, args, { encoding: 'utf8' });
	if (result.status !== 0) {
		console.error((result.stderr || result.stdout).trim());
		process.exit(1);
	}
	return result.stdout.trim();
}

const before = output('git', ['status', '--porcelain', '--', 'drizzle']);
output('pnpm', ['exec', 'drizzle-kit', 'generate']);
const after = output('git', ['status', '--porcelain', '--', 'drizzle']);
if (after !== before) {
	console.error(
		'schema.ts has changes that no migration carries. `pnpm run db:generate -- --name <kebab-case>` writes one.'
	);
	process.exit(1);
}
console.log('schema.ts and drizzle/ agree.');
