# Decisions

Choices that were argued out and are not obvious from the code, each with its reason. They are not
meant to be reopened without new information; when one is, change the entry and its date rather
than adding a second one that contradicts it.

Most come from the July 2026 hardening review, which has been worked through and removed. Its
findings are not copied here: they are in git history under `docs/code-review/`, added in
`44eef6a` and last changed in `09bde2a` (`git show 09bde2a:docs/code-review/README.md`). The rest
come from the November 2026 audit, also worked through and removed
(`git show 4eb1bb1:docs/audit-2026-11.md`), and from later work. Open findings are in the current review,
[`review-2026-12.md`](./review-2026-12.md).

## Admin and authentication

- **The `/admin` session layer is hand-rolled, and stays that way** (2026-07-27). No library fits:
  Lucia is now a guide rather than a package, Oslo is a set of primitives that on Node would wrap
  `node:crypto` rather than replace it, and Auth.js and better-auth model user accounts, which
  this app does not have. What is bespoke is about forty lines in `src/lib/server/admin.ts`; the
  confidence in it comes from the rate-limited login and from `admin.test.ts`, not from a
  dependency.

- **Cloudflare Access sits in front of `/admin` as a second layer, and the app checks it itself**
  (2026-11-21, `ea70ed3`; first considered and declined on 2026-07-27). The Access application
  alone is not enough, because a connection made straight to Fly that names `numbrrs.app` as its
  host never passes through Cloudflare. So the app validates the Access token on every `/admin`
  request and answers 403 without one. The session code beneath it is unchanged.

- **`ADMIN_DIRECT` is the way in when Cloudflare is down** (2026-11-21). With Access enforced by
  the app, a Cloudflare outage would otherwise lock the owner out of `/admin` at the moment it is
  most wanted. It is a switch on Fly rather than a second path that is always open, and a server
  started with it set says so loudly (an alert, a banner, a log line), because the cost of
  forgetting to unset it is `/admin` guarded by the token alone. Making it expire on its own, a
  shorter admin session and failed-login counters that survive a restart were considered and not
  taken up.

- **Every address gets 120 requests a minute** (2026-11-21). Beyond that the app answers 429. The
  health and status endpoints, the Worker's reports, the error beacon and `/admin` (which has its
  own login limit) are exempt, and loopback is not counted. The limit is per process, which is
  fine on one machine.

- **`numbrrs.fly.dev` redirects to `numbrrs.app`** (2026-11-21). It served the whole site without
  the cache or Cloudflare's protection in front. It now answers 308, except `/api/health` and
  `/api/status`, which Fly's check, the deploy script and the uptime probe ask the machine for
  directly. `ADMIN_DIRECT` turns the redirect off along with Access.

- **There is no HTTP endpoint for triggering a sync** (2026-07-27). `/api/sync` and its
  `SYNC_TOKEN` were removed: a second secret and a second public entry point for something
  `/admin` already does, on an endpoint that costs minutes of upstream requests per call. A manual
  resync is a form action behind the admin session; routine refreshing is the hourly sweep inside
  the app, which needs nothing external to call it.

## Storage and scaling

