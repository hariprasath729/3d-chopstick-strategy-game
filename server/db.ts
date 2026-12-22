import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import pg from 'pg';
import { ROOT } from './config';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;
export type Query = <T = Row>(sql: string, params?: unknown[]) => Promise<T[]>;
type Exec = (sql: string) => Promise<void>;

export interface Db {
  query: Query;
  /** Everything inside happens, or none of it. */
  tx<T>(work: (query: Query, exec: Exec) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export async function openDb(url: string, poolSize = 10): Promise<Db> {
  if (url.startsWith('embedded:')) {
    const db = await embedded(url.slice('embedded:'.length));
    await migrate(db);
    return db;
  }
  let db: Db | null = null;
  try {
    db = postgres(url, poolSize);
    await migrate(db);
    return db;
  } catch (e) {
    await db?.close().catch(() => {});
    throw new Error(`Could not use the database in DATABASE_URL. ${explain(e, url)}`);
  }
}

/* ---- where the database is ---- */

/** Reads a connection string, also when the password was pasted in with its special characters unescaped. */
export function readAddress(text: string): URL {
  const m = /^(postgres(?:ql)?:\/\/)([^:/@]+):(.*)@([^@/]+)(\/.*)?$/s.exec(text.trim());
  if (!m) return new URL(text.trim());
  let password = m[3];
  try {
    password = decodeURIComponent(password);
  } catch {
    /* a bare % sign: it was not escaped */
  }
  return new URL(`${m[1]}${m[2]}:${encodeURIComponent(password)}@${m[4]}${m[5] ?? '/postgres'}`);
}

const isSupabase = (host: string) => /\.supabase\.(co|com)$/.test(host);

/** Supabase signs its database certificates itself, so Node has to be told about that authority. */
function encryption(address: URL): pg.PoolConfig['ssl'] {
  const mode = address.searchParams.get('sslmode');
  if (isSupabase(address.hostname)) return { ca: [...tls.rootCertificates, fs.readFileSync(path.join(ROOT, 'server/supabase-ca.crt'), 'utf8')] };
  if (!mode || mode === 'disable') return undefined;
  return { rejectUnauthorized: mode !== 'no-verify' };
}

function postgres(url: string, max: number): Db {
  const address = readAddress(url);
  const ssl = encryption(address);
  // left in the address, these would overrule the settings above
  for (const name of ['sslmode', 'sslrootcert', 'uselibpqcompat']) address.searchParams.delete(name);
  const pool = new pg.Pool({ connectionString: address.href, ssl, max, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 10_000 });
  // the database may drop an idle connection at any time; the pool replaces it
  pool.on('error', (e) => console.error('Postgres connection dropped:', e.message));
  const on = (c: pg.Pool | pg.PoolClient): Query => async (sql, params) => (await c.query(sql, params as unknown[])).rows;
  return {
    query: on(pool),
    async tx(work) {
      const c = await pool.connect();
      try {
        await c.query('begin');
        const out = await work(on(c), async (sql) => void (await c.query(sql)));
        await c.query('commit');
        return out;
      } catch (e) {
        await c.query('rollback').catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    },
    close: () => pool.end(),
  };
}

/** Turns the usual connection problems into something a person can act on. */
function explain(e: unknown, url: string): string {
  const { code = '', message = String(e) } = e as { code?: string; message?: string };
  if (/YOUR-[A-Z-]*PASSWORD/i.test(url)) return 'It still says [YOUR-PASSWORD]: put your database password there, without the brackets.';
  if (code === 'ERR_INVALID_URL') return 'It should look like postgresql://user:password@host:5432/postgres.';
  if (code === '28P01' || /password authentication failed/i.test(message)) return 'The password is wrong. In Supabase you can set a new one under Database > Settings.';
  if (/tenant or user not found/i.test(message)) return 'Supabase does not know that user or host. Copy the whole "Session pooler" string again from Connect.';
  if (/^(ENOTFOUND|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|ECONNREFUSED)$/.test(code) || /timeout/i.test(message)) {
    return /@db\.[a-z0-9]+\.supabase\.co/.test(url)
      ? 'That is Supabase’s direct address, which many networks and hosts cannot reach. Use the "Session pooler" string from Connect instead.'
      : `The address does not answer (${code || message}).`;
  }
  if (code === '42P07') return `Its public schema already has tables of another project (${message}). Use an empty database.`;
  return message;
}

/* ---- the built-in one ---- */

/** Real Postgres compiled to WebAssembly: nothing to install, one process only. For trying things out and for tests. */
async function embedded(folder: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  const lite = folder ? await PGlite.create(folder) : await PGlite.create();
  return {
    query: async <T>(sql: string, params?: unknown[]) => (await lite.query<T>(sql, params as unknown[])).rows,
    tx: (work) => lite.transaction((t) => work(async <T>(sql: string, params?: unknown[]) => (await t.query<T>(sql, params as unknown[])).rows, async (sql) => void (await t.exec(sql)))),
    close: () => lite.close(),
  };
}

/** Runs the files in server/migrations that this database has not seen yet, in order. */
async function migrate(db: Db) {
  const folder = path.join(ROOT, 'server/migrations');
  const files = fs.readdirSync(folder).filter((f) => f.endsWith('.sql')).sort();
  await db.tx(async (query, exec) => {
    await query('select pg_advisory_xact_lock(5051)'); // several servers may start at the same moment
    await exec('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
    const done = new Set((await query<{ name: string }>('select name from schema_migrations')).map((r) => r.name));
    for (const file of files) {
      if (done.has(file)) continue;
      await exec(fs.readFileSync(path.join(folder, file), 'utf8'));
      await query('insert into schema_migrations (name) values ($1)', [file]);
      console.log(`Database: applied ${file}`);
    }
  });
}

/** Name of the unique rule an insert ran into, if that is what went wrong. */
export function clash(e: unknown): string | null {
  const err = e as { code?: string; constraint?: string };
  return err?.code === '23505' ? (err.constraint ?? 'unknown') : null;
}
