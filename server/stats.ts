import type { EndReason, Player, Rules, Variant } from '../src/game/rules';
import type { LogEntry, PastMatch, Period, PlayerCard, RankRow, Ranking } from '../src/online/protocol';
import type { Db, Query, Row } from './db';

/** Matches between the same two people that count for the leaderboard, per 24 hours. Stops two accounts trading wins. */
export const PAIR_LIMIT = 5;
/** A match given up before both sides have moved is saved, but does not count. */
const MIN_TURNS = 2;
const LOWEST = 100;

/**
 * Elo: beating somebody stronger is worth more than beating somebody weaker. The first twenty
 * matches move a rating faster, so that new players soon meet people of their own strength.
 */
export function ratingChange(mine: number, theirs: number, score: number, played: number) {
  const expected = 1 / (1 + 10 ** ((theirs - mine) / 400));
  return Math.max(LOWEST - mine, Math.round((played < 20 ? 40 : 20) * (score - expected)));
}

export interface FinishedMatch {
  id: string;
  users: [number, number];
  players: [PlayerCard, PlayerCard];
  winner: Player | null;
  reason: EndReason;
  friend: boolean;
  rules: Rules;
  turns: number;
  log: LogEntry[];
  startedAt: number;
  endedAt: number;
}

export interface Totals {
  wins: number;
  losses: number;
  draws: number;
  streak: number;
  rating: number;
  /** What this match did to the rating. */
  change: number;
}
export interface Saved {
  ranked: boolean;
  totals: Totals[];
}

/** Stores a result once. Calling it again for the same match changes nothing, so it is safe to retry. */
export function recordMatch(db: Db, m: FinishedMatch): Promise<Saved> {
  return db.tx(async (query) => {
    if (m.players.some((p) => p.guest)) {
      const ended = new Date(m.endedAt).toISOString();
      const totals: Totals[] = [];
      for (const seat of [0, 1] as const) {
        const mine = m.players[seat];
        const theirs = m.players[1 - seat];
        const result = m.winner === null ? 'draw' : m.winner === seat ? 'win' : 'loss';
        const [w, l, d] = ['win', 'loss', 'draw'].map((r) => (r === result ? 1 : 0));
        if (mine.guest) {
          const guestId = -m.users[seat];
          const [temporary] = await query('select id from guest_players where id = $1', [guestId]);
          const userId = temporary ? null : m.users[seat];
          const fresh = await query(
            `insert into guest_matches (guest_id, user_id, match_id, opponent_id, opponent_name, opponent_country, opponent_avatar, result, reason, variant, friend, turns, ended_at)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) on conflict do nothing returning match_id`,
            [temporary ? guestId : null, userId, m.id, theirs.id, theirs.name, theirs.country, theirs.defaultAvatar ?? 0, result, m.reason, m.rules.variant, m.friend, m.turns, ended],
          );
          if (fresh.length && temporary) await query('update guest_players set wins = wins + $2, losses = losses + $3, draws = draws + $4 where id = $1', [guestId, w, l, d]);
          if (fresh.length && !temporary) await query('update users set wins = wins + $2, losses = losses + $3, draws = draws + $4 where id = $1', [userId, w, l, d]);
          const [row] = temporary
            ? await query('select wins, losses, draws from guest_players where id = $1', [guestId])
            : await query('select wins, losses, draws, streak, rating from users where id = $1', [userId]);
          totals[seat] = { wins: row?.wins ?? 0, losses: row?.losses ?? 0, draws: row?.draws ?? 0, streak: row?.streak ?? 0, rating: row?.rating ?? 1000, change: 0 };
        } else {
          const [row] = await query('select wins, losses, draws, streak, rating from users where id = $1', [m.users[seat]]);
          totals[seat] = { wins: row?.wins ?? 0, losses: row?.losses ?? 0, draws: row?.draws ?? 0, streak: row?.streak ?? 0, rating: row?.rating ?? 1000, change: 0 };
        }
      }
      return { ranked: false, totals };
    }
    const [low, high] = [...m.users].sort((a, b) => a - b);
    // always locked in the same order, so two matches ending together cannot block each other
    const before = await query('select id, rating, ranked_wins + ranked_losses + ranked_draws as played from users where id = any($1::int[]) order by id for update', [[low, high]]);
    const [{ n }] = await query<{ n: number }>(
      `select count(*)::int as n from matches where ranked and low_id = $1 and high_id = $2 and ended_at > now() - interval '24 hours'`,
      [low, high],
    );
    let ranked = !m.friend && m.turns >= MIN_TURNS && n < PAIR_LIMIT;
    const ended = new Date(m.endedAt).toISOString();
    const fresh = await query(
      `insert into matches (id, friend, ranked, variant, sacrifice, reason, turns, winner_id, low_id, high_id, log, started_at, ended_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) on conflict (id) do nothing returning id`,
      [m.id, m.friend, ranked, m.rules.variant, m.rules.sacrifice, m.reason, m.turns, m.winner === null ? null : m.users[m.winner], low, high, JSON.stringify(m.log), new Date(m.startedAt).toISOString(), ended],
    );
    if (!fresh.length) [{ ranked }] = await query<{ ranked: boolean }>('select ranked from matches where id = $1', [m.id]);
    else
      for (const seat of [0, 1] as const) {
        const [mine, theirs] = [m.users[seat], m.users[1 - seat]].map((id) => before.find((r) => r.id === id)!);
        const result = m.winner === null ? 'draw' : m.winner === seat ? 'win' : 'loss';
        const [w, l, d] = ['win', 'loss', 'draw'].map((r) => (r === result ? 1 : 0));
        // walking out costs rating, but nobody earns any from a match that was cut short
        const counts = ranked && !(m.reason === 'abandoned' && result === 'win');
        const change = counts ? ratingChange(mine.rating, theirs.rating, w + d / 2, mine.played) : 0;
        await query('insert into match_players (match_id, seat, user_id, result, ranked, ended_at, change) values ($1, $2, $3, $4, $5, $6, $7)', [m.id, seat, mine.id, result, ranked, ended, change]);
        await query('update users set wins = wins + $2, losses = losses + $3, draws = draws + $4 where id = $1', [mine.id, w, l, d]);
        if (!ranked) continue;
        await query(
          `update users set ranked_wins = ranked_wins + $2, ranked_losses = ranked_losses + $3, ranked_draws = ranked_draws + $4,
             streak = (streak + 1) * $2, best_streak = greatest(best_streak, (streak + 1) * $2), rating = rating + $5 where id = $1`,
          [mine.id, w, l, d, change],
        );
        await query(
          `insert into player_days as p (user_id, day, wins, losses, draws) values ($1, ($2::timestamptz at time zone 'utc')::date, $3, $4, $5)
           on conflict (user_id, day) do update set wins = p.wins + excluded.wins, losses = p.losses + excluded.losses, draws = p.draws + excluded.draws`,
          [mine.id, ended, w, l, d],
        );
      }
    const rows = await query('select u.id, u.wins, u.losses, u.draws, u.streak, u.rating, p.change from users u join match_players p on p.user_id = u.id where p.match_id = $1', [m.id]);
    return { ranked, totals: m.users.map((id) => rows.find((r) => r.id === id) as unknown as Totals) };
  });
}

