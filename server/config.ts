import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACE, type Pace } from './room';

/** The project folder, both when run from source and from dist-server. */
export const ROOT = fileURLToPath(new URL('..', import.meta.url));

export interface Config {
  port: number;
  /** postgres://… or embedded:<folder> for the built-in database. */
  databaseUrl: string;
  databasePool: number;
  /** Empty for a single server that keeps running matches in its own memory. */
  redisUrl: string;
  /** Put before every Redis key, so tests never touch the real game. */
  redisPrefix: string;
  /** Empty hides the Google button. */
  googleClientId: string;
  googleKeysUrl: string;
  /** Addresses of pages hosted elsewhere that may use this server. */
  clients: string[];
  /** Behind a load balancer or CDN, so the visitor's address comes from a header. */
  proxied: boolean;
  /** none: API only. dev: live reload. built: the files from npm run build. */
  client: 'none' | 'dev' | 'built';
  pace: Pace;
  /** Messages a player may send: at once, and per second after that. */
  flood: { burst: number; perSecond: number };
}

/**
 * Upstash speaks the Redis protocol on the same host as its REST endpoint, so the two values
 * it shows are enough: rediss://default:<token>@<host>:6379.
 */
export function fromUpstash(restUrl?: string, token?: string): string {
  if (!restUrl || !token) return '';
  return `rediss://default:${encodeURIComponent(token)}@${origin('UPSTASH_REDIS_REST_URL', restUrl).host}:6379`;
}

function origin(name: string, value: string) {
  try {
    return new URL(value.trim());
  } catch {
    throw new Error(`${name} is not a web address: "${value}". It should start with https://`);
  }
}

export function readConfig(argv = process.argv.slice(2), env = process.env): Config {
  try {
    process.loadEnvFile(path.join(ROOT, '.env'));
  } catch {
    /* no .env file: the host sets the variables */
  }
  const dev = argv.includes('--dev');
  const local = dev || argv.includes('--local');
  const databaseUrl = env.DATABASE_URL || (local ? `embedded:${path.join(ROOT, '.data')}` : '');
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not set. Point it at a Postgres database, or run "npm run online" to try the game with the built-in one.');
  }
  return {
    port: Number(env.PORT) || 3000,
    databaseUrl,
    databasePool: Number(env.DATABASE_POOL) || 10,
    redisUrl: env.REDIS_URL || fromUpstash(env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN),
    redisPrefix: 'chopsticks:',
    googleClientId: env.GOOGLE_CLIENT_ID || '',
    googleKeysUrl: 'https://www.googleapis.com/oauth2/v3/certs',
    clients: (env.CLIENT_URL ?? '').split(',').filter((s) => s.trim()).map((s) => origin('CLIENT_URL', s).origin),
    proxied: env.TRUST_PROXY ? env.TRUST_PROXY !== '0' : !dev,
    client: dev ? 'dev' : 'built',
    pace: PACE,
    flood: { burst: 40, perSecond: 15 },
  };
}
