import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { Server } from 'socket.io';
import { cleanExpiredGuests, forgetOldSessions } from './accounts';
import type { Config } from './config';
import { openDb } from './db';
import { api } from './http';
import { MemoryLive } from './live/memory';
import { RedisLive } from './live/redis';
import { Rooms } from './rooms';
import { listen, visitor } from './sockets';
import { serveClient } from './web';

export async function start(config: Config) {
  const db = await openDb(config.databaseUrl, config.databasePool);
  const live = config.redisUrl ? await RedisLive.open(config.redisUrl, config.redisPrefix) : new MemoryLive();

  const app = express().disable('x-powered-by').set('trust proxy', config.proxied);
  const http = createServer(app);
  http.keepAliveTimeout = 75_000; // longer than any load balancer keeps an idle connection

  const io = new Server(http, {
    serveClient: false,
    transports: ['websocket', 'polling'],
    // a phone that loses signal says nothing; this notices within about ten seconds
    pingInterval: 5_000,
    pingTimeout: 5_000,
    maxHttpBufferSize: 10_000,
    perMessageDeflate: false, // messages are a few hundred bytes, compressing them only adds delay
    destroyUpgrade: false,
    cors: { origin: config.clients },
    allowRequest: (req, done) => done(null, visitor(req, config.clients) !== 'stranger'),
  });
  if (live instanceof RedisLive) io.adapter(live.adapter());

  const rooms = new Rooms(live, db, io, config.pace);
  const sockets = listen(io, { db, live, rooms, config });
  api(app, { config, db, live, io, countOnline: sockets.countOnline });
  const closeClient = await serveClient(app, http, config);

  await new Promise<void>((done, fail) => http.once('error', fail).listen(config.port, done));

  let running = true;
  const every = async (ms: number, what: string, work: () => unknown) => {
    while (running) {
      await new Promise((r) => setTimeout(r, ms).unref());
      try {
        if (running) await work();
      } catch (e) {
        if (running) console.error(`${what}:`, e);
      }
    }
  };
  // with nobody connected these two do nothing, so an idle server costs no Redis commands
  void every(config.pace.beat, 'Heartbeat', () => sockets.anybody() && sockets.beat());
  void every(config.pace.rescue, 'Rescue', () => sockets.anybody() && rooms.rescue());
  void every(3_600_000, 'Clean-up', () => Promise.all([
    forgetOldSessions(db),
    cleanExpiredGuests(db, async (uid) => (await live.isHere(uid, Date.now())) || (await live.roomOf(uid)) !== null),
    live.tidy(Date.now()),
  ]));
  // finish what a previous server may have left behind
  void rooms.rescue().catch((e) => console.error('Rescue:', e));

  return {
    port: (http.address() as AddressInfo).port,
    db,
    live,
    rooms,
    /** Lets players go to another server before this one stops. */
    async stop() {
      running = false;
      io.local.disconnectSockets(true); // without `local` this would reach players on the other servers too
      await new Promise((r) => setTimeout(r, 50));
      await sockets.settled();
      rooms.close();
      await io.close();
      await closeClient();
      await live.close();
      await db.close();
    },
  };
}
export type Running = Awaited<ReturnType<typeof start>>;