/* ---- leaderboard ---- */

const TOP = 50;
const PLAYED = 'u.ranked_wins + u.ranked_losses + u.ranked_draws > 0 and u.banned_at is null';
/** First day of this week (Monday) or month, UTC. */
const START: Record<Exclude<Period, 'all'>, string> = {
  week: `date_trunc('week', now() at time zone 'utc')::date`,
  month: `date_trunc('month', now() at time zone 'utc')::date`,
};

/** Who is on the board: everybody, one country, or a list of friends. */
export interface Circle {
  country: string | null;
  ids: number[] | null;
}
const inCircle = (u: string) => `($1::text is null or ${u}.country = $1) and ($2::int[] is null or ${u}.id = any($2))`;

const toRow = (r: Row, online: Set<number>): RankRow => ({
  rank: r.rank,
  id: r.player_id,
  name: r.username,
  country: r.country,
  avatar: r.avatar ? `/api/avatars/${r.avatar}` : null,
  rating: r.rating,
  wins: r.wins,
  losses: r.losses,
  draws: r.draws,
  best: r.best ?? 0,
  online: online.has(r.id),
});

/** All time goes by rating. */
async function allTime(query: Query, c: Circle, me: number | null): Promise<Row[]> {
  const columns = 'u.id, u.player_id, u.username, u.country, u.avatar, u.rating, u.ranked_wins as wins, u.ranked_losses as losses, u.ranked_draws as draws, u.best_streak as best';
  const top = await query(`select ${columns} from users u where ${PLAYED} and ${inCircle('u')} order by u.rating desc, u.ranked_wins desc, u.id limit ${TOP}`, [c.country, c.ids]);
  top.forEach((r, i) => (r.rank = i + 1));
  if (!me || top.some((r) => r.id === me)) return top;
  const mine = await query(
    `select ${columns}, (select count(*)::int + 1 from users o where ${PLAYED.replaceAll('u.', 'o.')} and ${inCircle('o')}
       and (o.rating, o.ranked_wins, -o.id) > (u.rating, u.ranked_wins, -u.id)) as rank
     from users u where ${PLAYED} and u.id = $3 and ${inCircle('u')}`,
    [c.country, c.ids, me],
  );
  return [...top, ...mine];
}

