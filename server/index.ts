import { networkInterfaces } from 'node:os';
import { readConfig } from './config';
import { readAddress } from './db';
import { start } from './server';

/** Where a phone on the same Wi-Fi finds this computer. */
const nearby = () => Object.values(networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address;

try {
  const config = readConfig();
  const server = await start(config);
  const local = process.argv.includes('--local') || process.argv.includes('--dev');
  const database = config.databaseUrl.startsWith('embedded:') ? 'on this computer, in .data (set DATABASE_URL to use Supabase)' : readAddress(config.databaseUrl).hostname;
  console.log(`
3D Chopsticks is running

  open       http://localhost:${server.port}${local && nearby() ? `\n  same Wi-Fi http://${nearby()}:${server.port}` : ''}

  database   ${database}
  live state ${config.redisUrl ? new URL(config.redisUrl).hostname : 'in memory (one server only, matches end when it restarts)'}
  Google     ${config.googleClientId ? 'on' : 'off (GOOGLE_CLIENT_ID is empty)'}${config.clients.length ? `\n  pages at   ${config.clients.join(', ')}` : ''}
`);

  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      console.log('Stopping');
      setTimeout(() => process.exit(1), 10_000).unref();
      void server.stop().then(() => process.exit(0));
    });
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
