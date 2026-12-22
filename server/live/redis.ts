import { createAdapter } from '@socket.io/redis-adapter';
import { createClient } from 'redis';
import type { Room } from '../room';
import { HEARTBEAT_LIMIT, type Live, type Ticket } from './types';

const TTL = 3 * 3600_000;
/** Expiry dates are pushed back this often, not with every change. */
const RENEW = 40 * 60_000;

// Redis runs each script on its own, so a check and the write that follows it cannot be separated.
// Upstash bills every call inside a script, which is why they do no more than they must.
const SAVE = `
if tonumber(redis.call('HGET', KEYS[1], 'v') or '0') ~= tonumber(ARGV[1]) then return 0 end
redis.call('HSET', KEYS[1], 'v', ARGV[2], 'room', ARGV[3])
redis.call('ZADD', KEYS[2], ARGV[4], ARGV[5])
if ARGV[6] ~= '0' then
  redis.call('PEXPIRE', KEYS[1], ARGV[6])
  for i = 3, #KEYS do redis.call('PEXPIRE', KEYS[i], ARGV[6]) end
end
return 1`;
const DELETE_IF = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;
const CLAIM_PLAYER = `
local now = redis.call('GET', KEYS[1])
if now and now ~= ARGV[1] and redis.call('EXISTS', ARGV[2] .. now) == 1 then return 0 end
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[3])
return 1`;
const DEPART = `
if redis.call('HGET', KEYS[1], ARGV[1]) ~= ARGV[2] then return 0 end
redis.call('HDEL', KEYS[1], ARGV[1])
redis.call('ZREM', KEYS[2], ARGV[1])
return 1`;
const TIDY = `
local gone = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', ARGV[1], 'LIMIT', 0, 500)
if #gone > 0 then
  redis.call('ZREM', KEYS[2], unpack(gone))
  redis.call('HDEL', KEYS[1], unpack(gone))
end
return #gone`;
const PAIR = `
local now, fresh, avoid = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
local uids = redis.call('ZRANGE', KEYS[1], 0, 199)
if #uids < 2 then return {} end
local raws = redis.call('HMGET', KEYS[2], unpack(uids))
local beats = redis.call('ZMSCORE', KEYS[3], unpack(uids))
local line, stale = {}, {}
for i, uid in ipairs(uids) do
  if raws[i] and beats[i] and tonumber(beats[i]) >= fresh then
    local t = cjson.decode(raws[i])
    t.raw = raws[i]
    line[#line + 1] = t
  else
    stale[#stale + 1] = uid
  end
end
if #stale > 0 then
  redis.call('ZREM', KEYS[1], unpack(stale))
  redis.call('HDEL', KEYS[2], unpack(stale))
end
for i = 1, #line do
  for j = i + 1, #line do
    local a, b = line[i], line[j]
    local met = a.avoid == b.uid or b.avoid == a.uid
    if bit.band(a.mask, b.mask) ~= 0 and not (met and now - b.at < avoid) then
      redis.call('ZREM', KEYS[1], a.uid, b.uid)
      redis.call('HDEL', KEYS[2], a.uid, b.uid)
      return { a.raw, b.raw }
    end
  end
end
return {}`;
const HIT = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return n`;

type Client = ReturnType<typeof createClient>;

/** For any number of servers. Matches in progress survive a restart. */
export class RedisLive implements Live {
  private readonly key: Record<'room' | 'code' | 'in' | 'hit' | 'note' | 'list', (id: string | number) => string>;
  private readonly wake: string;
  private readonly online: string;
  private readonly sockets: string;
  private readonly queue: string;
  private readonly tickets: string;

  private constructor(
    private readonly client: Client,
    private readonly sub: Client,
    private readonly prefix: string,
  ) {
    const k = (kind: string) => (id: string | number) => `${prefix}${kind}:${id}`;
    this.key = { room: k('room'), code: k('code'), in: k('in'), hit: k('hit'), note: k('note'), list: k('list') };
    [this.wake, this.online, this.sockets, this.queue, this.tickets] = ['wake', 'online', 'sockets', 'queue', 'tickets'].map((n) => prefix + n);
  }

  static async open(url: string, prefix: string) {
    // hosted Redis hangs up on silent connections; a ping keeps them open and is not billed
    const client = createClient({ url, RESP: 2, pingInterval: 60_000, socket: { connectTimeout: 8_000 } });
    const sub = client.duplicate();
    let ready = false;
    let trouble = '';
    // without a listener a dropped connection would end the process; the client reconnects by itself
    for (const c of [client, sub]) c.on('error', (e: Error) => (ready ? console.error('Redis:', e.message) : (trouble = e.message)));
    const slow = new Promise<never>((_, fail) => setTimeout(() => fail(new Error(trouble || 'no answer')), 12_000).unref());
    try {
      await Promise.race([Promise.all([client.connect(), sub.connect()]), slow]);
    } catch (e) {
      for (const c of [client, sub]) c.destroy();
      throw new Error(`Could not connect to Redis at ${new URL(url).host}: ${(e as Error).message}. Check the two UPSTASH_ values, or REDIS_URL.`);
    }
    ready = true;
    return new RedisLive(client as Client, sub as Client, prefix);
  }

  /** Lets a message sent on one server reach players connected to another. */
  adapter() {
    return createAdapter(this.client, this.sub, { key: `${this.prefix}io` });
  }

  private run<T>(...args: (string | number)[]) {
    return this.client.sendCommand(args.map(String)) as Promise<unknown> as Promise<T>;
  }
  private script<T>(code: string, keys: string[], ...args: (string | number)[]) {
    return this.run<T>('EVAL', code, keys.length, ...keys, ...args);
  }

  async room(id: string) {
    const raw = await this.run<string | null>('HGET', this.key.room(id), 'room');
    return raw ? (JSON.parse(raw) as Room) : null;
  }
  async save(room: Room, was: number) {
    const now = Date.now();
    const renew = now - room.renewed > RENEW;
    if (renew) room.renewed = now;
    const linked = renew ? [...(room.code ? [this.key.code(room.code)] : []), ...room.seats.flatMap((s) => (s && !s.gone ? [this.key.in(s.uid)] : []))] : [];
    return (await this.script<number>(SAVE, [this.key.room(room.id), this.wake, ...linked], was, room.v, JSON.stringify(room), room.wakeAt, room.id, renew ? TTL : 0)) === 1;
  }
  async drop(room: Room) {
    await Promise.all([
      this.run('DEL', this.key.room(room.id)),
      this.forget(room.id),
      room.code ? this.script(DELETE_IF, [this.key.code(room.code)], room.id) : null,
      ...room.seats.map((s) => s && this.releasePlayer(s.uid, room.id)),
    ]);
  }
  async forget(id: string) {
    await this.run('ZREM', this.wake, id);
  }
  due(now: number) {
    return this.run<string[]>('ZRANGEBYSCORE', this.wake, '-inf', now, 'LIMIT', 0, 200);
  }

  async claimCode(code: string, roomId: string) {
    return (await this.run<string | null>('SET', this.key.code(code), roomId, 'PX', TTL, 'NX')) !== null;
  }
  roomByCode(code: string) {
    return this.run<string | null>('GET', this.key.code(code));
  }

  async claimPlayer(uid: number, roomId: string) {
    return (await this.script<number>(CLAIM_PLAYER, [this.key.in(uid)], roomId, this.key.room(''), TTL)) === 1;
  }
  roomOf(uid: number) {
    return this.run<string | null>('GET', this.key.in(uid));
  }
  async releasePlayer(uid: number, roomId: string) {
    await this.script(DELETE_IF, [this.key.in(uid)], roomId);
  }

  async arrive(uid: number, socketId: string, now: number) {
    await Promise.all([this.run('HSET', this.sockets, uid, socketId), this.run('ZADD', this.online, now, uid)]);
  }
  async beat(uids: number[], now: number) {
    // XX: somebody who has just left is not brought back
    for (let i = 0; i < uids.length; i += 1000) await this.run('ZADD', this.online, 'XX', ...uids.slice(i, i + 1000).flatMap((u) => [now, u]));
  }
  async depart(uid: number, socketId: string) {
    return (await this.script<number>(DEPART, [this.sockets, this.online], uid, socketId)) === 1;
  }
  async isHere(uid: number, now: number) {
    return Number((await this.run<string | null>('ZSCORE', this.online, uid)) ?? 0) >= now - HEARTBEAT_LIMIT;
  }
  countOnline(now: number) {
    return this.run<number>('ZCOUNT', this.online, now - HEARTBEAT_LIMIT, '+inf');
  }
  async whoIsOnline(uids: number[], now: number) {
    if (!uids.length) return new Set<number>();
    const beats = await this.run<(string | null)[]>('ZMSCORE', this.online, ...uids);
    return new Set(uids.filter((_, i) => Number(beats[i] ?? 0) >= now - HEARTBEAT_LIMIT));
  }
  async tidy(now: number) {
    await this.script(TIDY, [this.sockets, this.online], now - HEARTBEAT_LIMIT);
  }

  async enqueue(t: Ticket) {
    await Promise.all([this.run('HSET', this.tickets, t.uid, JSON.stringify(t)), this.run('ZADD', this.queue, t.at, t.uid)]);
  }
  async dequeue(uid: number) {
    await Promise.all([this.run('ZREM', this.queue, uid), this.run('HDEL', this.tickets, uid)]);
  }
  async pair(now: number, avoidMs: number): Promise<[Ticket, Ticket] | null> {
    const pair = await this.script<string[]>(PAIR, [this.queue, this.tickets, this.online], now, now - HEARTBEAT_LIMIT, avoidMs);
    return pair.length ? [JSON.parse(pair[0]), JSON.parse(pair[1])] : null;
  }

  hit(key: string, windowMs: number) {
    return this.script<number>(HIT, [this.key.hit(key)], windowMs);
  }
  async stash(key: string, value: string, ms: number) {
    await this.run('SET', this.key.note(key), value, 'PX', ms);
  }
  peek(key: string) {
    return this.run<string | null>('GET', this.key.note(key));
  }
  take(key: string) {
    return this.run<string | null>('GETDEL', this.key.note(key));
  }
  async append(key: string, line: string, keep: number, ms: number) {
    const k = this.key.list(key);
    await Promise.all([this.run('RPUSH', k, line), this.run('LTRIM', k, -keep, -1), this.run('PEXPIRE', k, ms)]);
  }
  list(key: string) {
    return this.run<string[]>('LRANGE', this.key.list(key), 0, -1);
  }

  /** Removes every key of this game. Only the tests use it, with a prefix of their own. */
  async wipe() {
    for (let cursor = '0', first = true; first || cursor !== '0'; first = false) {
      const [next, keys] = await this.run<[string, string[]]>('SCAN', cursor, 'MATCH', `${this.prefix}*`, 'COUNT', 500);
      if (keys.length) await this.run('DEL', ...keys);
      cursor = next;
    }
  }
  async close() {
    await Promise.allSettled([this.client.close(), this.sub.close()]);
  }
}
