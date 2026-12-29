import type { IncomingMessage } from 'node:http';
import type { Server, Socket } from 'socket.io';
import { z } from 'zod';
import { CHAT_LENGTH, CODE_LENGTH, EMOTES, LINES, REPORT_REASONS, VARIANT_BITS, type Hello, type Reply, type ReportReason, type Word } from '../src/online/protocol';
import { accountBySession, guestBySession } from './accounts';
import { readCookie } from './auth';
import type { Config } from './config';
import type { Db } from './db';
import type { Live } from './live/types';
import { Refusal } from './room';
import { channel, type Rooms } from './rooms';

const Side = z.literal([0, 1]);
const Fingers = z.int().min(0).max(4);
const Variant = z.enum(['rollover', 'cutoff', 'exact']);
const Rules = z.strictObject({ variant: Variant, sacrifice: z.boolean() });
const Tone = z.int().min(0).max(4);
const Nothing = z.strictObject({});
const Move = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('attack'), from: Side, to: Side }),
  z.strictObject({ kind: z.literal('split'), left: Fingers, right: Fingers }),
]);
const Message = z.union([
  z.strictObject({ word: z.enum([...Object.keys(LINES), ...Object.keys(EMOTES)] as [Word, ...Word[]]) }),
  z.strictObject({ text: z.string().trim().min(1).max(CHAT_LENGTH) }),
]);

/**
 * Where a request comes from: a page of ours, a page listed in CLIENT_URL, or somebody else's.
 * Strangers are turned away, or their pages could act with a visitor's login.
 */
export function visitor(req: IncomingMessage, clients: string[]): 'own' | 'client' | 'stranger' {
  const { origin, host } = req.headers;
  if (!origin) return 'own'; // not a page on another site
  if (clients.includes(origin)) return 'client';
  const seen = String(req.headers['x-forwarded-host'] ?? host).split(',')[0].trim();
  try {
    return new URL(origin).host === seen ? 'own' : 'stranger';
  } catch {
    return 'stranger';
  }
}

interface Deps {
  db: Db;
  live: Live;
  rooms: Rooms;
  config: Pick<Config, 'flood' | 'pace'>;
}

