# How Numbrrs fits together

A map of the moving parts, one request followed from end to end, and what it takes to add a
league. It names files and functions rather than quoting them, so that it stays true as the code
changes; the reasons behind each piece are in the comments where it lives and in
[`decisions.md`](./decisions.md).

## The map

| Where it runs               | What it is                                                                                                                                                                                | Where it lives                                                           |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Cloudflare, in front        | **The cache Worker.** Stores pages for twelve hours, in a slot per language (and per league for the home page), and reports page views and its own errors to the origin.                  | `cloudflare/locale-cache-worker.ts`, `wrangler.toml`                     |
| Cloudflare, on a timer      | **The uptime Worker.** Every five minutes, checks the site from outside and tells Discord when something breaks or mends.                                                                 | `cloudflare/uptime-worker.ts`, `wrangler.uptime.toml`                    |
| Fly, one machine in Toronto | **The app.** SvelteKit on Node: every page and API route, the league feeds, the database, and the purges sent back to Cloudflare.                                                         | `src/hooks.server.ts`, `src/routes/`, `src/lib/server/`                  |
| Fly, a volume               | **SQLite.** Teams, rosters, sync state, page views and error reports. Nothing about any visitor's game.                                                                                   | `src/lib/server/db/`, `drizzle/`                                         |
| The visitor's browser       | **The game.** Dealing, guessing and levels; the game in progress (session storage, per tab); medals, best scores and the players named (local storage). None of it is sent to the server. | `src/lib/game*.ts`, `src/lib/saved-game.ts`, `src/lib/records*.ts`       |
| Shared by all three         | Plain modules that the Worker, the server and the browser all import, so they cannot disagree: leagues, locales, the cache's slots and tags, the limits on what the Worker reports.       | `src/lib/leagues.ts`, `src/lib/i18n/`, `src/lib/edge-cache.ts`, and more |

The league feeds are the NHL's own API and HockeyTech's (for the PWHL, WHL, OHL and QMJHL). The
app is the only thing that calls them, and never because a browser asked it to directly.

## One request, end to end

A first visit to `/game/nhl/TOR`, the Maple Leafs' page, with nobody having opened it for a while.

1. **At the edge.** The cache Worker works out which slot the request belongs in: the language,
   from the same `negotiateLocale` the app uses. The slot is empty, so the request goes on to the
   origin.
2. **The server hook.** `handle` in `hooks.server.ts` runs its checks in order: an old hostname
   is redirected, Fly's own hostname is sent back through Cloudflare, `/admin` needs Cloudflare
   Access, an address that has had its share of page renders is turned away, and an unprefixed
   URL for a French speaker is redirected to `/fr`. None of them apply, so the page is rendered.
3. **The page load.** `+page.server.ts` checks the league, finds the team with `ensureTeam`,
   which fetches the league's team list if the database has none yet, and asks for the roster
   with `loadRoster`.
   - A roster that is stored and current is read from the database and waited for, so the page
     arrives with the players' names in it.
   - One that is stale (older than about twelve hours) or was never fetched is not waited for.
     The page is sent as soon as the team is known, and the roster follows in the same response
     once the feed has answered. `once()` makes sure two visitors asking at the same moment share
     one fetch. A roster that comes back empty is checked again from the browser a few times.
   - If nothing was stored when the page started, the page is marked uncacheable, so the edge
     never keeps a "no roster yet" page.
4. **On the way out.** The hook sets the page's `Cache-Control` (`cacheControlFor`, in
   `request-policy.ts`) and counts the page view. The Worker stores the page in its slot, under
   its tags (the team's, from `teamTag`), but only if the origin said it may be shared, it is a
   200, and the origin rendered it for the slot the Worker chose.
5. **In the browser.** The page hydrates. The roster resolves into `RosterGame`, which, once
   mounted, either picks up this tab's game in progress (`GameState.restore`) or deals a new one
   (`GameState.reset`). Dealing waits until then on purpose: a deck shuffled on the server would
   be the same first card for everyone the edge served it to.
6. **The next visitor** in the same language gets the stored page from the edge, without reaching
   Fly. The Worker still reports the view to `/api/hit`, so the count on `/admin` includes it.

### When a roster changes

Rosters are refreshed in two ways: on demand, as above, and by an hourly sweep (`startSweeps`,
running `syncStale`) that refreshes whatever has gone stale, so that on-demand fetches are the
exception. Each team falls due at a slightly different time, so teams synced together drift apart.

When a sync changes a team, `queuePurge` (`edge-purge.ts`) gathers that team's tag and the home
page's, waits a short while, and sends them to Cloudflare's purge API, which removes those pages
from every data centre at once. The next visitor gets a fresh render. A new build purges every
page on its first boot.

## Adding a league

The compiler insists on three of these once the first is done; the rest it does not, and one
fails quietly.

1. **`LEAGUES`** in `src/lib/leagues.ts`: the id, its label in English and French, and the
   grammatical gender French uses for its players. Everything typed against `LeagueId` follows
   from here.
2. **An adapter** (`src/lib/server/leagues/`) that fetches the team list and a team's roster,
   added to `ADAPTERS_BY_ID` in `index.ts`. A HockeyTech league is mostly configuration of
   `createHockeyTechAdapter`, as in `chl.ts`. _The compiler requires it._
3. **Team colours** in `TEAM_COLORS` (`src/lib/team-colors.ts`), hand-tuned or derived from each
   team's brand colour. The contrast check in the unit tests then holds every card to 4.5:1.
   _The compiler requires the league's entry._
4. **The league's trophy** in `LEAGUE_TROPHY` (`src/lib/trophies.ts`), with its drawing in
   `TROPHIES` in the same file and its name in `en.ts` and `fr.ts`. _The compiler requires the
   entry._
5. **French team names** in `FRENCH_NAMES` (`src/lib/team-names.ts`), in the form "nickname de
   place" that the home page sorts by. A team without one shows its English name.
6. **Logos the feed gets wrong**, if any, as files in `src/lib/assets/logos/<league>/`.
7. **The league's name in the copy**: the site description and the footer disclaimer in `en.ts`
   and `fr.ts`, the README's first line, and `NOTICE`. Nothing checks these.
8. **The e2e home-page test's** list of league tabs (`e2e/home.spec.ts`), so the new tab is
   checked along with the others.
9. **Redeploy the cache Worker** (`pnpm run cf:deploy`) after the app. It bundles `leagues.ts`
   to know which leagues have a home page of their own, and until it is redeployed the new
   league's home page is not cached at the edge. Nothing warns about this one.
