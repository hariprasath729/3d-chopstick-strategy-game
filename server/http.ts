import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { Server } from 'socket.io';
import { z } from 'zod';
import { isCountry } from '../src/online/countries';
import type { Me, Status } from '../src/online/protocol';
import * as accounts from './accounts';
import { COOKIE, checkPassword, googleVerifier, hashPassword, readCookie, type GoogleIdentity } from './auth';
import { ROOT, type Config } from './config';
import { clash, type Db } from './db';
import * as friends from './friends';
import type { Live } from './live/types';
import { nameProblem, suggestName } from './names';
import { channel } from './rooms';
import { visitor } from './sockets';
import { guestHistory, history, ranking } from './stats';

/** A problem worth explaining to the player. */
class Fail extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly field?: string,
  ) {
    super(message);
  }
}

const Username = z.string().superRefine((name, ctx) => {
  const problem = nameProblem(name);
  if (problem) ctx.addIssue({ code: 'custom', message: problem });
});
const Country = z.string().refine(isCountry, 'Choose your country.');
const NewPassword = z.string().min(8, 'Use at least 8 characters.').max(200);
const Login = z.string().trim().min(1, 'Enter your username or email.').max(200);
const SignUp = z.object({ username: Username, email: z.email('That doesn’t look like an email address.').max(200), password: NewPassword, country: Country });
const LogIn = z.object({ login: Login, password: z.string().min(1, 'Enter your password.').max(200) });

function parse<T>(shape: z.ZodType<T>, body: unknown): T {
  const r = shape.safeParse(body);
  if (r.success) return r.data;
  const [issue] = r.error.issues;
  throw new Fail(400, 'invalid', issue.message, String(issue.path[0] ?? ''));
}

/** Turns "already taken" from the database into words. */
async function unlessTaken<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (e) {
    const rule = clash(e);
    if (rule === 'users_username_key') throw new Fail(409, 'taken', 'Somebody already has that name.', 'username');
    if (rule === 'users_email_key') throw new Fail(409, 'taken', 'There is already an account with this email. Log in instead.', 'email');
    if (rule === 'users_google_sub_key') throw new Fail(409, 'taken', 'That Google account already belongs to another player.');
    throw e;
  }
}

const REFUSED: Partial<Record<friends.Asked, [number, string]>> = {
  nobody: [404, 'No player has that name.'],
  yourself: [400, 'That’s you.'],
  already: [409, 'You’re already friends.'],
  waiting: [409, 'You’ve already asked. They haven’t answered yet.'],
  closed: [403, 'This player doesn’t take friend requests.'],
  too_many: [429, 'You have too many requests waiting for an answer.'],
};

interface Deps {
  config: Config;
  db: Db;
  live: Live;
  io: Server;
  countOnline(): Promise<number>;
}