export function listen(io: Server, { db, live, rooms, config: { flood, pace } }: Deps) {
  const busy = new Set<Promise<unknown>>();
  let online = { n: 0, at: 0 };
  /** Asked for all the time, so the store only hears of it when somebody comes or goes here, or after a while. */
  const countOnline = async () => {
    const now = Date.now();
    if (now - online.at > pace.beat) {
      const at = (online.at = now);
      const n = await live.countOnline(now);
      if (online.at === at) online.n = n;
    }
    return online.n;
  };

  io.use(async (socket, next) => {
    try {
      const { token } = socket.handshake.auth as { token?: unknown };
      const session = typeof token === 'string' ? token : readCookie(socket.handshake.headers.cookie);
      const account = await accountBySession(db, session);
      if (account) socket.data.uid = account.id;
      else {
        const guest = await guestBySession(db, session);
        if (!guest) return next(new Error('login'));
        socket.data.uid = guest.uid;
      }
      next();
    } catch (e) {
      console.error('Handshake:', e);
      next(new Error('broken'));
    }
  });

  io.on('connection', (socket: Socket) => {
    const uid: number = socket.data.uid;

    // handlers are attached right away and wait for this, so nothing sent early gets lost
    const arrived = (async () => {
      await live.arrive(uid, socket.id, Date.now());
      await socket.join(channel(uid));
      // one table per player: the newest window wins
      const older = io.in(channel(uid)).except(socket.id);
      older.emit('replaced');
      older.disconnectSockets(true);
      online.at = 0;
      const [room, n] = await Promise.all([rooms.presence(uid), countOnline()]);
      socket.emit('hello', { now: Date.now(), online: n, room } satisfies Hello);
    })();
    arrived.catch((e) => {
      console.error('Arrival:', e);
      socket.disconnect(true);
    });

    let tokens = flood.burst;
    let filled = Date.now();
    const allowed = () => {
      const now = Date.now();
      tokens = Math.min(flood.burst, tokens + ((now - filled) / 1000) * flood.perSecond);
      filled = now;
      if (tokens < 1) return false;
      tokens--;
      return true;
    };

    const on = <T>(event: string, shape: z.ZodType<T>, run: (data: T) => unknown) =>
      socket.on(event, async (data: unknown, ack: unknown) => {
        const reply = (r: Reply) => void (typeof ack === 'function' && ack(r));
        if (!allowed()) return reply({ ok: false, error: 'slow_down' });
        const parsed = shape.safeParse(data);
        if (!parsed.success) return reply({ ok: false, error: 'bad_request' });
        try {
          await arrived;
          reply({ ok: true, data: (await run(parsed.data)) ?? null });
        } catch (e) {
          if (!(e instanceof Refusal)) console.error(`${event}:`, e);
          reply({ ok: false, error: e instanceof Refusal ? e.code : 'broken' });
        }
      });

    on('sync', z.strictObject({ rtt: z.number().min(0).max(60_000).nullable() }), async ({ rtt }) => {
      const known: number | undefined = socket.data.rtt;
      if (rtt !== null && (known === undefined || Math.abs(rtt - known) > Math.max(40, known * 0.5))) {
        socket.data.rtt = rtt;
        void rooms.rtt(uid, rtt);
      }
      return { now: Date.now(), online: await countOnline() };
    });

    on('search', z.strictObject({ variants: z.array(Variant).min(1).max(3), tone: Tone }), ({ variants, tone }) =>
      rooms.search(uid, variants.reduce((m, v) => m | VARIANT_BITS[v], 0), tone),
    );
    on('stop', Nothing, () => rooms.stopSearch(uid));
    on('create', z.strictObject({ rules: Rules, tone: Tone }), ({ rules, tone }) => rooms.create(uid, rules, tone));
    on('join', z.strictObject({ code: z.string().regex(new RegExp(`^\\d{${CODE_LENGTH}}$`)), tone: Tone }), ({ code, tone }) => rooms.join(uid, code, tone));
    on('invite', z.strictObject({ player: z.string().max(20) }), ({ player }) => rooms.invite(uid, player));
    on('rules', z.strictObject({ rules: Rules }), ({ rules }) => rooms.setRules(uid, rules));
    on('ready', z.strictObject({ on: z.boolean() }), (d) => rooms.ready(uid, d.on));
    on('begin', Nothing, () => rooms.begin(uid));
    on('kick', Nothing, () => rooms.kick(uid));
    on('move', z.strictObject({ game: z.uuid(), seq: z.int().min(0).max(1000), move: Move }), (d) => rooms.move(uid, d.game, d.seq, d.move));
    on('resign', Nothing, () => rooms.resign(uid));
    on('again', Nothing, () => rooms.again(uid));
    on('lobby', Nothing, () => rooms.backToLobby(uid));
    on('leave', Nothing, () => rooms.leave(uid));
    on('view', Nothing, () => rooms.view(uid));
    on('aim', z.strictObject({ side: Side.nullable() }), ({ side }) => rooms.aim(uid, side));
    on('say', Message, (message) => rooms.say(uid, message));
    on('report', z.strictObject({ reason: z.enum(Object.keys(REPORT_REASONS) as [ReportReason, ...ReportReason[]]) }), ({ reason }) => rooms.report(uid, reason));

    socket.on('disconnect', () => {
      const work = arrived
        .catch(() => {})
        .then(async () => {
          if (!(await live.depart(uid, socket.id))) return; // a newer window has taken over
          online.at = 0;
          await live.dequeue(uid);
          await rooms.presence(uid);
        })
        .catch((e) => console.error('Departure:', e))
        .finally(() => busy.delete(work));
      busy.add(work);
    });
  });

  const here = () => [...io.of('/').sockets.values()].map((s) => s.data.uid as number);
  return {
    countOnline,
    /** Whether anybody is connected to this server. Without players it leaves the store alone. */
    anybody: () => io.of('/').sockets.size > 0,
    beat: () => live.beat([...new Set(here())], Date.now()),
    /** Resolves once every departure has been dealt with. */
    settled: () => Promise.allSettled(busy),
  };
}
