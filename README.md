# Numbrrs

**Numbrrs** is a flashcard-style game for learning hockey player jersey numbers, covering the NHL, PWHL, WHL, OHL and QMJHL. Pick a league and a team, guess who wears each number, and work your way through the full roster.

The whole site is available in English and French — each language has its own URLs (`/` and `/fr/`), so both are indexable and shareable.

## How it works

You're shown a hockey card with a team and jersey number. Pick the player who wears it from the names on offer — then the card flips to reveal whether you got it right.

- **Learn** — 3 choices, open book
- **Easy** — 5 choices, bronze medal
- **Medium** — 10 choices, silver medal
- **Hard** — the entire roster, gold medal

Learn is for getting to know a team. New players are dealt face up, five at a time, and you are asked about each one a few cards later; the roster shows the number of each player you get right. A final lap then asks about everyone once more with the numbers hidden, and that lap is your score. The other three are quizzes. The roster shows no numbers, every card offers the full count of names however many players you've found, and a run with no misses earns the level's medal. At every level a missed card comes back a few cards later, and you play until the whole roster is found.

Medals, best scores and the players you've named are kept in your browser's local storage, never on the server. [How to play](https://numbrrs.app/how-to-play) has the full rules.

Roster data is pulled from the league APIs — the NHL's own feed, and HockeyTech's for the other four — and refreshed on demand as pages are visited, so it stays up to date as trades and signings happen. Each league is wired up through an adapter (`src/lib/server/leagues/`). Adding another takes an adapter and a few more steps, listed in [`docs/architecture.md`](docs/architecture.md#adding-a-league).

## Contributing

Contributions are welcome! If you spot a bug, have an idea, or want to improve the team colours, feel free to:

- [Open an issue](https://github.com/jamincan/numbrrs/issues) to report a bug or suggest a feature
- [Submit a pull request](https://github.com/jamincan/numbrrs/pulls) with your changes

[`CONTRIBUTING.md`](CONTRIBUTING.md) has what you need to run it locally, the checks a pull request has to pass, and the project's conventions.

## Hosting

The site is one Fly.io machine in Toronto (`yyz`) with SQLite on a volume.
Cloudflare sits in front of it: it proxies `numbrrs.app` and runs two Workers,
one that caches pages and one that watches the site from outside. Setting up a
copy, deploying, rolling back and the rest of running it are in
[`docs/operations.md`](docs/operations.md).

## Documentation

- [`docs/README.md`](docs/README.md) — the index: what each document is and how
  current it is.
- [`docs/architecture.md`](docs/architecture.md) — how the pieces fit together, one
  request followed from end to end, and what adding a league takes.
- [`docs/operations.md`](docs/operations.md) — hosting, setting up a copy from
  scratch, deploying and rolling back, the Cloudflare Workers, and the settings
  that live only in dashboards.
- [`docs/restore.md`](docs/restore.md) — backups, restoring the database, and the
  restore drill.
- [`docs/hosting.md`](docs/hosting.md) — what it costs to run, what a large
  traffic spike would do to it, and the storage decisions behind both.
- [`docs/review-2026-12.md`](docs/review-2026-12.md) — the current backlog, from
  the December 2026 review.
- [`docs/decisions.md`](docs/decisions.md) — the choices that are not obvious
  from the code, each with its date and its reason.

## License

[MIT](LICENSE) — **source code only**.

Team names, logos and marks belong to their respective clubs and leagues and are
used here for identification. This project is not affiliated with or endorsed by
the NHL, PWHL, WHL, OHL or QMJHL. Fonts ship under the SIL Open Font License and
icons under ISC.

See [NOTICE](NOTICE) for the full attribution, and
[the privacy page](https://numbrrs.app/privacy) for what the site records.
