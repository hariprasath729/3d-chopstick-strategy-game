import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { letters } from './names';

const LOG_N = 15;
const derive = (password: string, salt: Buffer, logN: number) =>
  new Promise<Buffer>((done, fail) =>
    scrypt(password.normalize('NFKC'), salt, 32, { N: 2 ** logN, r: 8, p: 1, maxmem: 2 ** logN * 8 * 256 }, (e, key) => (e ? fail(e) : done(key))),
  );

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const key = await derive(password, salt, LOG_N);
  return ['scrypt', LOG_N, salt.toString('base64'), key.toString('base64')].join('$');
}

const DECOY = ['scrypt', LOG_N, Buffer.alloc(16).toString('base64'), Buffer.alloc(32).toString('base64')].join('$');

/** Does the same work when the account does not exist, so response times give nothing away. */
export async function checkPassword(password: string, stored: string | null) {
  const [, logN, salt, key] = (stored ?? DECOY).split('$');
  const got = await derive(password, Buffer.from(salt, 'base64'), Number(logN));
  return timingSafeEqual(got, Buffer.from(key, 'base64')) && stored !== null;
}

/** Session tokens are random and only their hash is stored: a leaked database cannot be used to log in. */
export const newToken = () => randomBytes(32).toString('base64url');
/** Sixteen letters are far too many to guess, so a plain hash of the code is enough. */
export const newRecoveryCode = () => [1, 2, 3, 4].map(() => letters(4)).join('-');
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export const COOKIE = 'sid';
export function readCookie(header: string | undefined, name = COOKIE) {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

export interface GoogleIdentity {
  sub: string;
  email: string;
  name: string;
  picture: string | null;
}

/** Checks that a sign-in token was signed by Google, for this site, and has not expired. */
export function googleVerifier(clientId: string, keysUrl: string) {
  const keys = createRemoteJWKSet(new URL(keysUrl));
  return async (credential: string): Promise<GoogleIdentity> => {
    const { payload } = await jwtVerify(credential, keys, {
      audience: clientId,
      issuer: ['https://accounts.google.com', 'accounts.google.com'],
      algorithms: ['RS256'],
    });
    if (!payload.sub || typeof payload.email !== 'string' || payload.email_verified !== true) throw new Error('Google has not confirmed this email address');
    return {
      sub: payload.sub,
      email: payload.email,
      name: typeof payload.name === 'string' ? payload.name : '',
      picture: typeof payload.picture === 'string' ? payload.picture : null,
    };
  };
}
