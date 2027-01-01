# Contributing to Numbrrs

Bugs and ideas are welcome as [issues](https://github.com/jamincan/numbrrs/issues),
and changes as [pull requests](https://github.com/jamincan/numbrrs/pulls). This
page is what you need to work on the code.

## What you need

- **Node 26 or later.** An install on an older Node stops with an error
  (`engineStrict`), rather than passing tests that production would not.
- **pnpm 11.** `package.json` pins the version; `corepack enable` picks it up.

Nothing else: no accounts, and no keys. The league feeds are public.

## Running locally

```bash
pnpm install
pnpm dev
```

The first page you open fetches the real team lists from the NHL and
HockeyTech, and opening a team fetches its roster: a local server talks to the
same feeds as production. What it fetches is kept in `local.db` in the project
root, which is ignored by git. Delete it to start again from nothing.

## Changing the database schema

Edit `src/lib/server/db/schema.ts`, then write the migration with a kebab-case
name (the older ones have drizzle's generated names, and stay that way):

```bash
pnpm run db:generate -- --name add-something
```

`pnpm run db:check`, which CI also runs, fails while `schema.ts` has a change
no migration carries.

## Tools

- `pnpm run og-image` renders the link-preview image and the PNG icons into
  `static/` (`scripts/og-image.ts`). They are committed, so it only needs
  running when they should change.
- `node scripts/contrast-check.ts` reports the contrast of the text on every
  team's cards. The unit tests run it, and fail below 4.5:1.

## Running the production build locally

`vite dev` needs nothing extra, but the built server needs two things to reach
`/admin`. It derives its origin from the `Host` header and assumes `https`, so form
posts (the `/admin` login) fail the cross-site check over plain http. Set `ORIGIN`
to match. It also requires a Cloudflare Access token on `/admin`, so set
`ADMIN_DIRECT=1` to skip that. A server started with that switch raises an alert
saying so, which is the point of it in production and noise here, hence the
blank `ALERT_WEBHOOK_URL`: it keeps a webhook exported in the shell out of it.
A local server never purges the edge cache, since only the Fly app `numbrrs`
does (`FLY_APP_NAME`), but the purge secrets are blanked too so it never holds
them.

```bash
DATABASE_URL=scratch.db ADMIN_TOKEN=dev ADMIN_DIRECT=1 ALERT_WEBHOOK_URL= CLOUDFLARE_PURGE_TOKEN= CLOUDFLARE_ZONE_ID= ORIGIN=http://localhost:3000 node build
```

## Before a pull request

CI runs these, and a pull request needs them all to pass:

```bash
pnpm run lint        # Prettier and ESLint (pnpm run format fixes the formatting)
pnpm run check       # svelte-check: the types, the app and the scripts
pnpm run cf:check    # the two Cloudflare Workers' types
pnpm run cf:build    # the Workers bundle, without deploying
pnpm run db:check    # schema.ts and drizzle/ agree
pnpm run test        # unit tests
pnpm run build
pnpm run test:e2e    # end-to-end tests
```

## Tests

- **Unit tests** (vitest) sit beside the code they test, as `*.test.ts`.
- **End-to-end tests** (Playwright) are in `e2e/`. They build the app and run it
  with the network blocked, against a database seeded with a few fixture teams
  (`e2e/seed.ts`), so they never reach a league's feed. What they share about
  finding their way around the game page is in `e2e/helpers.ts`. The first time,
  install the browser with `pnpm exec playwright install chromium`.

## Both languages

Every word on the site is in `src/lib/i18n/`, once in English (`en.ts`) and once
in French (`fr.ts`), against the shape in `messages.ts`. A message added to one
and not the other is a type error, so `pnpm run check` catches it. French takes
the league's grammatical gender where it matters: the PWHL's players are
`joueuses`.

## Style

- **Comments say why**: the constraint the code works within, the alternative
  that was rejected, or a consequence that isn't visible from the line itself.
  Choices that reach beyond one file are in
  [`docs/decisions.md`](docs/decisions.md), each with its date and reason; read
  the relevant one before reopening it.
- **Commit messages** are one plain sentence saying what changed, for a player
  or for whoever runs the site, with no prefix: "Keep the position headings when
  the roster is hidden".
