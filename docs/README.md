# Numbrrs documentation

## What's here

- [`architecture.md`](./architecture.md) — how the Workers, the app, the database and the
  browser fit together, one request followed from end to end, and the steps for adding a league.
  Names files and functions, not lines; keep it current when a piece moves.
- [`operations.md`](./operations.md) — running the site: how it is hosted, setting up a copy
  from scratch, deploying and rolling back, the two Cloudflare Workers, uptime monitoring, the
  `/admin` break-glass switch, and the settings that exist only in dashboards. Operational; keep
  it current.
- [`restore.md`](./restore.md) — backups: what is worth restoring, the two ways to bring the
  database back, the restore drill, and how to pull a copy of production safely. Operational;
  keep it current.
- [`decisions.md`](./decisions.md) — choices that are not obvious from the code, each with its
  date and its reason: why the `/admin` session is hand-rolled, why storage is SQLite on one
  volume, why analytics cannot answer cross-day questions, and others. Read it before reopening
  any of them.
- [`hosting.md`](./hosting.md) — what the app costs to run, what a large Reddit post would do to
  it (with the measured ceiling of the origin), the storage-architecture reasoning, and what is
  left to do on the day of a large post. An analysis first written on 2026-07-27; later
  measurements carry their own dates, and its prices drift.
- [`review-2026-12.md`](./review-2026-12.md) — the findings of the December 2026 review.
  **This is the current backlog.** A point-in-time document: once it is worked through, move what
  should outlive it into `decisions.md` and delete it.

## Picking up the work

1. Read [`review-2026-12.md`](./review-2026-12.md): the findings by area, their priorities,
   what was carried over from the November audit, and the suggested order.
2. Pick a finding. Each one names the files and lines it concerns and the fix proposed.
3. Verify the `file:line` references before acting on them. They were accurate at `4eb1bb1` and
   drift as the code changes.
4. Mark it done when it is, and note anything you found that the review got wrong.

## Earlier reviews

The July 2026 hardening review lived in `docs/code-review/` until it was worked through. Its
decisions are in [`decisions.md`](./decisions.md); its findings are in git history
(`git show 09bde2a:docs/code-review/README.md`).

The November 2026 audit was worked through the same way. Its decisions are in `decisions.md`,
what it left open is in the December review, and the audit itself is in git history
(`git show 4eb1bb1:docs/audit-2026-11.md`).
