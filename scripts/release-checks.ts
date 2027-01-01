/**
 * What has to be true before anything goes out, shared by the app's deploy
 * (`scripts/deploy.ts`) and the Workers' (`scripts/cf-deploy.ts`): the
 * working directory is exactly the commit at the tip of origin/master, and CI
 * passed for that commit. Both deploys ship the directory, not the commit, so
 * without these a deploy can carry work that was never committed or tested.
 *
 * Plain Node (which runs the TypeScript directly) with no dependencies, and no shell in between: git and gh are run
 * directly, so it behaves the same from PowerShell and Git Bash.
 */
import { spawnSync } from 'node:child_process';
import { basename } from 'node:path';

const BRANCH = 'master';
const WORKFLOW = 'ci.yml';

/** The fields of a run that `gh run list --json` is asked for. */
interface CiRun {
	databaseId: number;
	status: string;
	conclusion: string | null;
}

/**
 * Stop, saying why, under the name of the script that was run.
 */
export function refuse(message: string): never {
	console.error(`\n${basename(process.argv[1] ?? 'deploy', '.ts')}: ${message}`);
	process.exit(1);
}

/**
 * Run a command and return what it printed. Any failure ends the deploy: every
 * call here is a precondition, and a check that could not be made has not passed.
 */
export function read(command: string, args: string[]): string {
	const result = spawnSync(command, args, { encoding: 'utf8' });
	if (result.error) refuse(`could not run ${command}: ${result.error.message}`);
	if (result.status !== 0) {
		refuse(`\`${command} ${args.join(' ')}\` failed:\n${(result.stderr || result.stdout).trim()}`);
	}
	// Only the end: `git status --porcelain` lines start with a significant space.
	return result.stdout.trimEnd();
}

/**
 * Run a command with its output going straight to the terminal, and return its
 * exit code.
 */
export function run(command: string, args: string[]): number {
	// A shell on Windows only, where pnpm is a .cmd that cannot be spawned
	// without one. Node wants a shell's command as one string. Every argument
	// here is the script's own, never input, and none has a space in it.
	const result =
		process.platform === 'win32' && command === 'pnpm'
			? spawnSync([command, ...args].join(' '), { stdio: 'inherit', shell: true })
			: spawnSync(command, args, { stdio: 'inherit' });
	if (result.error) refuse(`could not run ${command}: ${result.error.message}`);
	return result.status ?? 1;
}

/**
 * The CI run for a commit on master, newest first if it was run more than once.
 * Limited to push runs on the branch: a pull request's run can carry the same
 * commit hash while having tested it merged into a different base.
 */
function ciRun(sha: string): CiRun | undefined {
	const out = read('gh', [
		'run',
		'list',
		'--workflow',
		WORKFLOW,
		'--commit',
		sha,
		'--branch',
		BRANCH,
		'--event',
		'push',
		'--json',
		'databaseId,status,conclusion'
	]);
	return (JSON.parse(out) as CiRun[])[0];
}

/**
 * Refuse unless the working directory is the tested tip of master, waiting
 * for CI if it is still running. Returns the commit that will be deployed.
 */
export function requireReleasable(): string {
	// Untracked files count as well: what is deployed is built from the
	// directory, not from the commit.
	const dirty = read('git', ['status', '--porcelain']);
	if (dirty) refuse(`the working tree has changes that are not committed:\n${dirty}`);

	const branch = read('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
	if (branch !== BRANCH) refuse(`on ${branch}; deploys go out from ${BRANCH}`);

	read('git', ['fetch', '--quiet', 'origin', BRANCH]);
	const sha = read('git', ['rev-parse', 'HEAD']);
	const remoteSha = read('git', ['rev-parse', `origin/${BRANCH}`]);
	if (sha !== remoteSha) {
		refuse(
			`HEAD (${sha.slice(0, 7)}) is not origin/${BRANCH} (${remoteSha.slice(0, 7)}); push or pull first, so that what is deployed is what CI tested`
		);
	}

	let ci = ciRun(sha);
	if (!ci) {
		refuse(
			`no ${WORKFLOW} run found for ${sha.slice(0, 7)}; if it was only just pushed, give GitHub a moment and try again`
		);
	}
	if (ci.status !== 'completed') {
		console.log(`CI run ${ci.databaseId} is ${ci.status}; waiting for it...`);
		// The exit code is not the verdict here; the run is read back below.
		run('gh', ['run', 'watch', String(ci.databaseId), '--exit-status']);
		ci = ciRun(sha);
	}
	if (!ci || ci.status !== 'completed' || ci.conclusion !== 'success') {
		refuse(
			`CI did not pass for ${sha.slice(0, 7)} (${ci ? `run ${ci.databaseId}: ${ci.conclusion ?? ci.status}` : 'run not found'}); see \`gh run view ${ci?.databaseId ?? ''} --log-failed\``
		);
	}
	console.log(`CI run ${ci.databaseId} passed for ${sha.slice(0, 7)}.`);
	return sha;
}