/** A week or a month goes by wins. */
async function since(query: Query, start: string, c: Circle, me: number | null): Promise<Row[]> {
  const rows = await query(
    `with totals as (
       select user_id, sum(wins)::int as wins, sum(losses)::int as losses, sum(draws)::int as draws from player_days where day >= ${start} group by user_id
     ), ranked as (
       select u.id, u.player_id, u.username, u.country, u.avatar, u.rating, t.wins, t.losses, t.draws,
              (row_number() over (order by t.wins desc, t.losses, u.id))::int as rank
       from totals t join users u on u.id = t.user_id
       where u.banned_at is null and ${inCircle('u')}
     )
     select * from ranked where rank <= ${TOP} or id = $3 order by rank`,
    [c.country, c.ids, me],
  );
  if (!rows.length) return rows;
  // longest run of wins inside the period: rows of one run share the difference of two counters
  const runs = await query<{ user_id: number; best: number }>(
    `select user_id, max(n)::int as best from (
       select user_id, count(*) as n from (
         select user_id, result,
                row_number() over (partition by user_id order by ended_at, match_id) - row_number() over (partition by user_id, result order by ended_at, match_id) as run
         from match_players where ranked and user_id = any($1::int[]) and ended_at >= (${start})::timestamp at time zone 'utc'
       ) r where result = 'win' group by user_id, run
     ) b group by user_id`,
    [rows.map((r) => r.id)],
  );
  const best = new Map(runs.map((r) => [r.user_id, r.best]));
  rows.forEach((r) => (r.best = best.get(r.id) ?? 0));
  return rows;
}

export async function ranking(db: Db, period: Period, circle: Circle, me: number | null, whoIsOnline: (ids: number[]) => Promise<Set<number>>): Promise<Ranking> {
  const rows = period === 'all' ? await allTime(db.query, circle, me) : await since(db.query, START[period], circle, me);
  const online = await whoIsOnline(rows.map((r) => r.id));
  const all = rows.map((r) => ({ row: toRow(r, online), mine: r.id === me }));
  return { rows: all.filter((r) => r.row.rank <= TOP).map((r) => r.row), me: all.find((r) => r.mine)?.row ?? null };
}

/* ---- one player's matches ---- */

const PAGE = 20;
export async function history(db: Db, me: number, before: string | null, whoIsOnline: (ids: number[]) => Promise<Set<number>>): Promise<PastMatch[]> {
  const rows = await db.query(
    `select m.id, m.friend, m.ranked, m.variant, m.reason, m.turns, p.ended_at, p.result, p.change, u.id as uid, u.player_id, u.username, u.country, u.avatar, u.default_avatar as opponent_default_avatar
     from match_players p
     join matches m on m.id = p.match_id
     join match_players o on o.match_id = p.match_id and o.seat <> p.seat
     join users u on u.id = o.user_id
     where p.user_id = $1 and ($2::timestamptz is null or p.ended_at < $2::timestamptz)
     union all
     select g.match_id as id, g.friend, false as ranked, g.variant, g.reason, g.turns, g.ended_at, g.result, 0 as change,
            null::int as uid, g.opponent_id as player_id, g.opponent_name as username, g.opponent_country as country, null::text as avatar, g.opponent_avatar as opponent_default_avatar
     from guest_matches g where g.user_id = $1 and ($2::timestamptz is null or g.ended_at < $2::timestamptz)
     order by ended_at desc limit ${PAGE}`,
    [me, before],
  );
  const online = await whoIsOnline(rows.map((r) => r.uid).filter((id): id is number => id !== null));
  return rows.map((r) => ({
    id: r.id,
    opponent: { id: r.player_id, name: r.username, country: r.country, avatar: r.avatar ? `/api/avatars/${r.avatar}` : null, defaultAvatar: r.opponent_default_avatar ?? 0, online: r.uid !== null && online.has(r.uid) },
    result: r.result,
    reason: r.reason as EndReason,
    variant: r.variant as Variant,
    friend: r.friend,
    ranked: r.ranked,
    change: r.change,
    turns: r.turns,
    endedAt: new Date(r.ended_at).toISOString(),
  }));
}

/** History kept only for the lifetime of an unregistered guest. */
export async function guestHistory(db: Db, guestId: number, before: string | null): Promise<PastMatch[]> {
  const rows = await db.query(
    `select match_id as id, friend, variant, reason, turns, ended_at, result, opponent_id, opponent_name, opponent_country, opponent_avatar
     from guest_matches where guest_id = $1 and ($2::timestamptz is null or ended_at < $2::timestamptz)
     order by ended_at desc limit ${PAGE}`,
    [guestId, before],
  );
  return rows.map((r) => ({
    id: r.id,
    opponent: { id: r.opponent_id, name: r.opponent_name, country: r.opponent_country, avatar: null, defaultAvatar: r.opponent_avatar, online: false },
    result: r.result,
    reason: r.reason as EndReason,
    variant: r.variant as Variant,
    friend: r.friend,
    ranked: false,
    change: 0,
    turns: r.turns,
    endedAt: new Date(r.ended_at).toISOString(),
  }));
}