export function api(app: Express, { config, db, live, io, countOnline }: Deps) {
  const r = express.Router();
  const google = config.googleClientId ? googleVerifier(config.googleClientId, config.googleKeysUrl) : null;
  const whoIsOnline = (ids: number[]) => live.whoIsOnline(ids, Date.now());

  const address = (req: Request) => (config.proxied && (req.get('cf-connecting-ip') || req.get('fly-client-ip'))) || req.ip || 'unknown';
  const limit = async (key: string, max: number, ms: number) => {
    if ((await live.hit(key, ms)) > max) throw new Fail(429, 'slow_down', 'Too many tries. Wait a few minutes and try again.');
  };
  // our own page has a cookie; pages hosted elsewhere cannot, so they send the token themselves
  const tokenOf = (req: Request) => /^Bearer (\S+)$/.exec(req.get('authorization') ?? '')?.[1] ?? readCookie(req.headers.cookie);
  const known = (req: Request) => accounts.accountBySession(db, tokenOf(req));
  const guest = (req: Request) => accounts.guestBySession(db, tokenOf(req));
  const me = async (req: Request) => {
    const a = await known(req);
    if (!a) throw new Fail(401, 'login', 'Log in first.');
    return a;
  };
  const logIn = async (req: Request, res: Response, a: accounts.Account, extra: object = {}) => {
    const token = await accounts.openSession(db, a.id);
    if (visitor(req, config.clients) === 'client') return void res.json({ user: a.me, token, ...extra });
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: accounts.SESSION_DAYS * 86_400_000, path: '/' });
    res.json({ user: a.me, ...extra });
  };

  r.use((req, res, next) => {
    const from = visitor(req, config.clients);
    if (from === 'client') {
      res.set('Access-Control-Allow-Origin', req.headers.origin!).vary('Origin');
      if (req.method === 'OPTIONS') {
        res.set({ 'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '86400' });
        return void res.status(204).end();
      }
    }
    if (from === 'stranger' && req.method !== 'GET' && req.method !== 'HEAD') throw new Fail(403, 'origin', 'This request came from another site.');
    res.set('Cache-Control', 'no-store');
    next();
  });
  r.use(express.json({ limit: '10kb' }));

  r.get('/status', async (_req, res) => {
    res.json({ online: await countOnline(), googleClientId: config.googleClientId || null } satisfies Status);
  });

  /* ---- getting in ---- */

  r.post('/auth/guest', async (req, res) => {
    const { country } = parse(z.object({ country: Country }), req.body);
    await limit(`guest:${address(req)}`, 8, 3_600_000);
    const created = await accounts.createGuest(db, country);
    if (visitor(req, config.clients) === 'client') return void res.json({ user: created.me, token: created.token });
    res.cookie(COOKIE, created.token, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: 30 * 86_400_000, path: '/' });
    res.json({ user: created.me });
  });

  r.post('/auth/signup', async (req, res) => {
    const d = parse(SignUp, req.body);
    await limit(`signup:${address(req)}`, 30, 3_600_000);
    const passwordHash = await hashPassword(d.password);
    const currentGuest = await guest(req);
    const create = currentGuest
      ? accounts.upgradeGuest(db, currentGuest.id, { username: d.username, email: d.email, passwordHash, googleSub: null, country: d.country })
      : accounts.createAccount(db, { username: d.username, email: d.email, passwordHash, googleSub: null, country: d.country });
    const a = await unlessTaken(create);
    await logIn(req, res, a, { recovery: await accounts.renewRecovery(db, a.id) });
  });

  r.post('/auth/login', async (req, res) => {
    const d = parse(LogIn, req.body);
    await limit(`login:${address(req)}`, 40, 600_000);
    await limit(`login:${d.login.toLowerCase()}`, 15, 600_000);
    const a = await accounts.accountByLogin(db, d.login);
    if (!(await checkPassword(d.password, a?.passwordHash ?? null)) || !a) throw new Fail(401, 'wrong', 'That username and password don’t match.', 'password');
    await logIn(req, res, a);
  });

  r.post('/auth/recover', async (req, res) => {
    const d = parse(z.object({ login: Login, code: z.string().trim().min(1, 'Enter your recovery code.').max(60), password: NewPassword }), req.body);
    await limit(`recover:${address(req)}`, 20, 3_600_000);
    await limit(`recover:${d.login.toLowerCase()}`, 10, 3_600_000);
    const a = await accounts.recover(db, d.login, d.code, await hashPassword(d.password));
    if (!a) throw new Fail(401, 'wrong', 'That code doesn’t belong to this account.', 'code');
    io.in(channel(a.id)).disconnectSockets(true);
    await logIn(req, res, a, { recovery: await accounts.renewRecovery(db, a.id) });
  });

  r.post('/auth/google', async (req, res) => {
    if (!google) throw new Fail(404, 'off', 'Google sign-in is not set up on this server.');
    await limit(`google:${address(req)}`, 40, 600_000);
    const { credential } = parse(z.object({ credential: z.string().max(5000) }), req.body);
    let who: GoogleIdentity;
    try {
      who = await google(credential);
    } catch {
      throw new Fail(401, 'google', 'Google could not confirm that sign-in. Try again.');
    }
    const current = await known(req);
    if (current) {
      // already logged in: this connects Google to the account
      await unlessTaken(accounts.linkGoogle(db, current.id, who.sub));
      return void res.json({ user: (await accounts.accountById(db, current.id))!.me });
    }
    const currentGuest = await guest(req);
    if (currentGuest && (await accounts.accountByGoogle(db, who.sub))) {
      throw new Fail(409, 'taken', 'That Google account already belongs to another player. Use the account form to save this guest first.');
    }
    const player = await accounts.accountByGoogle(db, who.sub);
    if (player) return logIn(req, res, player);
    // never join accounts just because the email matches: nobody has proved the older one owns it
    if (await accounts.accountByLogin(db, who.email)) throw new Fail(409, 'taken', 'You already have an account with this email. Log in with your password, then connect Google from your profile.');
    const ticket = crypto.randomUUID();
    await live.stash(`google:${ticket}`, JSON.stringify(who), 900_000);
    res.json({ ticket, suggestion: currentGuest?.me.name ?? suggestName(who.name || who.email.split('@')[0]) });
  });

  r.post('/auth/google/finish', async (req, res) => {
    const d = parse(z.object({ ticket: z.uuid(), username: Username, country: Country }), req.body);
    const raw = await live.peek(`google:${d.ticket}`);
    if (!raw) throw new Fail(410, 'expired', 'That took too long. Continue with Google again.');
    const who = JSON.parse(raw) as GoogleIdentity;
    const currentGuest = await guest(req);
    const create = currentGuest
      ? accounts.upgradeGuest(db, currentGuest.id, { username: d.username, email: who.email, passwordHash: null, googleSub: who.sub, country: d.country })
      : accounts.createAccount(db, { username: d.username, email: who.email, passwordHash: null, googleSub: who.sub, country: d.country });
    const a = await unlessTaken(create);
    await live.take(`google:${d.ticket}`);
    if (who.picture) await accounts.copyGooglePicture(db, a.id, who.picture).catch((e) => console.error('Google picture:', (e as Error).message));
    await logIn(req, res, (await accounts.accountById(db, a.id))!);
  });

  r.post('/auth/logout', async (req, res) => {
    const token = tokenOf(req);
    const a = await accounts.accountBySession(db, token);
    const g = a ? null : await accounts.guestBySession(db, token);
    if (token) await accounts.closeSession(db, token);
    if (a) io.in(channel(a.id)).disconnectSockets(true);
    if (g) io.in(channel(g.uid)).disconnectSockets(true);
    res.clearCookie(COOKIE, { path: '/' }).json({ ok: true });
  });

  /* ---- your account ---- */

  r.get('/me', async (req, res) => {
    const a = await known(req);
    res.json({ user: a?.me ?? (await guest(req))?.me ?? null } satisfies { user: Me | null });
  });

  r.patch('/me', async (req, res) => {
    const d = parse(z.object({ username: Username.optional(), country: Country.optional(), openRequests: z.boolean().optional(), defaultAvatar: z.int().min(0).max(5).optional() }), req.body);
    const g = await guest(req);
    if (g) {
      if (d.country || d.openRequests !== undefined) throw new Fail(400, 'invalid', 'Guest settings only support a display name and default avatar.');
      if (d.username && d.username !== g.me.name) await limit(`guest-rename:${g.id}`, 10, 86_400_000);
      try {
        return void res.json({ user: await accounts.updateGuest(db, g.id, { username: d.username, defaultAvatar: d.defaultAvatar }) });
      } catch (e) {
        if (['guest_players_username_key', 'users_username_key'].includes(clash(e) ?? '')) throw new Fail(409, 'taken', 'Somebody already has that name.', 'username');
        throw e;
      }
    }
    const a = await me(req);
    if (d.username && d.username !== a.me.name) await limit(`rename:${a.id}`, 3, 86_400_000);
    res.json({ user: (await unlessTaken(accounts.updateAccount(db, a.id, d))).me });
  });

  r.post('/me/recovery', async (req, res) => {
    const a = await me(req);
    await limit(`login:${a.me.name.toLowerCase()}`, 15, 600_000);
    const { password } = parse(z.object({ password: z.string().max(200) }), req.body);
    if (!(await checkPassword(password, a.passwordHash))) throw new Fail(401, 'wrong', 'That’s not your password.', 'password');
    res.json({ recovery: await accounts.renewRecovery(db, a.id) });
  });

  r.put('/me/picture', express.raw({ type: 'image/*', limit: '2mb' }), async (req, res) => {
    const a = await me(req);
    await limit(`picture:${a.id}`, 20, 3_600_000);
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Fail(400, 'picture', 'Choose a picture first.');
    let avatar: string | null;
    try {
      avatar = await accounts.setPicture(db, a.id, req.body);
    } catch (e) {
      if (e instanceof Error && /unsupported|corrupt|pixel limit|Input/i.test(e.message)) throw new Fail(400, 'picture', 'That file isn’t a picture this game can read.');
      throw e;
    }
    res.json({ avatar });
  });
  r.delete('/me/picture', async (req, res) => {
    await accounts.setPicture(db, (await me(req)).id, null);
    res.json({ avatar: null });
  });

  r.get('/me/history', async (req, res) => {
    const { before } = parse(z.object({ before: z.iso.datetime().optional() }), req.query);
    const g = await guest(req);
    if (g) return void res.json({ matches: await guestHistory(db, g.id, before ?? null) });
    const a = await me(req);
    res.json({ matches: await history(db, a.id, before ?? null, whoIsOnline) });
  });

  /* ---- friends ---- */

  /** Makes the other player's screen fetch the list again. */
  const nudge = (id: number | null) => id !== null && io.to(channel(id)).emit('friends');

  r.get('/players', async (req, res) => {
    const a = await me(req);
    await limit(`find:${a.id}`, 90, 60_000);
    const { q } = parse(z.object({ q: z.string().trim().min(2).max(16) }), req.query);
    res.json({ players: await friends.findPlayers(db, a.id, q) });
  });

  r.get('/friends', async (req, res) => {
    res.json(await friends.friendList(db, (await me(req)).id, whoIsOnline));
  });

  r.post('/friends', async (req, res) => {
    const a = await me(req);
    const { username } = parse(z.object({ username: z.string().trim().min(1, 'Enter a name.').max(16) }), req.body);
    await limit(`ask:${a.id}`, 40, 3_600_000);
    const { result, them } = await friends.ask(db, a.id, username);
    const refused = REFUSED[result];
    if (refused) throw new Fail(refused[0], result, refused[1], 'username');
    nudge(them);
    res.json({ result, ...(await friends.friendList(db, a.id, whoIsOnline)) });
  });

  r.post('/friends/:player/accept', async (req, res) => {
    const a = await me(req);
    nudge(await friends.accept(db, a.id, req.params.player));
    res.json(await friends.friendList(db, a.id, whoIsOnline));
  });

  r.delete('/friends/:player', async (req, res) => {
    const a = await me(req);
    nudge(await friends.part(db, a.id, req.params.player));
    res.json(await friends.friendList(db, a.id, whoIsOnline));
  });

  /* ---- everybody ---- */

  r.get('/avatars/:hash', async (req, res) => {
    const image = /^[0-9a-f]{32}$/.test(req.params.hash) ? await accounts.picture(db, req.params.hash) : null;
    if (!image) throw new Fail(404, 'none', 'No such picture.');
    // the address changes with the picture, so it can be kept forever
    res.set('Cache-Control', 'public, max-age=31536000, immutable').type('image/webp').send(Buffer.from(image));
  });

  const boards = new Map<string, { at: number; board: ReturnType<typeof ranking> }>();
  r.get('/leaderboard', async (req, res) => {
    const q = parse(z.object({ period: z.enum(['week', 'month', 'all']).default('week'), country: Country.optional(), friends: z.literal('1').optional() }), req.query);
    const a = q.friends ? await me(req) : await known(req);
    const key = [q.period, q.country, q.friends, a?.id].join(':');
    let hit = boards.get(key);
    if (!hit || Date.now() - hit.at > 5_000) {
      if (boards.size > 500) boards.clear();
      const ids = q.friends ? friends.friendIds(db, a!.id).then((f) => [...f, a!.id]) : null;
      hit = { at: Date.now(), board: Promise.resolve(ids).then((list) => ranking(db, q.period, { country: q.country ?? null, ids: list }, a?.id ?? null, whoIsOnline)) };
      boards.set(key, hit);
      hit.board.catch(() => boards.delete(key));
    }
    res.json(await hit.board);
  });

  r.use(() => {
    throw new Fail(404, 'none', 'Nothing here.');
  });
  // four arguments, or Express does not take it for an error handler
  r.use((e: Error & { status?: number; type?: string }, _req: Request, res: Response, _next: NextFunction) => {
    if (e instanceof Fail) return void res.status(e.status).json({ error: e.code, message: e.message, field: e.field });
    if (e.type === 'entity.too.large') return void res.status(413).json({ error: 'large', message: 'That file is too big.' });
    if (e.status && e.status < 500) return void res.status(e.status).json({ error: 'invalid', message: 'The server could not read that.' });
    console.error('API:', e);
    res.status(500).json({ error: 'broken', message: 'Something went wrong on our side. Try again.' });
  });

  app.use('/api', r);
  app.use('/flags', express.static(path.join(ROOT, 'node_modules/country-flag-icons/3x2'), { maxAge: '30d', index: false }));
  app.get('/healthz', async (_req, res) => {
    try {
      await db.query('select 1');
      res.send('ok');
    } catch {
      res.status(503).send('no database');
    }
  });
}