- **Storage is SQLite on one Fly volume, for now** (2026-07-27). The intended end state is rosters
  held in memory and telemetry in a managed serverless store (Turso or Neon), which would leave
  the app stateless. It is deferred because the cost of moving does not grow with time: storage
  already sits behind the sync layer's interface, and rosters are a few thousand rows of derived
  data whenever the move happens. Unmanaged Postgres on Fly is ruled out either way, since it only
  relocates the volume onto infrastructure Fly does not support. The reasoning is in
  [`hosting.md`](./hosting.md#storage-architecture--decided-2026-07-27).

- **One machine, scaled up and never out** (2026-07-27). The volume attaches to a single machine,
  and the sync coalescing and the rate limiter are per-process. `fly scale count` would give each
  new machine an empty database of its own. A traffic spike is the CDN's job, with a bigger
  machine as headroom.

- **The container runs as root on Fly** (2026-11-21). A Fly machine is a microVM with its own
  kernel, so the boundary a non-root user would add inside a shared-kernel container is already
  drawn around the whole machine, and the image holds nothing but the built server and its four
  runtime dependencies. Switching users would need a one-time `chown` of `/data` on the production
  volume before the first such deploy, and a mistake there is a server that cannot open its
  database.

## Edge cache

- **The Worker caches pages for twelve hours and the app purges them when they change**
  (2026-12-31, `315d7fd`). At five minutes, almost no page was asked for twice in the same data
  centre before it expired, so more than nine views in ten reached the origin. Twelve hours matches
  how long a roster stays fresh. The app purges by cache tag when a roster or team list changes,
  and once on the first boot of each build.

- **The home page is cached once per language and league** (2026-11-21). The league comes from a
  cookie, so the Worker adds it to the cache key. The app labels each page with the language and
  league it rendered, and the Worker stores a page only when that label matches the key it would
  file it under (2026-12-31). English home URLs with a query string cannot be routed to the Worker
  without routing every asset through it too, so the origin renders those.

- **Pages stay in the Workers Cache API rather than the zone cache** (2026-12-31, CF-4). The Cache
  API is per data centre, has no tiering and ignores `stale-while-revalidate`, so at low traffic a
  visitor often lands on a location with no copy. The zone cache with Smart Tiered Cache (free)
  would fix that, but it can only key by URL: keying on a cookie, header or language is
  Enterprise-only at any price (Pro at $20 a month and Business at $200 cannot, checked
  2026-12-31). Getting there on the free plan would mean the Worker writing the language and
  league into the URL it fetches, and moving the variant check that stops cache poisoning from the
  Worker to the origin, since the zone cache stores a response before the Worker sees it. A miss
  costs a trip to Toronto and a cheap render, which does not yet justify that.

- **Any roster change purges the home page** (2026-12-31, CF-6). The home page uses only player
  ids and numbers, so a change of name, position or headshot purges it for nothing. Purging only
  on an id or number change would make the sync depend on what the home page happens to render,
  and a later change to either could quietly leave a tile's count stale for twelve hours. The
  unneeded purges are rare and cost a few cheap renders.

- **The home page's `__data.json` is cached per league, like its HTML** (2026-12-31, CF-8). Only
  `initialLeague` differs between the five, so one copy per language would do. But the page
  load, the variant label and the Worker's key would all have to agree on a special case for that
  one URL, with the poisoning check among them, and a league-dependent field added to the data
  later would be served to the wrong league. The gain is a few more hits on back-to-home
  navigations.

- **The Worker reports the views it serves** (2026-11-21). Otherwise the analytics would count only
  cache misses. Reports are batched (25, or every ten seconds) and signed with `EDGE_TOKEN`. Counts
  run slightly low under load, which is accepted. Bots are left out in the Worker, with the same
  pattern the origin uses (`src/lib/bots.ts`), rather than sent only to be dropped (2026-12-31). How
  many a lost batch held is not counted either (CF-9): a count would change the report format on
  both sides and add a number to the dashboard, and Workers Analytics Engine would give `/admin` a
  second data source behind another token. Reports do not crowd out visitors: `/api/hit` is exempt
  from the rate limit, and Fly limits requests in flight, where a report is a write of a few
  milliseconds.

- **The cache Worker reports its own exceptions to the origin** (2026-12-31). A request it fails on
  is passed to the origin, so a fault in it would otherwise show only as a falling hit rate. It
  posts to `/api/edge-error`, signed with `EDGE_TOKEN`, and the origin records it as source `edge`
  on `/admin` and in the alert channel. Pulling Cloudflare's own logs into `/admin` instead would
  need another token and the Cloudflare API, and pushing them (Tail Workers, Logpush) a paid plan.
  What ends the Worker outright, such as running out of CPU time, cannot be reported this way;
  the Worker's logs, sampled at a tenth of requests, cover that.

- **Every Worker route fails open, and the site stays on Workers Free** (2026-11-21). Past the
  free plan's 100,000 requests a day, a route that fails open sends visitors straight to the
  origin rather than to a Cloudflare error page. A Worker deploy resets the setting, so it is set
  again after each one. Routes are kept to pages: assets never pass through the Worker.

- **Uptime is watched by a separate cron Worker** (2026-11-21). Something outside Fly has to notice
  that Fly is down. `numbrrs-uptime` probes every five minutes and posts to Discord on failure
  and recovery. It has no routes of its own.

- **`/api/status` is public** (2026-12-31). Anyone can read the uptime report: boot time,
  build, disk use, roster freshness, and whether alerts are posting. It holds nothing about
  visitors, no paths and no error text. The December review noted that an attacker could use it
  to see whether a crash or an alert landed. That shortens their feedback loop but makes nothing
  possible, and the uptime Worker needs those fields. Two ways to close it were considered and
  not taken: a shared token the Worker sends (a new secret on Fly and the Worker), or a Cloudflare
  Access service token on `numbrrs.app/api/status` (no Fly secret, but a token in Access and on
  the Worker, one that expires, and the probe moved off `numbrrs.fly.dev`).

## Analytics and privacy

- **Analytics are first-party only** (2026-07-27). Hosted analytics, a hosted error tracker and
  self-hosted alternatives were all considered and declined. Beyond the cost and the second
  vendor, a hosted processor makes the privacy position harder, not easier: it adds a data
  processing agreement and a transfer mechanism, and most error trackers record IP addresses
  unless told not to. This is also why Cloudflare's Web Analytics beacon must stay off for the
  zone.

- **The visitor hash uses a salt that rotates daily and is never saved** (2026-07-27). That is the
  whole basis for running without a consent banner: no cookie, no identifier at rest, and no key
  anywhere that could link one day's visits to the next. The price is that cross-day questions
  (returning visitors, retention) cannot be answered, and multi-day "visitor" figures are sums of
  daily counts. That is by design. Persisting the salt to answer them would be a privacy decision,
  not a bug fix.

- **The privacy contact is a public GitHub issue** (2026-11-21). Naming the operator and adding a
  private mailbox were considered and declined.

- **Game records live only in the browser** (2026-11-22, `511de7b`). Medals, best scores and the
  players a visitor has named are kept in local storage and never sent to the server. That is what
  allows records without accounts. The home page is sent enough about every roster for the browser
  to count new players itself, since asking the server only when there is a record would tell it
  who has one. The game in progress is kept in the tab's session storage, so it survives a reload
  or a language switch (2026-11-21).

## Feeds and sync

- **Logo and headshot hosts are not allowlisted, and `img-src` stays `https:`** (first raised
  2026-07-27, decided 2026-11-21). An allowlist would be tighter, but a league moving its images to
  another CDN would then blank every logo until someone noticed and deployed. Feed image addresses
  must instead be `https:` and of a sane length, and one that is not is left blank rather than
  costing the team or the player.

- **A team list that loses more than half its teams is refused; a roster that shrinks is not**
  (2026-11-21). A partial team list deletes real teams and their players, and no league loses half
  its clubs at once. A roster legitimately shrinks by more than half when training camp ends, so a
  guard there would fight real data; an empty roster is still refused.

- **`backoff.ts` and `validate.ts` stay separate from the sync layer** (2026-07-28). Each was
  checked against the question of whether it still earns its own file, and does. The backoff
  schedule is pure arithmetic that can be tested without a database, an adapter or a clock.
  `validate.ts` holds the one thing both adapters and the sync layer have to agree on: what counts
  as a feed that has changed (never retried) rather than a feed that is down (retried).

- **Feeds are fetched whole, without conditional requests** (2026-12-31, EFF-5). HockeyTech sends
  no `ETag` or `Last-Modified`, so there is nothing to send back. The NHL does answer
  `If-None-Match` with a 304, but its rosters are about 10 KB each, around 640 KB a day for all 32
  teams twice over, and saving that would mean storing a tag per team. The part of an unchanged
  roster that did cost something, rewriting its rows, is skipped anyway once the comparison finds
  nothing new (EFF-4).

- **HockeyTech roster lookups are not cached beyond the team list** (2026-12-31, EFF-6). A team
  missing from the list refetches it, but that team is failed as permanent, waits out the long
  backoff, and is gone at the next daily team-list sync. Early in a season a roster walks back
  through up to three seasons until the new one fills in; the current season has to be asked first
  every time anyway, since that is how the change is noticed, so remembering the fallback would
  save one request per team for a few weeks a year. At worst that is a few hundred small requests a
  day, against a cache that would show a stale roster if it went wrong.

- **The roster TTL is the same all year, spread by half an hour either way** (2026-12-31, EFF-7).
  A longer off-season TTL was declined: the draft, free agency, imports and camp cuts all land in
  the off-season, which is when rosters move most and people look. The spread stops teams synced
  together from falling due together every twelve hours for good. It is worked out from the team
  and its sync time rather than drawn at random, so the page load, the sweep and the status report
  agree on which teams are stale.

- **The home page reads every player at each origin render, unmemoised** (2026-12-31, EFF-10). The
  read of ~3,000 rows behind the roster marks took about 0.6 ms when measured, and the origin
  renders a home page only when an edge copy expires or is purged, a few hundred times a day at
  most. A memo would have to be cleared on every path that changes players, and one missed path
  would leave the tiles' counts quietly wrong. Worth revisiting if the edge cache goes or the
  player count grows by an order of magnitude.

- **A team page looks its team and roster up more than once** (2026-12-31, SRVQ-21). Rendering one
  reads the team row twice and asks whether it has players three times, each an indexed
  single-row lookup, together well under a millisecond, on a page the edge keeps for twelve
  hours. Reading once and handing the answers down would have `loadRoster` trust a row and a
  staleness verdict its caller read earlier, when a sync landing in between can make them
  differ; each step reading for itself is what keeps that case right.

## The game

- **Four levels: Learn, then three closed-book quizzes** (2026-11-22, `511de7b`). Learn offers 3
  names a card; Easy, Medium and Hard offer 5, 10 and the whole roster, and earn bronze, silver
  and gold. In the quizzes, wrong answers come from the whole roster on every card, so the last
  card is as hard as the first. A missed card comes back a few
  cards later, and play runs until the roster is found. A quiz run with no misses earns its
  medal. Learn teaches rather than tests, and its closed-book final lap is the score. Records are
  stamped with a season that turns over on September 1.

- **No "practise my misses" round on the end screen** (2026-12-31). Proposed in the December
  review as a Learn round about the players a run missed, and declined by the owner.

- **A shared result is one short text** (2026-12-31). The team, the level, the medal only when
  the run earned it, the score, each sweater number with a green or red square, and the team's
  link. A longer version with players' names, and an image, were considered and left out to keep
  it simple. It is offered only after a quiz level.

- **Changing level asks before it throws a run away** (2026-12-31). A change to or from Learn
  deals a new game, so once a run has a guess in it the page asks first. A change between quiz
  levels keeps the run, and is not asked about.

- **Rosters are listed by position, then name** (2026-11-22). Several feeds send rosters in
  sweater-number order, so the order a list arrived in would give the numbers away.

- **Canadian spellings, and "Defender" in every league** (2026-11-21). "Defence" and "Centre" for
  `en_CA`. "Defender" is gender-neutral, which the PWHL needs, and is used in every league.

## Code and UI

- **Node 26 is required to install** (2026-11-21, `c950ec0`). CI and production already ran it.
  `engines` with `engineStrict` stops a local install on an older Node from passing tests
  that production would not.

- **`Accept-Language` is parsed by twenty lines of our own, not a library** (2026-07-28).
  `negotiator` or `@formatjs/intl-localematcher` would be the usual advice. The parser handles
  quality values and primary subtags, is covered by tests, and serves exactly two locales. A
  dependency would replace none of the thinking and add something to keep up to date.

- **Comments state a constraint, a rejected alternative or a consequence, and are not swept**
  (2026-07-28). Many comments here are the only record of why something subtle is the way it is,
  so a tidy-up pass through them would destroy more than it cleans. One that only makes sense to
  someone who saw the previous version of the code gets rewritten in the present tense; the rest
  are left alone.

- **How the cards look is the owner's call** (2026-11-21). Visual restyling is out of scope unless
  the owner asks for it. The one standing rule is legibility: every line of text on a card passes
  4.5:1 against its background for every team, which `scripts/contrast-check.ts` checks as a unit
  test. The owner approved the fixes that brought the cards there (`6e065fb`, 2026-11-21). The logo
  watermark is decoration and exempt.

- **The cards do not grow into spare height on a tall phone** (2027-01-01, UI-5). In portrait
  the draw deck and the guessed pile share the row equally, so a card's size is set by the
  screen's width, not its height: 171 × 228 px on a 390 px phone. The drawer sizes itself to the
  answers shown, so at Easy on a large phone there is room left under the cards (227 px at
  390 × 844, 310 px at 430 × 932), while at Hard on a small phone there is none (8 px at
  375 × 667). The layout is sized for that worst case. Centring the cards in the spare room
  would move them between levels; a larger draw card would mean unequal zones and reworking
  the fly-to-pile animation, which is a change to how the cards look and so the owner's call
  (above).

- **Nothing above the cards names the medal a perfect run is playing for** (2027-01-01). A pill
  with the medal and the level's name sat there while a run had no misses. On a phone it read as a
  second way to set the level, and as something to press, when it was neither; the level is set
  in one place, the menu. Screen readers still hear the stake from the progress bar, and after a
  miss the Restart button, with the greyed medal, is what appears there.
