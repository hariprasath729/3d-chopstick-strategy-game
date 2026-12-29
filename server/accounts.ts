import { createHash, randomInt } from 'node:crypto';
import sharp from 'sharp';
import type { Me, PlayerCard } from '../src/online/protocol';
import { hashToken, newRecoveryCode, newToken } from './auth';
import { clash, type Db, type Row } from './db';
import { letters, newPlayerId } from './names';

export const SESSION_DAYS = 30;

export interface Account {
  id: number;
  passwordHash: string | null;
  me: Me;
}

export interface GuestIdentity {
  /** Guest table ID. Its game-server identity is the negative of this number. */
  id: number;
  uid: number;
  me: Me;
}

const avatarUrl = (hash: string | null) => (hash ? `/api/avatars/${hash}` : null);

/** What `toCard` needs from a `users u`. */
export const CARD = 'u.player_id, u.username, u.country, u.avatar, u.default_avatar, u.wins, u.losses, u.draws, u.rating';
export const toCard = (r: Row): PlayerCard => ({
  id: r.player_id, name: r.username, country: r.country, avatar: avatarUrl(r.avatar), defaultAvatar: r.default_avatar ?? 0, tone: 1, wins: r.wins, losses: r.losses, draws: r.draws, rating: r.rating,
});

const toAccount = (r: Row): Account => ({
  id: r.id,
  passwordHash: r.password_hash,
  me: {
    ...toCard(r),
    guest: false,
    ranked: { wins: r.ranked_wins, losses: r.ranked_losses, draws: r.ranked_draws, streak: r.streak, best: r.best_streak },
    email: r.email,
    hasPassword: r.password_hash !== null,
    hasGoogle: r.google_sub !== null,
    openRequests: r.open_requests,
    since: new Date(r.created_at).toISOString(),
  },
});

export interface NewAccount {
  username: string;
  email: string | null;
  passwordHash: string | null;
  googleSub: string | null;
  country: string;
}

/** Throws the database's own error when the name or email is taken; see `clash`. */
export async function createAccount(db: Db, a: NewAccount): Promise<Account> {
  for (;;) {
    try {
      const [row] = await db.query(
        'insert into users (player_id, username, email, password_hash, google_sub, country) values ($1, $2, $3, $4, $5, $6) returning *',
        [newPlayerId(), a.username, a.email, a.passwordHash, a.googleSub, a.country],
      );
      return toAccount(row);
    } catch (e) {
      if (clash(e) !== 'users_player_id_key') throw e;
    }
  }
}

const GUEST_DAYS = 30;
const guestCard = (r: Row): PlayerCard => ({
  id: r.player_id, name: r.username, country: r.country, avatar: null, defaultAvatar: r.default_avatar, guest: true, tone: 1,
  wins: r.wins, losses: r.losses, draws: r.draws, rating: 1000,
});
const guestMe = (r: Row): Me => ({
  ...guestCard(r),
  email: null,
  ranked: { wins: 0, losses: 0, draws: 0, streak: 0, best: 0 },
  hasPassword: false,
  hasGoogle: false,
  openRequests: false,
  since: new Date(r.created_at).toISOString(),
});

/** Creates a temporary identity and stores only a hash of its high-entropy session token. */
export async function createGuest(db: Db, country: string): Promise<{ token: string; me: Me }> {
  let username = '';
  let playerId = '';
  for (;;) {
    username = `Guest_${letters(10)}`;
    playerId = `G${letters(12)}`;
    const [name] = await db.query('select 1 from users where lower(username) = lower($1) union all select 1 from guest_players where lower(username) = lower($1) limit 1', [username]);
    const [id] = await db.query('select 1 from users where player_id = $1 union all select 1 from guest_players where player_id = $1 limit 1', [playerId]);
    if (!name && !id) break;
  }
  const token = newToken();
  const [row] = await db.tx(async (query) => {
    const [guest] = await query(
      `insert into guest_players (player_id, username, country, default_avatar, expires_at)
       values ($1, $2, $3, $4, now() + make_interval(days => $5::int)) returning *`,
      [playerId, username, country, randomInt(6), GUEST_DAYS],
    );
    await query('insert into guest_sessions (token_hash, guest_id, expires_at) values ($1, $2, now() + make_interval(days => $3::int))', [hashToken(token), guest.id, GUEST_DAYS]);
    return [guest];
  });
  return { token, me: guestMe(row) };
}

