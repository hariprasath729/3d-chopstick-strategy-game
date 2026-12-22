# 3D Chopsticks

The finger game Chopsticks on a 3D table: against the computer, against a friend on the same screen, or online against anybody. One Node program hands out the page and referees every online match.

## Play it on your computer

Needs Node.js 20.12 or newer.

```bash
npm install
npm run online
```

Open http://localhost:3000. For two players, use two browsers, or open the "same Wi-Fi" address it prints on a phone. Each needs an account of its own.

The settings are read from `.env` (see `.env.example` for all of them). Without a `DATABASE_URL`, accounts and results are kept in a small database in the `.data` folder.

## Connect Supabase

1. Supabase dashboard, your project, **Connect** at the top, **Session pooler**. Copy the string.
2. Put your database password where it says `[YOUR-PASSWORD]`. Special characters are fine as they are. A forgotten password can be reset under Database, Settings.
3. Paste it into `.env` as `DATABASE_URL=` and start again.

The tables are created on the first start. If something is wrong with the address, the server says what.

- Use the *Session pooler* string, not the direct one. The direct address needs IPv6, which Render and many home networks don't have.
- The API keys (`sb_publishable_…`, `sb_secret_…`) can't open the database or create tables, and the game doesn't need them.
- The connection is encrypted and checked against Supabase's own certificate authority (`server/supabase-ca.crt`).

## Connect Upstash

`UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are all it needs. Redis holds matches in progress, the queue and who is online, so a match survives a restart and several servers can share the players.

Upstash charges per command. With nobody online the server sends none. A match costs very roughly 130 commands plus 11 for every move after the fifth, so the free 500,000 a month last for about two thousand matches.

## Put it on the internet

1. Push the project to a GitHub repository. `.env` stays behind, as it should.
2. Render dashboard, **New**, **Blueprint**, pick the repository. `render.yaml` describes the service.
3. Fill in `DATABASE_URL` and the two `UPSTASH_` values when it asks.

The address Render gives you is the whole game. Choose the Render region closest to your two databases, because every move waits for them.

Render's free plan sleeps after 15 minutes without visitors, and the first one then waits about a minute. Any other host works too: the `Dockerfile` builds the same thing. It has to support WebSockets.

**The page on Vercel, the server on Render.** Optional, and only needed if you want the page there. On Vercel, set `VITE_BACKEND_URL` to the Render address before building. On Render, set `CLIENT_URL` to the Vercel address.

**Google sign-in.** Create a web client ID at console.cloud.google.com, add your address under *Authorised JavaScript origins*, and set `GOOGLE_CLIENT_ID`.

## Looking after it

Look at the `reports` table in Supabase now and then: each report has a reason and the last messages of that room. To lock somebody out:

```sql
update users set banned_at = now() where username = 'their_name';
delete from sessions where user_id = (select id from users where username = 'their_name');
```

Typed chat is cleaned with an English word list; links and addresses are refused in any language.

## How a match works

The browser asks, the server decides. A tap or split is sent as a request with its turn number. The server checks it against the same rules the page uses (`src/game/rules.ts`), stores the new board, and sends the move to both players with one starting time, so both see it land together. Repeats, late moves, moves out of turn and made-up numbers change nothing.

- 30 seconds a turn, counted by the server. When they run out it moves for you; three in a row lose the match.
- A lost connection stops your clock. You have 90 seconds per match to come back.
- Ratings follow Elo and start at 1000. Friend matches, matches given up at once and more than five a day against the same person don't count. Leaving costs rating, but earns the other player none.
- A forgotten password is replaced with the recovery code shown at sign-up. There is no email involved, so nothing has to be set up for it.

## Commands

| | |
| --- | --- |
| `npm run online` | build everything and play at localhost:3000 |
| `npm run dev:online` | the same, reloading while you edit |
| `npm run build`, `npm run build:server`, `npm start` | the steps a host runs |
| `npm run typecheck` | page and server |
| `npm run check` | rules, computer opponent and level difficulty |
| `npm run check:online` | plays the online game with test players against a real server |

`check:online` uses the built-in database. Set `TEST_REDIS_URL` to put its live state in a Redis, and `TEST_DATABASE_URL` as well to run two servers sharing both, including one that stops and one that crashes mid-match. It uses keys and accounts of its own, but give it an empty database.

## Where things are

```
src/game      rules, computer opponent, levels, local matches
src/scene     the 3D table, hands and effects (Three.js, GSAP)
src/online    connection, account and room on the browser's side; protocol.ts is shared with the server
src/ui        pages and controls
server        accounts, rooms, matchmaking, friends, ratings
server/live   the same live state in memory or in Redis
server/migrations   database tables
```

## Credits

The hands are built from the WebXR generic hand model by Amazon (MIT, see `scripts/hand-right.LICENSE`). The font is M PLUS 1 (SIL Open Font License), the flags are from country-flag-icons (MIT).
