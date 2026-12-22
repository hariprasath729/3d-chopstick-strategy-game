import type { FriendList, PlayerCard } from '../src/online/protocol';
import { CARD, toCard } from './accounts';
import type { Db } from './db';

export type Asked = 'asked' | 'accepted' | 'already' | 'waiting' | 'nobody' | 'yourself' | 'closed' | 'too_many';
/** Requests that may be waiting for an answer at once. */
const OPEN_LIMIT = 50;

export async function friendList(db: Db, me: number, whoIsOnline: (ids: number[]) => Promise<Set<number>>): Promise<FriendList> {
  const rows = await db.query(
    `select f.status, f.sender_id = $1 as sent, u.id, ${CARD}
     from friends f join users u on u.id = case when f.sender_id = $1 then f.receiver_id else f.sender_id end
     where (f.sender_id = $1 or f.receiver_id = $1) and u.banned_at is null order by lower(u.username)`,
    [me],
  );
  const friends = rows.filter((r) => r.status === 'accepted');
  const online = await whoIsOnline(friends.map((r) => r.id));
  const waiting = (sent: boolean) => rows.filter((r) => r.status === 'pending' && r.sent === sent).map(toCard);
  return { friends: friends.map((r) => ({ card: toCard(r), online: online.has(r.id) })), incoming: waiting(false), outgoing: waiting(true) };
}

/** Asks somebody to be friends. If they had already asked, that settles it. Returns who else should hear about it. */
export async function ask(db: Db, me: number, username: string): Promise<{ result: Asked; them: number | null }> {
  const [them] = await db.query('select id, open_requests from users where lower(username) = lower($1) and banned_at is null', [username]);
  if (!them) return { result: 'nobody', them: null };
  if (them.id === me) return { result: 'yourself', them: null };
  const [{ n }] = await db.query<{ n: number }>(`select count(*)::int as n from friends where sender_id = $1 and status = 'pending'`, [me]);
  if (n >= OPEN_LIMIT) return { result: 'too_many', them: null };
  // the unique pair decides when both ask at the same moment
  const [row] = await db.query<{ status: string; sender_id: number; fresh: boolean }>(
    `with asked as (
       insert into friends (sender_id, receiver_id) select $1::int, $2::int where $3::boolean on conflict do nothing returning status, sender_id
     )
     select status, sender_id, true as fresh from asked
     union all
     select status, sender_id, false from friends where least(sender_id, receiver_id) = least($1::int, $2::int) and greatest(sender_id, receiver_id) = greatest($1::int, $2::int)`,
    [me, them.id, them.open_requests],
  );
  if (!row) return { result: 'closed', them: null };
  if (row.fresh) return { result: 'asked', them: them.id };
  if (row.status === 'accepted') return { result: 'already', them: null };
  if (row.sender_id === me) return { result: 'waiting', them: null };
  await db.query(`update friends set status = 'accepted' where sender_id = $1 and receiver_id = $2`, [them.id, me]);
  return { result: 'accepted', them: them.id };
}

const other = `(select id from users where player_id = $2)`;

export async function accept(db: Db, me: number, playerId: string): Promise<number | null> {
  const [row] = await db.query(`update friends set status = 'accepted' where receiver_id = $1 and sender_id = ${other} and status = 'pending' returning sender_id`, [me, playerId]);
  return row?.sender_id ?? null;
}

/** Declines a request, takes one back, or ends a friendship. */
export async function part(db: Db, me: number, playerId: string): Promise<number | null> {
  const [row] = await db.query(
    `delete from friends where (sender_id = $1 and receiver_id = ${other}) or (receiver_id = $1 and sender_id = ${other}) returning sender_id + receiver_id - $1 as them`,
    [me, playerId],
  );
  return row?.them ?? null;
}

/** Internal number of a friend, or null when they are not one. */
export async function friendId(db: Db, me: number, playerId: string): Promise<number | null> {
  const [row] = await db.query(
    `select u.id from users u join friends f on f.status = 'accepted' and ((f.sender_id = $1 and f.receiver_id = u.id) or (f.receiver_id = $1 and f.sender_id = u.id))
     where u.player_id = $2 and u.banned_at is null`,
    [me, playerId],
  );
  return row?.id ?? null;
}

export async function friendIds(db: Db, me: number): Promise<number[]> {
  const rows = await db.query<{ id: number }>(`select case when sender_id = $1 then receiver_id else sender_id end as id from friends where status = 'accepted' and (sender_id = $1 or receiver_id = $1)`, [me]);
  return rows.map((r) => r.id);
}

/** Players whose name starts with what was typed. */
export async function findPlayers(db: Db, me: number, start: string): Promise<PlayerCard[]> {
  const rows = await db.query(
    `select ${CARD} from users u where lower(u.username) like $2 and u.id <> $1 and u.banned_at is null order by length(u.username), lower(u.username) limit 6`,
    [me, `${start.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`],
  );
  return rows.map(toCard);
}
