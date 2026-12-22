/**
 * Plays the online game the way real people do, against real servers: npm run check:online
 *
 * By default it starts one server with the built-in database. With TEST_REDIS_URL the running matches
 * live in that Redis, under a prefix of their own that is removed afterwards. With TEST_DATABASE_URL as
 * well it starts two servers that share both, and puts the players on different ones.
 */
import { createServer } from 'node:http';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import sharp from 'sharp';
import { createClient } from 'redis';
import { io, type Socket } from 'socket.io-client';
import { applyMove, isDeadlock, legalMoves, other, passTurn, winnerOf, type Board, type Move, type Rules, type Variant } from '../src/game/rules';
import { levelOf, merge, type Hello, type Invitation, type Message, type Moved, type PlayerCard, type Reply, type RoomView } from '../src/online/protocol';
import { COUNTRIES } from '../src/online/countries';
import { existsSync } from 'node:fs';
import { readAddress } from '../server/db';
import { RedisLive } from '../server/live/redis';
import { cleanChat } from '../server/names';
import { PACE } from '../server/room';
import { start, type Running } from '../server/server';
import { ratingChange } from '../server/stats';

let failed = 0;
let passed = 0;
const ok = (what: string, pass: unknown, extra: unknown = '') => {
  if (pass) passed++;
  else failed++;
  if (!pass || process.env.VERBOSE) console.log(`${pass ? '  ok  ' : '  FAIL'} ${what}`, pass ? '' : extra);
};
const section = (name: string) => console.log(name);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ---- a stand-in for Google's key server ---- */
const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const { publicKey, privateKey } = await generateKeyPair('RS256');
const stranger = await generateKeyPair('RS256');
const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
const keyServer = createServer((_q, r) => r.setHeader('content-type', 'application/json').end(JSON.stringify({ keys: [jwk] }))).listen(0);
const keysUrl = `http://127.0.0.1:${(keyServer.address() as { port: number }).port}/`;
const googleToken = (claims: Record<string, unknown> = {}, { key = privateKey, aud = CLIENT_ID, exp = '1h', iss = 'https://accounts.google.com' } = {}) =>
  new SignJWT({ email: 'maria@gmail.com', email_verified: true, name: 'María López', ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setSubject(String(claims.sub ?? 'g-1')).setIssuedAt().setIssuer(iss).setAudience(aud).setExpirationTime(exp).sign(key);

/* ---- servers ---- */
const shared = process.env.TEST_DATABASE_URL && process.env.TEST_REDIS_URL;
const remote = process.env.TEST_REDIS_URL ?? '';
/** Milliseconds to that Redis and back. Every step makes a few such trips, so all waiting times below grow with it. */
const lag = remote
  ? await (async () => {
      const c = createClient({ url: remote, RESP: 2 });
      await c.connect();
      const t = performance.now();
      for (let i = 0; i < 4; i++) await c.ping();
      const ms = (performance.now() - t) / 4;
      await c.close();
      return ms;
    })()
  : 0;
const pace = {
  ...PACE, turn: 2_500 + 14 * lag, opening: 40, settle: 40, late: 150 + lag, away: 1_500 + 14 * lag, found: 500 + 22 * lag, avoid: 300, countdown: 120 + 4 * lag,
  lobbyAway: 900 + 8 * lag, beat: 400 + 4 * lag, rescue: 400 + 4 * lag,
};
const PAGE = 'https://play.example';
const run = Math.random().toString(36).slice(2, 6);
const base = {
  port: 0, databaseUrl: process.env.TEST_DATABASE_URL ?? 'embedded:', databasePool: 5, redisUrl: remote,
  googleClientId: CLIENT_ID, googleKeysUrl: keysUrl, proxied: true, client: 'none' as const, pace, clients: [PAGE], redisPrefix: `test-${run}:`,
  // the bots play far faster than people; the real limit has its own check below
  flood: { burst: 1e6, perSecond: 1e6 },
};
const servers: Running[] = await Promise.all((shared ? [1, 2] : [1]).map(() => start(base)));
console.log(shared ? 'Two servers, one Postgres, one Redis\n' : `One server, built-in database${remote ? `, Redis ${Math.round(lag)} ms away` : ''}\n`);

/* ---- a player ---- */
let born = 0;
class Person {
  cookie = '';
  socket!: Socket;
  room: RoomView | null = null;
  why: string | null = null;
  heard: string[] = [];
  invited: Invitation | null = null;
  recovery = '';
  /** Set when the page is hosted elsewhere and has to send its login itself. */
  token = '';
  hello: Hello | null = null;
  readonly name: string;
  readonly url: string;
  constructor(name: string, at = born) {
    this.name = `${name}_${run}`;
    this.url = `http://127.0.0.1:${servers[at % servers.length].port}`;
    born++;
  }
  async http(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const raw = Buffer.isBuffer(body);
    const r = await fetch(this.url + path, {
      method,
      headers: { cookie: this.cookie, 'x-forwarded-for': `10.0.0.${born}`, ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : raw ? (body as never) : JSON.stringify(body),
    });
    const set = r.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const type = r.headers.get('content-type') ?? '';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const answer: any = type.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, set, type, body: answer };
  }
  async signUp(country = 'IN') {
    const r = await this.http('POST', '/api/auth/signup', { username: this.name, email: `${this.name}@example.com`, password: 'correct horse', country });
    if (r.status !== 200) throw new Error(`sign-up failed: ${JSON.stringify(r.body)}`);
    this.recovery = r.body.recovery;
    return this;
  }
  connect() {
    this.hello = null;
    this.socket = io(this.url, { ...(this.token ? { auth: { token: this.token }, extraHeaders: { origin: PAGE } } : { extraHeaders: { cookie: this.cookie } }), transports: ['websocket'], forceNew: true, reconnection: false });
    this.socket.on('hello', (h: Hello) => ((this.hello = h), (this.room = h.room)));
    this.socket.on('room', (r: RoomView | null, why?: string) => {
      if (r && this.room?.id === r.id && r.v < this.room.v) return;
      this.room = r;
      this.why = why ?? null;
    });
    this.socket.on('moved', (m: Moved) => {
      const next = this.room && merge(this.room, m);
      if (!next) throw new Error('missed a move');
      this.room = next;
    });
    this.socket.on('said', (m: Message) => this.heard.push('word' in m ? m.word : m.text));
    this.socket.on('invited', (i: Invitation) => (this.invited = i));
    this.socket.on('friends', () => this.heard.push('friends changed'));
    this.socket.on('aim', (s: number | null) => this.heard.push(`aim ${s}`));
    this.socket.on('replaced', () => this.heard.push('replaced'));
    return this.until(() => this.hello, 'hello').then(() => this);
  }
  send(event: string, data: object = {}): Promise<Reply> {
    return this.socket.timeout(4000 + 30 * lag).emitWithAck(event, data).catch(() => ({ ok: false, error: 'timeout' }) as Reply);
  }
  async until(test: () => unknown, what: string, ms = 6000) {
    for (const end = Date.now() + ms + 40 * lag; Date.now() < end; await sleep(5)) if (test()) return true;
    throw new Error(`${this.name} waited too long for ${what} (phase ${this.room?.phase})`);
  }
  get board() {
    return this.room!.game!.board;
  }
  get myTurn() {
    return this.room?.phase === 'playing' && this.board.turn === 0;
  }
  move(move: Move, seq = this.room!.game!.log.length, game = this.room!.game!.id) {
    return this.send('move', { game, seq, move });
  }
}
const error = (r: Reply) => (r.ok ? 'ok' : r.error);
const mirror = (b: Board): Board => ({ hands: [b.hands[1], b.hands[0]], turn: other(b.turn) });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const pickFrom = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)];
const people = async (n: number, ...countries: string[]) => {
  const all = [];
  for (let i = 0; i < n; i++) all.push(await (await new Person(`p${born}`).signUp(countries[i] ?? 'IN')).connect());
  return all;
};
const search = (p: Person, ...variants: Variant[]) => p.send('search', { variants: variants.length ? variants : ['rollover', 'cutoff', 'exact'], tone: 2 });
const inPlay = (...all: Person[]) => Promise.all(all.map((p) => p.until(() => p.room?.phase === 'playing', 'the match to start')));
async function matched(a: Person, b: Person, v: Variant = 'rollover') {
  await search(a, v);
  await search(b, v);
  await inPlay(a, b);
}
/** Plays random legal moves to the end, checking after each that both sides hold the same board as an independent copy of the rules. */
async function playOut(a: Person, b: Person, rules: Rules) {
  let copy: Board = a.board;
  let seen = a.room!.game!.log.length;
  while (a.room!.phase === 'playing') {
    const p = a.myTurn ? a : b;
    const q = p === a ? b : a;
    const n = p.room!.game!.log.length;
    const reply = await p.move(pickFrom(legalMoves(p.board, rules)));
    if (!reply.ok) throw new Error(`move refused: ${reply.error}`);
    await Promise.all([p, q].map((x) => x.until(() => x.room!.game!.log.length > n, 'a move')));
    for (const e of a.room!.game!.log.slice(seen)) copy = e.m ? applyMove(copy, e.m, rules) : passTurn(copy);
    seen = a.room!.game!.log.length;
    if (!same(copy, a.board) || !same(mirror(copy), b.board)) throw new Error(`boards differ: ${JSON.stringify([copy, a.board, b.board])}`);
  }
  const over = a.room!.game!.over!;
  const w = winnerOf(copy);
  const fits = over.reason === 'knockout' ? w === over.winner && w !== null : w === null && over.winner === null && (over.reason !== 'deadlock' || isDeadlock(copy, rules));
  return { over, turns: seen, fits };
}

