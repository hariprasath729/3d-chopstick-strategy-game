/** Where the game server is. Empty when it is the one that served this page. */
export const SERVER = (import.meta.env.VITE_BACKEND_URL ?? '').trim().replace(/\/+$/, '');
/** Address of a picture or flag on the game server. */
export const fromServer = (path: string) => SERVER + path;

/**
 * The login of a page hosted elsewhere, which cannot have the server's cookie. A page served by
 * the game server never uses this: its cookie is out of reach for scripts, which is safer.
 */
const KEY = 'chopsticks.session';
let token: string | null = null;
try {
  token = SERVER ? localStorage.getItem(KEY) : null;
} catch {
  /* storage is blocked: the login lasts until the page is closed */
}
export const sessionToken = () => token;
function keepToken(t: string | null) {
  token = t;
  try {
    if (t) localStorage.setItem(KEY, t);
    else localStorage.removeItem(KEY);
  } catch {
    /* as above */
  }
}

/** A problem with words for the player. `field` names the input it belongs to. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly field?: string,
  ) {
    super(message);
  }
}

const SILENT = 'The game server isn’t answering. Check your connection and try again.';

export async function api<T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: object): Promise<T> {
  const file = body instanceof Blob;
  let r: Response;
  try {
    r = await fetch(`${SERVER}/api${path}`, {
      method,
      credentials: SERVER ? 'omit' : 'same-origin',
      headers: { ...(body && { 'Content-Type': file ? body.type : 'application/json' }), ...(token && { Authorization: `Bearer ${token}` }) },
      body: file ? body : body && JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ApiError(SILENT, 'offline');
  }
  // a host that only serves files answers with a web page
  if (!r.headers.get('content-type')?.includes('application/json')) throw new ApiError(SILENT, 'offline');
  const data = await r.json();
  if (!r.ok) throw new ApiError(data.message ?? 'Something went wrong. Try again.', data.error ?? 'broken', data.field);
  if (SERVER && typeof data.token === 'string') keepToken(data.token);
  if (path === '/auth/logout') keepToken(null);
  return data as T;
}
