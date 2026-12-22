import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import type { Server } from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import type { Express } from 'express';
import { ROOT, type Config } from './config';

/** Hands out the game itself. Returns a function that shuts it down. */
export async function serveClient(app: Express, http: Server, config: Config): Promise<() => Promise<void>> {
  if (config.client === 'none') return async () => {};
  if (config.client === 'dev') {
    const { createServer } = await import('vite');
    const vite = await createServer({ root: ROOT, appType: 'spa', server: { middlewareMode: true, hmr: { server: http } } });
    app.use(vite.middlewares);
    return () => vite.close();
  }

  const html = await fs.readFile(path.join(ROOT, 'dist/index.html')).catch(() => {
    throw new Error('dist/index.html is missing. Run "npm run build" first.');
  });
  // the page is one large file, so it is compressed once, here, instead of for every visitor
  const br = await promisify(brotliCompress)(html, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } });
  const gz = await promisify(gzip)(html);
  const etag = `"${createHash('sha256').update(html).digest('base64url').slice(0, 22)}"`;

  // only the script we built may run on the page
  const scripts = [...html.toString().matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`);
  const google = 'https://accounts.google.com/gsi/';
  const policy = (host: string) =>
    [
      `default-src 'self'`,
      `script-src 'self' ${scripts.join(' ')} ${google}client`,
      `style-src 'self' 'unsafe-inline' ${google}style`,
      `img-src 'self' data: blob:`,
      `font-src 'self' data:`,
      `connect-src 'self' data: ws://${host} wss://${host} ${google}`,
      `frame-src ${google}`,
      `object-src 'none'`,
      `base-uri 'none'`,
      `form-action 'self'`,
      `frame-ancestors 'self'`,
    ].join('; ');

  app.get(/.*/, (req, res) => {
    res.set({
      'Content-Security-Policy': policy(req.host),
      // the Google window has to be able to report back
      'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Cache-Control': 'no-cache',
      Vary: 'Accept-Encoding',
      ETag: etag,
    });
    if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    if (req.get('if-none-match') === etag) return void res.status(304).end();
    const coding = req.acceptsEncodings('br', 'gzip');
    if (coding === 'br' || coding === 'gzip') res.set('Content-Encoding', coding);
    res.type('html').send(coding === 'br' ? br : coding === 'gzip' ? gz : html);
  });
  return async () => {};
}
