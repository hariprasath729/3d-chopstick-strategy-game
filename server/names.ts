import { randomInt } from 'node:crypto';
import { RegExpMatcher, TextCensor, englishDataset, englishRecommendedTransformers } from 'obscenity';

const profanity = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers });
const censor = new TextCensor();

/* ---- usernames ---- */

const RESERVED = /^(admin|administrator|moderator|mod|support|staff|system|official|computer|server|chopsticks|3dchopsticks|null|undefined|player_?[ab])\d*$/i;
export const USERNAME = /^[A-Za-z0-9_]{3,16}$/;

export function nameProblem(name: string): string | null {
  if (!USERNAME.test(name)) return 'Use 3 to 16 letters, numbers or underscores.';
  if (RESERVED.test(name)) return 'That name is reserved.';
  if (profanity.hasMatch(name) || profanity.hasMatch(name.replace(/_/g, ''))) return 'Please choose a different name.';
  return null;
}

/** Turns "José da Silva" into something like JosedaSilva that passes the rules above. */
export function suggestName(from: string) {
  const plain = from.normalize('NFKD').replace(/[^A-Za-z0-9_]/g, '').slice(0, 12);
  return plain.length >= 3 && !nameProblem(plain) ? plain : `Player${randomInt(1000, 10000)}`;
}

/* ---- chat ---- */

const LINK = /(?:https?:|www\.)|[\w-]\.(?:com|net|org|io|gg|me|tv|co|in|ru|cn|xyz|info|app|dev|link|shop|site|online|club|top)\b|\S@\S+\.\S/i;

/**
 * What the other player gets to read: tidied up, with English swear words starred out.
 * Null when there is a link or address in it, because strangers have no business sending those.
 */
export function cleanChat(text: string): string | null {
  const plain = text
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .replace(/[^\P{C}\u200d]/gu, '') // invisible characters, except the joiner inside emoji
    .replace(/(\p{M}{3})\p{M}+/gu, '$1') // stacks of accents that spill over the page
    .trim();
  if (LINK.test(plain)) return null;
  // l e t t e r s spelled out one by one are read as the word they make
  const spelled = plain.replace(/(?<![\p{L}\p{N}])\p{L}(?:[\s._*-]{1,3}\p{L}(?![\p{L}\p{N}])){2,}/gu, (run) => (profanity.hasMatch(run.replace(/\P{L}/gu, '')) ? '*'.repeat(run.length) : run));
  return censor.applyTo(spelled, profanity.getAllMatches(spelled));
}

/* ---- codes ---- */

const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'; // no 0/O, 1/I/L or U
export const letters = (n: number) => Array.from({ length: n }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
export const newPlayerId = () => letters(8);
export const newRoomCode = () => String(randomInt(1_000_000)).padStart(6, '0');