/** Validates and renews a temporary session, returning its backend-owned identity. */
export async function guestBySession(db: Db, token: string | null): Promise<GuestIdentity | null> {
  if (!token) return null;
  const hash = hashToken(token);
  const [row] = await db.query(
    `select g.*, s.expires_at < now() + make_interval(days => $2::int) as ageing
     from guest_sessions s join guest_players g on g.id = s.guest_id
     where s.token_hash = $1 and s.expires_at > now() and g.expires_at > now()`,
    [hash, GUEST_DAYS - 1],
  );
  if (!row) return null;
  if (row.ageing) {
    await Promise.all([
      db.query('update guest_sessions set expires_at = now() + make_interval(days => $2::int) where token_hash = $1', [hash, GUEST_DAYS]),
      db.query('update guest_players set expires_at = now() + make_interval(days => $2::int) where id = $1', [row.id, GUEST_DAYS]),
    ]);
  }
  return { id: row.id, uid: -row.id, me: guestMe(row) };
}

export async function updateGuest(db: Db, id: number, changes: { username?: string; defaultAvatar?: number }): Promise<Me> {
  if (changes.username) {
    const [taken] = await db.query('select 1 from users where lower(username) = lower($1)', [changes.username]);
    if (taken) throw Object.assign(new Error('Somebody already has that name.'), { code: '23505', constraint: 'users_username_key' });
  }
  const [row] = await db.query(
    `update guest_players set username = coalesce($2, username), default_avatar = coalesce($3, default_avatar)
     where id = $1 returning *`,
    [id, changes.username ?? null, changes.defaultAvatar ?? null],
  );
  if (!row) throw new Error('Guest expired');
  return guestMe(row);
}

/** Moves a guest into the permanent users table without changing its public ID or game UID. */
export async function upgradeGuest(db: Db, id: number, a: NewAccount): Promise<Account> {
  return db.tx(async (query) => {
    const [guest] = await query('select * from guest_players where id = $1 and expires_at > now() for update', [id]);
    if (!guest) throw new Error('Guest session expired. Continue as a guest again.');
    const [row] = await query(
      `insert into users (id, player_id, username, email, password_hash, google_sub, country, default_avatar, wins, losses, draws)
       overriding system value values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning *`,
      [-id, guest.player_id, a.username, a.email, a.passwordHash, a.googleSub, a.country, guest.default_avatar, guest.wins, guest.losses, guest.draws],
    );
    await query('update guest_matches set guest_id = null, user_id = $2 where guest_id = $1', [id, -id]);
    await query('delete from guest_players where id = $1', [id]);
    return toAccount(row);
  });
}

/** Expired, disconnected guests and their unclaimed temporary history are removed. */
export async function cleanExpiredGuests(db: Db, isProtected: (uid: number) => Promise<boolean>) {
  const rows = await db.query<{ id: number }>('select id from guest_players where expires_at < now()');
  const expired: number[] = [];
  for (const row of rows) if (!(await isProtected(-row.id))) expired.push(row.id);
  if (expired.length) await db.query('delete from guest_players where id = any($1::int[])', [expired]);
}

const one = async (db: Db, where: string, value: unknown) => {
  const [row] = await db.query(`select * from users where ${where} and banned_at is null`, [value]);
  return row ? toAccount(row) : null;
};
export const accountById = (db: Db, id: number) => one(db, 'id = $1', id);
export const accountByGoogle = (db: Db, sub: string) => one(db, 'google_sub = $1', sub);
/** By username or email, whichever was typed. */
export const accountByLogin = (db: Db, login: string) => one(db, login.includes('@') ? 'lower(email) = lower($1)' : 'lower(username) = lower($1)', login);

export interface Changes {
  username?: string;
  country?: string;
  openRequests?: boolean;
}
export async function updateAccount(db: Db, id: number, c: Changes): Promise<Account> {
  const [row] = await db.query(
    'update users set username = coalesce($2, username), country = coalesce($3, country), open_requests = coalesce($4, open_requests) where id = $1 returning *',
    [id, c.username ?? null, c.country ?? null, c.openRequests ?? null],
  );
  return toAccount(row);
}
export async function linkGoogle(db: Db, id: number, sub: string) {
  await db.query('update users set google_sub = $2 where id = $1', [id, sub]);
}

