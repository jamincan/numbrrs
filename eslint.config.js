import path from 'node:path';
import { includeIgnoreFile } from '@eslint/compat';
import js from '@eslint/js';
import svelte from 'eslint-plugin-svelte';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import ts from 'typescript-eslint';
import { loadConfig } from '@sveltejs/load-config';

const svelteConfig = (await loadConfig('./', { traverse: false }))?.config;

const gitignorePath = path.resolve(import.meta.dirname, '.gitignore');

export default defineConfig(
	includeIgnoreFile(gitignorePath),
	js.configs.recommended,
	ts.configs.recommended,
	svelte.configs.recommended,
	{
		languageOptions: { globals: { ...globals.browser, ...globals.node } },
		rules: {
			// typescript-eslint strongly recommend that you do not use the no-undef lint rule on TypeScript projects.
			// see: https://typescript-eslint.io/troubleshooting/faqs/eslint/#i-get-errors-from-the-no-undef-rule-about-global-variables-not-being-defined-even-though-there-are-no-typescript-errors
			'no-undef': 'off'
		}
	},
	{
		// One way to import a module. Across folders it is `#lib/…` (package.json
		// `imports`), never `../`, so a file can move without its imports breaking;
		// within a folder, `./…`. Either way the file is named in full: plain Node,
		// which runs scripts/ and resolves every import they reach, has no other
		// way to find a .ts file.
		rules: {
			'no-restricted-imports': [
				'error',
				{
					patterns: [
						{
							regex: '^\\.\\./',
							message: "Import from another folder through '#lib/…', not '../'."
						},
						{
							regex:
								'^(\\.\\.?/|#lib/)(?!.*\\.(ts|svelte|js|mjs|json|css|svg|png|webp|avif)$)(?!(.*/)?\\$types$)',
							message: 'Name the file in full, extension included.'
						}
					]
				}
			]
		}
	},
	{
		files: ['**/*.svelte', '**/*.svelte.ts', '**/*.svelte.js'],
		languageOptions: {
			parserOptions: {
				projectService: true,
				extraFileExtensions: ['.svelte'],
				parser: ts.parser,
				svelteConfig
			}
		}
	},
	{
		// The rules that need type information, and so a tsconfig that includes
		// the file: the root one, or cloudflare/'s for the Worker. The first three
		// catch a promise that is dropped, or used where a plain value is expected
		// — the kind of mistake that type-checks and then fails without a trace.
		// The no-unsafe ones stop an `any` from spreading: from an untyped mock, a
		// JSON.parse, or a route the linter can't see SvelteKit's types for, into
		// code the compiler then checks against nothing.
		files: ['**/*.ts', '**/*.svelte'],
		languageOptions: {
			parserOptions: {
				projectService: true,
				extraFileExtensions: ['.svelte']
			}
		},
		rules: {
			'@typescript-eslint/no-floating-promises': 'error',
			'@typescript-eslint/no-misused-promises': 'error',
			'@typescript-eslint/await-thenable': 'error',
			'@typescript-eslint/no-unsafe-assignment': 'error',
			'@typescript-eslint/no-unsafe-member-access': 'error',
			'@typescript-eslint/no-unsafe-call': 'error',
			'@typescript-eslint/no-unsafe-return': 'error',
			'@typescript-eslint/no-unsafe-argument': 'error',
			'@typescript-eslint/use-unknown-in-catch-callback-variable': 'error',
			'@typescript-eslint/switch-exhaustiveness-check': 'error'
		}
	}
);