try {
  section('Accounts');
  {
    const a = new Person('Asha');
    const good = { username: a.name, email: 'Asha@Example.com', password: 'correct horse', country: 'IN' };
    const bad = async (patch: object, field: string) => {
      const r = await a.http('POST', '/api/auth/signup', { ...good, ...patch });
      ok(`sign-up refuses ${JSON.stringify(patch)}`, r.status === 400 && r.body.field === field, r.body);
    };
    await bad({ username: 'ab' }, 'username');
    await bad({ username: 'has space' }, 'username');
    await bad({ username: 'admin' }, 'username');
    await bad({ username: 'fuck_you' }, 'username');
    await bad({ username: 'f_u_c_k' }, 'username');
    await bad({ email: 'nope' }, 'email');
    await bad({ password: 'short' }, 'password');
    await bad({ country: 'QQ' }, 'country');
    const r = await a.http('POST', '/api/auth/signup', { ...good, wins: 999 });
    ok('sign-up works', r.status === 200 && r.body.user.name === a.name && r.body.user.wins === 0, r.body);
    ok('player ID looks right', /^[A-Z2-9]{8}$/.test(r.body.user.id));
    ok('cookie is locked down', /HttpOnly/i.test(r.set!) && /SameSite=Lax/i.test(r.set!) && !/Secure/i.test(r.set!), r.set);
    ok('no password data leaves the server', !JSON.stringify(r.body).includes('scrypt'));
    ok('session is recognised', (await a.http('GET', '/api/me')).body.user?.name === a.name);
    const b = new Person('Ben');
    ok('names are unique, whatever the case', (await b.http('POST', '/api/auth/signup', { ...good, username: a.name.toUpperCase(), email: 'b@example.com' })).body.field === 'username');
    ok('emails are unique', (await b.http('POST', '/api/auth/signup', { ...good, username: b.name, email: 'asha@example.com' })).body.field === 'email');
    ok('login by name', (await b.http('POST', '/api/auth/login', { login: a.name.toLowerCase(), password: good.password })).status === 200);
    ok('login by email over https sets a Secure cookie', /Secure/i.test((await b.http('POST', '/api/auth/login', { login: 'ASHA@example.com', password: good.password }, { 'x-forwarded-proto': 'https' })).set ?? ''));
    ok('wrong password', (await b.http('POST', '/api/auth/login', { login: a.name, password: 'wrong horse' })).status === 401);
    ok('unknown player', (await b.http('POST', '/api/auth/login', { login: 'nobody_here', password: 'x' })).status === 401);
    ok('requests from other sites are refused', (await a.http('PATCH', '/api/me', { country: 'US' }, { origin: 'https://evil.example' })).status === 403);
    ok('country can change', (await a.http('PATCH', '/api/me', { country: 'US' })).body.user.country === 'US');
    const old = a.cookie;
    await a.http('POST', '/api/auth/logout');
    a.cookie = old;
    ok('logging out ends the session for good', (await a.http('GET', '/api/me')).body.user === null);
    const s = io(a.url, { extraHeaders: { cookie: old }, transports: ['websocket'], forceNew: true, reconnection: false });
    ok('no session, no connection', await new Promise((r2) => s.on('connect_error', (e) => r2(e.message === 'login')).on('connect', () => r2(false))));
    const x = io(a.url, { extraHeaders: { cookie: b.cookie, origin: 'https://evil.example' }, transports: ['websocket'], forceNew: true, reconnection: false });
    ok('no connection from another site', await new Promise((r2) => x.on('connect_error', () => r2(true)).on('connect', () => r2(false))));
    let last = 0;
    for (let i = 0; i < 17; i++) last = (await b.http('POST', '/api/auth/login', { login: 'guess_me', password: `x${i}` })).status;
    ok('password guessing is stopped', last === 429, last);
    ok('every country has a flag', COUNTRIES.every((c) => existsSync(`node_modules/country-flag-icons/3x2/${c}.svg`)), COUNTRIES.filter((c) => !existsSync(`node_modules/country-flag-icons/3x2/${c}.svg`)));
  }

  section('Forgotten password');
  {
    const a = await new Person('Lost').signUp();
    const again = (code: string, login = a.name) => a.http('POST', '/api/auth/recover', { login, code, password: 'battery staple' });
    ok('a code comes with the account', /^([A-Z2-9]{4}-){3}[A-Z2-9]{4}$/.test(a.recovery), a.recovery);
    ok('a wrong code does nothing', (await again('AAAA-BBBB-CCCC-DDDD')).status === 401);
    const old = a.cookie;
    const done = await again(a.recovery.toLowerCase().replaceAll('-', ' '), `${a.name}@example.com`);
    ok('the right one sets a new password, however it is typed', done.status === 200 && done.body.recovery !== a.recovery, done.body);
    ok('it works once', (await again(a.recovery)).status === 401);
    a.cookie = old;
    ok('other devices are logged out', (await a.http('GET', '/api/me')).body.user === null);
    ok('old password is gone', (await a.http('POST', '/api/auth/login', { login: a.name, password: 'correct horse' })).status === 401);
    ok('new password works', (await a.http('POST', '/api/auth/login', { login: a.name, password: 'battery staple' })).status === 200);
    ok('a new code needs the password', (await a.http('POST', '/api/me/recovery', { password: 'nope' })).status === 401 && /-/.test((await a.http('POST', '/api/me/recovery', { password: 'battery staple' })).body.recovery));
    const b = await new Person('Name').signUp();
    ok('a new username', (await a.http('PATCH', '/api/me', { username: `Found_${run}` })).body.user?.name === `Found_${run}`);
    ok('but not one that is taken or rude', (await a.http('PATCH', '/api/me', { username: b.name })).status === 409 && (await a.http('PATCH', '/api/me', { username: 'admin' })).status === 400);
  }

  section('A page hosted somewhere else');
  {
    const p = new Person('Away');
    const page = { origin: PAGE };
    const pre = await fetch(`${p.url}/api/me`, { method: 'OPTIONS', headers: { ...page, 'access-control-request-method': 'PATCH', 'access-control-request-headers': 'authorization' } });
    ok('browser may ask', pre.status === 204 && pre.headers.get('access-control-allow-origin') === PAGE && /authorization/i.test(pre.headers.get('access-control-allow-headers') ?? ''));
    const r = await p.http('POST', '/api/auth/signup', { username: p.name, email: `${p.name}@example.com`, password: 'correct horse', country: 'FR' }, page);
    p.token = r.body.token;
    ok('it gets a token instead of a cookie', r.status === 200 && p.token?.length > 30 && !r.set, r.body);
    ok('which identifies the player', (await p.http('GET', '/api/me', undefined, { ...page, authorization: `Bearer ${p.token}` })).body.user?.name === p.name);
    await p.connect();
    ok('also on the live connection', p.hello !== null);
    p.socket.disconnect();
    ok('other sites get nothing', (await p.http('PATCH', '/api/me', { country: 'US' }, { origin: 'https://evil.example', authorization: `Bearer ${p.token}` })).status === 403);
    const raw = readAddress('postgresql://postgres.abc:p@ss#w/rd?%@aws-0-x.pooler.supabase.com:5432/postgres');
    ok('a database password may be pasted as it is', decodeURIComponent(raw.password) === 'p@ss#w/rd?%' && raw.hostname === 'aws-0-x.pooler.supabase.com' && raw.port === '5432', raw.href);
    ok('or escaped', decodeURIComponent(readAddress('postgres://u:p%40ss@localhost:5432/db').password) === 'p@ss');
  }

  section('Google');
  {
    const g = new Person('Maria');
    const post = async (token: string) => g.http('POST', '/api/auth/google', { credential: token });
    ok('token signed by somebody else', (await post(await googleToken({}, { key: stranger.privateKey }))).status === 401);
    ok('token for another site', (await post(await googleToken({}, { aud: 'other' }))).status === 401);
    ok('expired token', (await post(await googleToken({}, { exp: '-1m' }))).status === 401);
    ok('token from another issuer', (await post(await googleToken({}, { iss: 'https://evil.example' }))).status === 401);
    ok('unconfirmed email', (await post(await googleToken({ email_verified: false }))).status === 401);
    const first = await post(await googleToken());
    ok('newcomer is asked for a name', first.status === 200 && first.body.ticket && /^[A-Za-z]+$/.test(first.body.suggestion), first.body);
    const done = await g.http('POST', '/api/auth/google/finish', { ticket: first.body.ticket, username: g.name, country: 'ES' });
    ok('account is created', done.status === 200 && done.body.user.hasGoogle && !done.body.user.hasPassword, done.body);
    ok('ticket works once', (await g.http('POST', '/api/auth/google/finish', { ticket: first.body.ticket, username: 'Other_1', country: 'ES' })).status === 410);
    g.cookie = '';
    ok('next time goes straight in', (await post(await googleToken())).body.user?.name === g.name);
    const p = await new Person('Paul').signUp();
    g.cookie = '';
    ok('same email does not take over an account', (await post(await googleToken({ sub: 'g-2', email: `${p.name}@example.com` }))).status === 409);
    ok('but can be connected once logged in', (await p.http('POST', '/api/auth/google', { credential: await googleToken({ sub: 'g-2', email: 'x@gmail.com' }) })).body.user?.hasGoogle);
    ok('one Google account, one player', (await p.http('POST', '/api/auth/google', { credential: await googleToken() })).status === 409);
  }

  section('Pictures');
  {
    const a = await new Person('Pic').signUp();
    const png = await sharp({ create: { width: 900, height: 500, channels: 3, background: '#a27bff' } }).png().toBuffer();
    const up = await a.http('PUT', '/api/me/picture', png, { 'content-type': 'image/png' });
    ok('upload', up.status === 200 && up.body.avatar?.startsWith('/api/avatars/'), up.body);
    const got = await a.http('GET', up.body.avatar);
    const info = await sharp(got.body as Buffer).metadata();
    ok('stored small and re-encoded', info.format === 'webp' && info.width === 192 && info.height === 192, info);
    ok('a script is not a picture', (await a.http('PUT', '/api/me/picture', Buffer.from('<svg onload="alert(1)">'.repeat(9)), { 'content-type': 'image/svg+xml' })).status === 400);
    ok('too large', (await a.http('PUT', '/api/me/picture', Buffer.alloc(3_000_000), { 'content-type': 'image/png' })).status === 413);
    ok('remove', (await a.http('DELETE', '/api/me/picture')).body.avatar === null && (await a.http('GET', up.body.avatar)).status === 404);
  }

  section('Matchmaking');
  {
    const [a, b, c] = await people(3, 'IN', 'US', 'JP');
    await search(a, 'exact');
    await search(b, 'cutoff');
    await sleep(150);
    ok('different rules are not paired', !a.room && !b.room);
    await search(c, 'cutoff', 'rollover');
    await Promise.all([b, c].map((p) => p.until(() => p.room, 'an opponent')));
    ok('shared rules are', b.room!.id === c.room!.id && b.room!.rules.variant === 'cutoff' && !a.room);
    ok('each sees the other', b.room!.seats[1]!.card.name === c.name && b.room!.seats[1]!.card.country === 'JP' && c.room!.seats[1]!.card.name === b.name && c.room!.seats[1]!.card.tone === 2);
    ok('nothing private is shared', !JSON.stringify(b.room).includes('@') && !JSON.stringify(b.room).includes('uid'));
    ok('searching during a match is refused', error(await search(b)) === 'busy');
    const t = Date.now();
    await b.send('ready', { on: true });
    ok('one ready player waits', c.room!.phase === 'starting');
    await c.send('ready', { on: true });
    await inPlay(b, c);
    ok('both ready starts early', Date.now() - t < 480 + 14 * lag, Date.now() - t);
    ok('exactly one moves first', b.myTurn !== c.myTurn);
    ok('cancel', (await a.send('stop')).ok);
    const [d] = await people(1);
    await search(d, 'exact');
    await sleep(150);
    ok('a cancelled player is not paired', !a.room && !d.room);
    await d.send('stop');
    await Promise.all([search(d), search(d), search(d)]);
    await sleep(120 + 4 * lag);
    ok('nobody is paired with themselves', !d.room);
    await search(a);
    await a.until(() => a.room, 'an opponent');
    await a.send('leave');
    await d.until(() => !d.room, 'the pairing to fall through');
    ok('backing out before the start frees the other', d.why === 'fell_through' && a.why === 'left');
    for (const p of [a, b, c, d]) p.socket.disconnect();
  }
  {
    const crowd = await people(10);
    await Promise.all(crowd.map((p) => search(p)));
    await Promise.all(crowd.map((p) => p.until(() => p.room, 'an opponent')));
    const rooms = new Map<string, number>();
    crowd.forEach((p) => rooms.set(p.room!.id, (rooms.get(p.room!.id) ?? 0) + 1));
    ok('ten people at once make five pairs', rooms.size === 5 && [...rooms.values()].every((n) => n === 2), [...rooms]);
    crowd.forEach((p) => p.socket.disconnect());
  }

  section('Playing');
  {
    const [a, b] = await people(2);
    const [spy] = await people(1);
    const rounds = lag > 50 ? 4 : 12;
    const reasons: Record<string, number> = {};
    let passes = 0;
    for (const variant of ['rollover', 'cutoff', 'exact'] as const) {
      await a.send('create', { rules: { variant, sacrifice: variant !== 'rollover' }, tone: 0 });
      await b.send('join', { code: a.room!.code!, tone: 4 });
      await b.send('ready', { on: true });
      await a.send('begin');
      for (let i = 0; i < rounds; i++) {
        await inPlay(a, b);
        const { over, fits } = await playOut(a, b, { variant, sacrifice: variant !== 'rollover' });
        reasons[over.reason] = (reasons[over.reason] ?? 0) + 1;
        passes += a.room!.game!.log.filter((e) => !e.m).length;
        if (!fits) ok(`${variant} ends correctly`, false, over);
        if (!same(over.winner, b.room!.game!.over!.winner === null ? null : other(b.room!.game!.over!.winner))) ok('both agree who won', false);
        const id = a.room!.game!.id;
        await Promise.all([a.send('again'), b.send('again')]);
        await Promise.all([a, b].map((p) => p.until(() => p.room!.game!.id !== id, 'the rematch')));
      }
      await a.send('leave');
      await b.send('leave');
      ok(`${variant}: ${rounds} matches in step with the rules`, true);
    }
    console.log(`    endings ${JSON.stringify(reasons)}, passed turns ${passes}`);

    await matched(a, b);
    const [p, q] = a.myTurn ? [a, b] : [b, a];
    const tap: Move = { kind: 'attack', from: 0, to: 1 };
    ok('not your turn', error(await q.move(tap)) === 'not_your_turn');
    ok('illegal split', error(await p.move({ kind: 'split', left: 1, right: 1 })) === 'illegal');
    ok('made-up fingers', error(await p.move({ kind: 'split', left: 4, right: 4 })) === 'illegal' && error(await p.move({ kind: 'split', left: 9, right: 0 })) === 'bad_request');
    ok('extra fields', error(await p.send('move', { game: p.room!.game!.id, seq: 0, move: tap, board: { hands: [[4, 4], [0, 1]] } })) === 'bad_request');
    ok('nonsense', error(await p.send('move', { hello: 1 })) === 'bad_request');
    ok('skipping ahead', error(await p.move(tap, 5)) === 'out_of_step');
    ok('wrong match', error(await p.move(tap, 0, crypto.randomUUID())) === 'not_playing');
    ok('an outsider cannot touch the match', error(await spy.send('move', { game: p.room!.game!.id, seq: 0, move: tap })) === 'no_room');
    ok('board is untouched', same(p.board.hands, [[1, 1], [1, 1]]) && p.room!.game!.log.length === 0);
    // the same tap five times, plus a different one, all in flight together
    const replies = await Promise.all([p.move(tap), p.move(tap), p.move(tap), p.move(tap), p.move(tap), p.move({ kind: 'attack', from: 1, to: 0 })]);
    await q.until(() => q.room!.game!.log.length === 1, 'one move');
    await sleep(60 + 4 * lag);
    ok('only one of six simultaneous moves counts', p.room!.game!.log.length === 1 && same(p.board.hands, [[1, 1], [1, 2]]), p.room!.game!.log);
    ok('repeats are harmless, the odd one out is refused', replies.slice(0, 5).every((r) => r.ok) && error(replies[5]) === 'too_late', replies);
    ok('two turns in a row', error(await p.move(tap)) === 'not_your_turn');
    await q.send('aim', { side: 1 });
    await p.until(() => p.heard.includes('aim 1'), 'to see the hand');
    ok('opponent sees which hand is picked up', !q.heard.includes('aim 1'));
    await p.send('aim', { side: 0 });
    await sleep(50 + 4 * lag);
    ok('but only from the player to move', !q.heard.includes('aim 0'));

    ok('quick chat', (await p.send('say', { word: 'nice' })).ok && (await q.until(() => q.heard.includes('nice'), 'chat')));
    ok('unknown quick message', error(await p.send('say', { word: 'nonsense' })) === 'bad_request');
    ok('typed message', (await p.send('say', { text: '  Gut   gespielt! 👏 ' })).ok && (await q.until(() => q.heard.includes('Gut gespielt! 👏'), 'the message')));
    const rude = await p.send('say', { text: 'what the f.u.c.k <b>man</b>' });
    ok('swearing is starred out for both', rude.ok && !/f\.u\.c\.k/.test((rude.data as { text: string }).text) && (await q.until(() => q.heard.includes((rude.data as { text: string }).text), 'the cleaned message')), rude);
    ok('links are refused', error(await p.send('say', { text: 'free coins at bit.example.com' })) === 'no_links' && ['http://x', 'mail me: a@b.de', 'WWW.SITE', 'join t.me/x'].every((t) => cleanChat(t) === null) && ['nice. come on', 'e.g. this', '3.5 points'].every((t) => cleanChat(t) === t));
    ok('invisible characters go', cleanChat('a\u202eb\u200b\nc') === 'ab c' && cleanChat('👨‍👩‍👧') === '👨‍👩‍👧');
    ok('too long', error(await p.send('say', { text: 'x'.repeat(121) })) === 'bad_request');
    const spam = await Promise.all(Array.from({ length: 6 }, () => p.send('say', { word: 'fire' })));
    ok('spam is stopped', spam.filter((r) => r.ok).length < 4 && error(spam[5]) === 'slow_down', spam);
    ok('report', (await q.send('report', { reason: 'chat' })).ok);
    const [evidence] = await servers[0].db.query('select chat from reports r join users u on u.id = r.reporter_id where u.username = $1', [q.name]);
    ok('comes with what was really typed', evidence.chat.some((l: { text: string }) => l.text.includes('f.u.c.k')), evidence);

    [a, b, spy].forEach((x) => x.socket.disconnect());
  }

  section('Lost connections');
  {
    const [a, b] = await people(2);
    await matched(a, b);
    const [p, q] = a.myTurn ? [a, b] : [b, a];
    const tap: Move = { kind: 'attack', from: 0, to: 1 };
    await p.move(tap);
    await q.until(() => q.room!.game!.log.length === 1, 'the first move');
    await q.send('sync', { rtt: 420 });
    await p.until(() => p.room!.seats[1]!.rtt === 420, 'the opponent’s ping');
    ok('connection quality is shared', true);
    q.socket.disconnect();
    await p.until(() => p.room!.seats[1]!.online === false, 'the disconnection');
    ok('opponent is told, clock stops', p.room!.game!.deadline === null && p.room!.seats[1]!.backBy! > Date.now());
    ok('waiting player cannot move meanwhile', error(await p.move(tap)) === 'not_your_turn');
    await sleep(400);
    await q.connect();
    ok('match is still there', q.hello!.room?.id === p.room!.id && same(mirror(q.board), p.board) && q.room!.game!.log.length === 1);
    await p.until(() => p.room!.seats[1]!.online, 'the return');
    ok('clock runs again', p.room!.game!.deadline! > Date.now());
    ok('play goes on', (await q.move(pickFrom(legalMoves(q.board, q.room!.rules)))).ok);
    await p.until(() => p.myTurn, 'the move');
    // a second window takes over without the opponent noticing
    const window2 = Object.assign(Object.create(Person.prototype), q, { heard: [] }) as Person;
    await window2.connect();
    await q.until(() => q.heard.includes('replaced') && !q.socket.connected, 'to be replaced');
    await sleep(80 + 4 * lag);
    ok('a newer window takes over', window2.room?.id === p.room!.id && p.room!.seats[1]!.online);
    window2.socket.disconnect();
    await p.until(() => p.room!.phase === 'over', 'the win', 4000 + 20 * lag);
    ok('gone too long loses', p.room!.game!.over!.reason === 'abandoned' && p.room!.game!.over!.winner === 0, p.room!.game!.over);
    await p.until(() => p.room!.game!.over!.ranked !== null, 'the result to be saved');
    ok('nobody earns rating from a match that was cut short', p.room!.game!.over!.ranked && p.room!.game!.over!.change === 0, p.room!.game!.over);
    await window2.connect();
    ok('coming back late shows the result', window2.room?.game?.over?.winner === 1);
    ok('and walking out cost rating', window2.room!.game!.over!.change === -20 && window2.room!.seats[0].card.rating === 980, window2.room!.game!.over);
    await window2.send('leave');
    await p.send('leave');
    window2.socket.disconnect();

    section('Clock');
    const [c, d] = await people(2);
    await matched(c, d, 'cutoff');
    const slow = c.myTurn ? c : d;
    const quick = slow === c ? d : c;
    let autos = 0;
    while (slow.room!.phase === 'playing') {
      await sleep(10);
      if (quick.myTurn && slow.room!.phase === 'playing') await quick.move(legalMoves(quick.board, quick.room!.rules).at(-1)!);
      autos = slow.room!.game!.log.filter((e) => e.auto).length;
      if (slow.room!.game!.log.length > 12) break;
    }
    ok('the clock moves for you twice, then you lose', (autos === 2 && slow.room!.game!.over?.reason === 'timeout' && slow.room!.game!.over.winner === 1) || slow.room!.game!.over?.reason === 'knockout', [autos, slow.room!.game!.over]);
    [a, b, c, d].forEach((x) => x.socket.disconnect());
  }

  section('Friend rooms');
  {
    const [a, b, c, d] = await people(4, 'BR', 'AU');
    const rules: Rules = { variant: 'exact', sacrifice: false };
    await a.send('create', { rules, tone: 0 });
    const code = a.room!.code!;
    ok('six-digit code', /^\d{6}$/.test(code));
    ok('wrong code', error(await b.send('join', { code: code === '000000' ? '000001' : '000000', tone: 0 })) === 'no_room');
    const rush = await Promise.all([b, c, d].map((p) => p.send('join', { code, tone: 0 })));
    ok('three friends rush in, one gets the seat', rush.filter((r) => r.ok).length === 1 && rush.filter((r) => error(r) === 'full').length === 2, rush);
    const guest = [b, c, d].find((p) => p.room)!;
    const outside = [b, c, d].filter((p) => p !== guest);
    await a.until(() => a.room!.seats[1], 'the friend');
    ok('host sees who came', a.room!.seats[1]!.card.name === guest.name && a.room!.host === 0 && guest.room!.host === 1);
    ok('guest cannot start or change rules', error(await guest.send('begin')) === 'not_host' && error(await guest.send('rules', { rules })) === 'not_host');
    ok('host waits for ready', error(await a.send('begin')) === 'not_ready');
    await guest.send('ready', { on: true });
    await a.send('rules', { rules: { variant: 'cutoff', sacrifice: true } });
    await guest.until(() => guest.room!.rules.variant === 'cutoff', 'new rules');
    ok('new rules need a new yes', !guest.room!.seats[0].ready && error(await a.send('begin')) === 'not_ready');
    await a.send('kick');
    await guest.until(() => !guest.room, 'to be removed');
    ok('host can remove a stranger', guest.why === 'removed' && error(await guest.send('join', { code, tone: 0 })) === 'removed');
    const [g2] = outside;
    ok('the seat is free again', (await g2.send('join', { code, tone: 0 })).ok);
    ok('in one room at a time', error(await g2.send('create', { rules, tone: 0 })) === 'busy');
    await a.send('leave');
    await g2.until(() => g2.room!.host === 0, 'to become host');
    ok('when the host leaves the friend keeps the room', g2.room!.code === code && g2.room!.seats[1] === null);
    ok('host can come back', (await a.send('join', { code, tone: 0 })).ok);
    await a.send('ready', { on: true });
    await g2.send('begin');
    await inPlay(a, g2);
    ok('nobody walks in on a match', error(await outside[1].send('join', { code, tone: 0 })) === 'started');
    await a.send('resign');
    await g2.until(() => g2.room!.phase === 'over', 'the win');
    ok('resigning', g2.room!.game!.over!.reason === 'resigned' && g2.room!.game!.over!.winner === 0 && g2.room!.series[0] === 1);
    await g2.until(() => g2.room!.game!.over!.ranked !== null, 'the result to be saved');
    ok('friend matches are not ranked', g2.room!.game!.over!.ranked === false);
    await g2.send('again');
    await a.until(() => a.room!.game!.again[1], 'the rematch offer');
    ok('rematch waits for both', a.room!.phase === 'over');
    await g2.send('lobby');
    await a.until(() => a.room!.phase === 'lobby', 'the waiting room');
    ok('host can take both back to the waiting room', a.room!.game === null && a.room!.seats[1]!.card.wins === 1);
    a.socket.disconnect();
    await g2.until(() => g2.room!.seats[1] === null, 'the empty seat');
    ok('a friend who vanishes gives up the seat', true);
    let tries = '';
    for (let i = 0; i < 14; i++) tries = error(await outside[1].send('join', { code: String(i).padStart(6, '0'), tone: 0 }));
    ok('guessing codes is stopped', tries === 'slow_down', tries);
    [b, c, d].forEach((p) => p.socket.disconnect());
  }

  section('Friends');
  {
    const [a, b, c] = await people(3, 'IN', 'GB', 'IN');
    const list = async (p: Person) => (await p.http('GET', '/api/friends')).body;
    const names = (cards: PlayerCard[]) => cards.map((x) => x.name);
    const found = (await a.http('GET', `/api/players?q=${b.name.slice(0, -2).toUpperCase()}`)).body.players;
    ok('finding a player', names(found).includes(b.name) && !JSON.stringify(found).includes('@'), found);
    ok('an underscore is only an underscore', (await a.http('GET', '/api/players?q=__')).body.players.length === 0);
    ok('nobody by that name', (await a.http('POST', '/api/friends', { username: 'nobody_here' })).status === 404);
    ok('not yourself', (await a.http('POST', '/api/friends', { username: a.name })).status === 400);
    const asked = await a.http('POST', '/api/friends', { username: b.name.toUpperCase() });
    ok('asking', asked.body.result === 'asked' && names(asked.body.outgoing).includes(b.name), asked.body);
    await b.until(() => b.heard.includes('friends changed'), 'the request');
    ok('the other one hears of it', names((await list(b)).incoming).includes(a.name));
    ok('asking twice', (await a.http('POST', '/api/friends', { username: b.name })).body.error === 'waiting');
    const id = async (p: Person) => (await p.http('GET', '/api/me')).body.user.id as string;
    ok('you cannot accept for them', (await a.http('POST', `/api/friends/${await id(b)}/accept`)).body.friends.length === 0);
    const yes = await b.http('POST', `/api/friends/${await id(a)}/accept`);
    ok('accepting', yes.body.friends[0]?.card.name === a.name && yes.body.friends[0].online && yes.body.incoming.length === 0, yes.body);
    ok('both have each other', (await list(a)).friends[0].card.name === b.name && (await a.http('POST', '/api/friends', { username: b.name })).body.error === 'already');
    await c.http('POST', '/api/friends', { username: a.name });
    ok('asking somebody who already asked settles it', (await a.http('POST', '/api/friends', { username: c.name })).body.result === 'accepted' && (await list(c)).friends.length === 1);
    ok('ending it', (await c.http('DELETE', `/api/friends/${await id(a)}`)).body.friends.length === 0 && (await list(a)).friends.length === 1);
    await c.http('PATCH', '/api/me', { openRequests: false });
    ok('requests can be switched off', (await a.http('POST', '/api/friends', { username: c.name })).status === 403);
    const crossed = await people(2);
    const both = await Promise.all([crossed[0].http('POST', '/api/friends', { username: crossed[1].name }), crossed[1].http('POST', '/api/friends', { username: crossed[0].name })]);
    ok('two people asking at once become friends or one waits, never two requests', both.every((r) => r.status === 200) && (await servers[0].db.query('select 1 from friends f join users u on u.id in (f.sender_id, f.receiver_id) where u.username = $1', [crossed[0].name])).length === 1, both.map((r) => r.body));
    crossed.forEach((p) => p.socket.disconnect());

    await a.send('create', { rules: { variant: 'cutoff', sacrifice: true }, tone: 0 });
    ok('strangers cannot be invited', error(await a.send('invite', { player: await id(c) })) === 'not_friends');
    ok('inviting a friend', (await a.send('invite', { player: await id(b) })).ok && (await b.until(() => b.invited, 'the invitation')));
    ok('says who and where', b.invited!.from.name === a.name && b.invited!.code === a.room!.code && b.invited!.rules.variant === 'cutoff');
    await b.send('join', { code: b.invited!.code, tone: 0 });
    await a.send('kick');
    await b.until(() => !b.room, 'to be removed');
    b.invited = null;
    await a.send('invite', { player: await id(b) });
    await b.until(() => b.invited, 'the second invitation');
    ok('somebody asked back is welcome again', (await b.send('join', { code: b.invited!.code, tone: 0 })).ok);
    ok('a full room invites nobody', error(await a.send('invite', { player: await id(b) })) === 'full');
    await b.send('leave');
    b.socket.disconnect();
    await sleep(150 + 8 * lag);
    ok('nor somebody who is offline', error(await a.send('invite', { player: await id(b) })) === 'friend_offline');
    ok('friends show who is online', !(await list(a)).friends[0].online);
    [a, c].forEach((p) => p.socket.disconnect());
  }

  section('Results and leaderboard');
  {
    const [a, b] = await people(2, 'KE', 'NO');
    const reasons: boolean[] = [];
    for (let i = 0; i < 6; i++) {
      if (i === 0) await matched(a, b);
      else {
        const id = a.room!.game!.id;
        await Promise.all([a.send('again'), b.send('again')]);
        await Promise.all([a, b].map((p) => p.until(() => p.room!.game!.id !== id, 'the rematch')));
      }
      const opener = a.myTurn;
      reasons.push(opener);
      for (let n = 0; n < 2; n++) {
        const p = a.myTurn ? a : b;
        await p.move(legalMoves(p.board, p.room!.rules)[0]);
        await Promise.all([a, b].map((x) => x.until(() => x.room!.game!.log.length > n, 'a move')));
      }
      await (i === 2 ? a : b).send('resign'); // a wins all but the third
      await Promise.all([a, b].map((p) => p.until(() => typeof p.room?.game?.over?.ranked === 'boolean', 'the result to be saved')));
      if (i === 1) ok('winning streak', a.room!.game!.over!.streak === 2 && b.room!.game!.over!.streak === 0, a.room!.game!.over);
      if (i === 5) ok('the sixth match of the day between two people does not count', a.room!.game!.over!.ranked === false);
      else if (!a.room!.game!.over!.ranked) ok('ranked', false, i);
    }
    ok('players take turns to open', reasons.every((r, i) => i === 0 || r !== reasons[i - 1]), reasons);
    const mine = (await a.http('GET', '/api/me')).body.user;
    ok('totals include every match', mine.wins === 5 && mine.losses === 1, mine);
    ok('ranked totals stop at five', mine.ranked.wins === 4 && mine.ranked.losses === 1 && mine.ranked.best === 2 && mine.ranked.streak === 2, mine.ranked);
    // equal players win and lose twenty at first; the winner of four out of five ends up ahead by what the other lost
    const theirs = (await b.http('GET', '/api/me')).body.user;
    ok('rating goes to the winner', ratingChange(1000, 1000, 1, 0) === 20 && ratingChange(1000, 1400, 1, 50) === 18 && ratingChange(1400, 1000, 1, 50) === 2 && ratingChange(110, 900, 0, 0) === 0 && ratingChange(1000, 1000, 0.5, 0) === 0);
    ok('what one gains the other loses', mine.rating > 1030 && mine.rating + theirs.rating === 2000, [mine.rating, theirs.rating]);
    ok('level follows from matches', levelOf({ wins: 0, losses: 0, draws: 0 }) === 1 && levelOf({ wins: 1, losses: 0, draws: 0 }) === 2 && levelOf({ wins: 3, losses: 0, draws: 0 }) === 3 && levelOf(mine) === 3, levelOf(mine));
    const past = (await a.http('GET', '/api/me/history')).body.matches;
    ok('match history', past.length === 6 && past[0].opponent.name === b.name && past[0].opponent.online && past[0].reason === 'resigned' && past[0].change === 0 && past[5].change === 20 && past.filter((m: { result: string }) => m.result === 'win').length === 5, past[0]);
    const next = (await a.http('GET', `/api/me/history?before=${past[2].endedAt}`)).body.matches;
    ok('older matches page by page', next.length === 3 && next[0].id === past[3].id);
    ok('history is private', (await new Person('x').http('GET', '/api/me/history')).status === 401);
    for (const period of ['week', 'month', 'all']) {
      const world = (await a.http('GET', `/api/leaderboard?period=${period}`)).body;
      const kenya = (await b.http('GET', `/api/leaderboard?period=${period}&country=KE`)).body;
      const row = world.rows.find((r: { name: string }) => r.name === a.name);
      ok(`${period}: numbers`, row?.wins === 4 && row.losses === 1 && row.best === 2 && row.country === 'KE' && row.online && world.me?.name === a.name, row);
      const by = period === 'all' ? 'rating' : 'wins';
      ok(`${period}: ordered by ${by}`, world.rows.every((r: Record<string, number>, i: number) => r.rank === i + 1 && (i === 0 || r[by] <= world.rows[i - 1][by])));
      ok(`${period}: rating`, row?.rating === mine.rating);
      ok(`${period}: by country`, kenya.rows.length === 1 && kenya.rows[0].rank === 1 && kenya.me === null, kenya);
    }
    ok('friends only, before there are any', (await a.http('GET', '/api/leaderboard?period=all&friends=1')).body.rows.length === 1);
    await a.http('POST', '/api/friends', { username: b.name });
    await b.http('POST', '/api/friends', { username: a.name });
    // last month's matches must not show up this week
    const db = servers[0].db;
    await db.query(`insert into player_days select id, current_date - 40, 500, 0, 0 from users where username = $1`, [b.name]);
    await db.query(`update users set ranked_wins = ranked_wins + 500, rating = 2400 where username = $1`, [b.name]);
    await sleep(5100);
    const week = (await b.http('GET', '/api/leaderboard?period=week')).body;
    const all = (await b.http('GET', '/api/leaderboard?period=all')).body;
    ok('periods are kept apart', week.me.wins === 1 && all.me.wins === 501 && all.me.rank === 1, [week.me, all.me]);
    const circle = (await a.http('GET', '/api/leaderboard?period=all&friends=1')).body;
    ok('friends only', circle.rows.length === 2 && circle.rows[0].name === b.name && circle.rows[1].name === a.name && circle.me.rank === 2 && (await new Person('y').http('GET', '/api/leaderboard?friends=1')).status === 401, circle);
    const [{ n }] = await db.query<{ n: number }>('select count(*)::int as n from matches m where (select count(*) from match_players p where p.match_id = m.id) <> 2');
    ok('every match has two results', n === 0);
    const status = (await a.http('GET', '/api/status')).body;
    ok('online counter', status.online >= 2 && status.googleClientId === CLIENT_ID, status);
    a.socket.disconnect();
    b.socket.disconnect();
    await sleep(shared ? 1500 : 300 + 14 * lag);
    ok('and it goes down again', (await a.http('GET', '/api/status')).body.online === 0, (await a.http('GET', '/api/status')).body);
  }

  section('Flooding');
  {
    const strict = await start({ ...base, databaseUrl: 'embedded:', redisUrl: '', flood: { burst: 40, perSecond: 15 } });
    servers.push(strict);
    const p = await (await new Person('Flood', servers.length - 1).signUp()).connect();
    const replies = await Promise.all(Array.from({ length: 200 }, () => p.send('view')));
    ok('a flood of messages is cut off', replies.filter((r) => r.ok).length < 50 && replies.filter((r) => error(r) === 'slow_down').length > 140);
    p.socket.disconnect();
    await servers.pop()!.stop();
  }

  if (shared) {
    section('A server stops mid-match');
    const [a, b] = await people(2);
    await matched(a, b);
    const p = a.myTurn ? a : b;
    await p.move(legalMoves(p.board, p.room!.rules)[0]);
    await Promise.all([a, b].map((x) => x.until(() => x.room!.game!.log.length === 1, 'a move')));
    const gone = a.url.endsWith(String(servers[0].port)) ? 0 : 1;
    await servers[gone].stop();
    await a.until(() => !a.socket.connected, 'the server to stop');
    servers.splice(gone, 1);
    const again = Object.assign(Object.create(Person.prototype), a, { url: `http://127.0.0.1:${servers[0].port}` }) as Person;
    await again.connect();
    ok('the match goes on through another server', again.room?.game?.log.length === 1 && same(mirror(again.board), b.board));
    const { fits } = await playOut(again, b, again.room!.rules);
    ok('and can be finished', fits);
    again.socket.disconnect();
    b.socket.disconnect();

    section('Moving between servers');
    {
      const late = await start(base);
      servers.push(late);
      const [home, away] = [new Person('Hop', 0), new Person('Mate', 0)];
      await (await home.signUp()).connect();
      await (await away.signUp()).connect();
      await home.send('create', { rules: { variant: 'cutoff', sacrifice: true }, tone: 0 });
      await home.send('ready', { on: true });
      // the same player goes on at another server: leaves that room there and opens a new one
      const hop = Object.assign(Object.create(Person.prototype), home, { url: `http://127.0.0.1:${late.port}`, heard: [] }) as Person;
      await hop.connect();
      await hop.send('leave');
      await hop.send('create', { rules: { variant: 'exact', sacrifice: true }, tone: 0 });
      const code = hop.room!.code!;
      hop.socket.disconnect();
      await sleep(100);
      // and comes back to the first server, which still remembers the old room
      await home.connect();
      ok('the first server learns of the new room', home.room?.code === code, home.room?.code);
      ok('and acts on that one', (await home.send('rules', { rules: { variant: 'rollover', sacrifice: true } })).ok && (await home.until(() => home.room?.rules.variant === 'rollover', 'the new rules')));
      await away.send('join', { code, tone: 0 });
      await home.until(() => home.room!.seats[1], 'the friend');
      ok('with its friend in it', home.room!.seats[1]!.card.name === away.name);
      [home, away].forEach((x) => x.socket.disconnect());
      await sleep(150);
      await servers.pop()!.stop();
    }

    section('A server crashes mid-match');
    const spare = await start(base);
    servers.push(spare);
    const [c, d] = [new Person('Crash', servers.length - 1), new Person('Stays', 0)];
    await (await c.signUp()).connect();
    await (await d.signUp()).connect();
    await matched(c, d);
    const quiet = c.myTurn ? c : d;
    // the timers of this match vanish on both, as they would with a killed process: only the stored deadline is left
    spare.rooms.close();
    const alarms = Reflect.get(servers[0].rooms, 'alarms') as Map<string, NodeJS.Timeout>;
    alarms.forEach((t) => clearTimeout(t));
    alarms.clear();
    await quiet.until(() => quiet.room!.game!.log.some((e) => e.auto), 'the clock to be picked up', 9000 + 30 * lag);
    ok('the server that is left picks up the clock', true);
    c.socket.disconnect();
    d.socket.disconnect();
  }
} catch (e) {
  failed++;
  console.log('  FAIL', e);
}

const left = servers.at(-1)!.live;
if (left instanceof RedisLive) await left.wipe();
await Promise.all(servers.map((s) => s.stop()));
keyServer.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