/** Cards for people about to sit at a table. */
export async function cards(db: Db, ids: number[]): Promise<Map<number, PlayerCard>> {
  const users = await db.query(`select u.id, ${CARD} from users u where u.id = any($1::int[])`, [ids]);
  const guests = await db.query(
    `select -g.id as id, g.player_id, g.username, g.country, g.default_avatar, g.wins, g.losses, g.draws, 1000 as rating
     from guest_players g where g.id = any($1::int[])`,
    [ids.filter((id) => id < 0).map((id) => -id)],
  );
  return new Map([...users.map((r) => [r.id, toCard(r)] as const), ...guests.map((r) => [r.id, guestCard(r)] as const)]);
}

/* ---- a forgotten password ---- */

const normal = (code: string) => hashToken(code.toUpperCase().replace(/[^A-Z0-9]/g, ''));

/** A new code that lets this player choose a new password. The old one stops working. */
export async function renewRecovery(db: Db, id: number): Promise<string> {
  const code = newRecoveryCode();
  await db.query('update users set recovery_hash = $2 where id = $1', [id, normal(code)]);
  return code;
}

/** Sets a new password if the code is right, and logs every device out. The code is used up. */
export async function recover(db: Db, login: string, code: string, passwordHash: string): Promise<Account | null> {
  return db.tx(async (query) => {
    const [row] = await query(
      `update users set password_hash = $3, recovery_hash = null
       where recovery_hash = $2 and banned_at is null and ${login.includes('@') ? 'lower(email)' : 'lower(username)'} = lower($1) returning *`,
      [login, normal(code), passwordHash],
    );
    if (!row) return null;
    await query('delete from sessions where user_id = $1', [row.id]);
    return toAccount(row);
  });
}

/* ---- sessions ---- */

export async function openSession(db: Db, userId: number) {
  const token = newToken();
  await db.query(`insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + make_interval(days => $3::int))`, [hashToken(token), userId, SESSION_DAYS]);
  return token;
}

export async function accountBySession(db: Db, token: string | null): Promise<Account | null> {
  if (!token) return null;
  const hash = hashToken(token);
  const [row] = await db.query(
    `select u.*, s.expires_at < now() + make_interval(days => $2::int) as ageing
     from sessions s join users u on u.id = s.user_id
     where s.token_hash = $1 and s.expires_at > now() and u.banned_at is null`,
    [hash, SESSION_DAYS - 1],
  );
  if (!row) return null;
  // people who keep playing stay logged in
  if (row.ageing) await db.query('update sessions set expires_at = now() + make_interval(days => $2::int) where token_hash = $1', [hash, SESSION_DAYS]);
  return toAccount(row);
}

export const closeSession = (db: Db, token: string) => db.query('delete from sessions where token_hash = $1', [hashToken(token)]);
export const forgetOldSessions = (db: Db) => db.query('delete from sessions where expires_at < now()');

/* ---- pictures ---- */

/** Re-encodes whatever was uploaded, which also strips hidden data and rejects anything that is not an image. */
export async function setPicture(db: Db, userId: number, upload: Buffer | null) {
  const image = upload && (await sharp(upload, { limitInputPixels: 30_000_000 }).rotate().resize(192, 192, { fit: 'cover' }).webp({ quality: 80 }).toBuffer());
  const hash = image && createHash('sha256').update(image).digest('hex').slice(0, 32);
  await db.tx(async (query) => {
    const [old] = await query<{ avatar: string | null }>('select avatar from users where id = $1 for update', [userId]);
    if (hash) await query('insert into avatars (hash, image) values ($1, $2) on conflict (hash) do nothing', [hash, image]);
    await query('update users set avatar = $2 where id = $1', [userId, hash]);
    if (old?.avatar && old.avatar !== hash) await query('delete from avatars a where a.hash = $1 and not exists (select 1 from users where avatar = a.hash)', [old.avatar]);
  });
  return avatarUrl(hash);
}

export async function picture(db: Db, hash: string): Promise<Uint8Array | null> {
  const [row] = await db.query<{ image: Uint8Array }>('select image from avatars where hash = $1', [hash]);
  return row?.image ?? null;
}

/** Copies a Google profile picture, so players' browsers never have to ask Google for it. */
export async function copyGooglePicture(db: Db, userId: number, url: string) {
  const { protocol, hostname } = new URL(url);
  if (protocol !== 'https:' || !hostname.endsWith('.googleusercontent.com')) return;
  const r = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'error' });
  if (r.ok) await setPicture(db, userId, Buffer.from(await r.arrayBuffer()));
}
