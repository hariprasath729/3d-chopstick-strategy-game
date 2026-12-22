/**
 * Checks the rules engine and the difficulty curve. Run with: npm run check
 *
 * The solver totals are compared with an independent implementation that published its
 * numbers: https://github.com/THajiyev/chopsticks
 */
import { chooseMove, DIFFICULTY, type Skill } from '../src/game/ai';
import { LEVELS } from '../src/game/levels';
import { applyMove, isDeadlock, legalAttacks, legalMoves, legalSplits, passTurn, positionKey, tap, total, winnerOf, type Board, type Rules, type Variant } from '../src/game/rules';
import { solve, stateKey, verdict } from '../src/game/solver';

let failed = 0;
const ok = (name: string, pass: boolean, extra = '') => {
  if (!pass) failed++;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${extra ? `  ${extra}` : ''}`);
};
const eq = (name: string, a: unknown, b: unknown) => ok(name, JSON.stringify(a) === JSON.stringify(b), JSON.stringify(a) === JSON.stringify(b) ? '' : `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

/* rules */
const R = (variant: Variant, sacrifice = true): Rules => ({ variant, sacrifice });
eq('rollover 4+3 leaves 2', tap('rollover', 4, 3), 2);
eq('rollover 4+4 leaves 3', tap('rollover', 4, 4), 3);
eq('rollover 2+3 is out', tap('rollover', 2, 3), 0);
eq('cutoff 4+3 is out', tap('cutoff', 4, 3), 0);
eq('cutoff 1+4 is out', tap('cutoff', 1, 4), 0);
eq('exact 4+3 is illegal', tap('exact', 4, 3), null);
eq('exact 4+1 is out', tap('exact', 4, 1), 0);
for (const v of ['rollover', 'cutoff', 'exact'] as const) for (let a = 1; a < 5; a++) eq(`${v} ${a}+${5 - a} is out`, tap(v, a, 5 - a), 0);
const pairs = (f: [number, number], s = true) => legalSplits(f, R('rollover', s)).map((m) => `${m.left}${m.right}`);
eq('split 1,1', pairs([1, 1]), ['20', '02']);
eq('split 1,1 without emptying', pairs([1, 1], false), []);
eq('split 3,1 cannot swap', pairs([3, 1]), ['40', '22', '04']);
eq('split 4,0 revives', pairs([4, 0]), ['31', '22', '13']);
eq('split 2,0 revives', pairs([2, 0]), ['11']);
eq('split 1,0 has nothing to do', pairs([1, 0]), []);
eq('split 4,4 has nothing to do', pairs([4, 4]), []);
eq('split 3,3', pairs([3, 3]), ['42', '24']);
for (let a = 0; a < 5; a++) for (let b = 0; b < 5; b++) for (const m of legalSplits([a, b], R('rollover'))) if (m.left + m.right !== total([a, b]) || (m.left === b && m.right === a)) ok(`split ${a},${b} -> ${m.left},${m.right}`, false);
eq('dead hands cannot attack or be attacked', legalAttacks({ hands: [[2, 0], [0, 3]], turn: 0 }, R('rollover')).length, 1);
ok('exact 4,4 v 4,4 is a deadlock', isDeadlock({ hands: [[4, 4], [4, 4]], turn: 0 }, R('exact')));

/* solver, against published totals */
const start: Board = { hands: [[1, 1], [1, 1]], turn: 0 };
const census = (rules: Rules) => {
  const seen = new Set<number>(), queue = [start]; const n = { W: 0, L: 0, D: 0 };
  seen.add(stateKey(start));
  while (queue.length) {
    const b = queue.pop()!; if (winnerOf(b) !== null) continue;
    for (const m of legalMoves(b, rules)) { const a = applyMove(b, m, rules); if (!seen.has(stateKey(a))) { seen.add(stateKey(a)); queue.push(a); } }
  }
  const t = solve(rules); seen.forEach((k) => { const v = t.get(k)!.value; n[v === 1 ? 'W' : v === -1 ? 'L' : 'D']++; });
  return { states: seen.size, ...n, start: verdict(start, rules) };
};
const a = census(R('rollover', false)); console.log('rollover, no emptying', JSON.stringify(a));
ok('matches published 204 states: 25 won, 17 lost, 162 drawn', a.states === 204 && a.W === 25 && a.L === 17 && a.D === 162 && a.start.value === 0);
const c = census(R('cutoff')); console.log('cutoff', JSON.stringify(c));
ok('matches published 191 states: 120 won, 61 lost, 10 drawn, lost in 26', c.states === 191 && c.W === 120 && c.L === 61 && c.D === 10 && c.start.value === -1 && c.start.plies === 26);
const d = census(R('cutoff', false)); ok('matches published 171 states, 111 drawn', d.states === 171 && d.D === 111);
const e = census(R('rollover')); console.log('rollover', JSON.stringify(e)); ok('matches published 100 drawn positions', e.D === 100 && e.start.value === 0);
console.log('exact', JSON.stringify(census(R('exact'))));

/* difficulty curve */
let seed = 12345; const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
function play(sk: [Skill, Skill], rules: Rules, hands: Board['hands'], first: 0 | 1) {
  let b: Board = { hands, turn: first }; const seen = new Map([[positionKey(b), 1]]);
  for (let ply = 1; ply <= 120; ply++) {
    const m = chooseMove(b, rules, sk[b.turn], seen, rnd);
    if (!m && isDeadlock(b, rules)) return { w: -1, ply };
    b = m ? applyMove(b, m, rules) : passTurn(b);
    const w = winnerOf(b); if (w !== null) return { w, ply };
    const k = positionKey(b), n = (seen.get(k) ?? 0) + 1; seen.set(k, n); if (n >= 3) return { w: -1, ply };
  }
  return { w: -1, ply: 120 };
}
const HUMANS: [string, Skill][] = [['casual', { depth: 2, slip: 0.3 }], ['good', { depth: 4, slip: 0.08 }]];
const rate = (human: Skill, foe: Skill, rules: Rules, hands: Board['hands'], first: 0 | 1, n = 1500) => {
  let w = 0, l = 0, p = 0; for (let i = 0; i < n; i++) { const r = play([human, foe], rules, hands, first); if (r.w === 0) { w++; p += Math.ceil(r.ply / 2); } else if (r.w === 1) l++; }
  return { win: w / n, loss: l / n, turns: w ? p / w : 0 };
};
const pct = (x: number) => `${Math.round(x * 100)}%`.padStart(4);
const curve: number[] = [];
for (const lv of LEVELS) {
  const r = HUMANS.map(([, h]) => rate(h, lv.skill, lv.rules, lv.start, lv.first));
  curve.push((r[0].win + r[1].win) / 2);
  console.log(`level ${String(lv.id).padStart(2)}  casual wins ${pct(r[0].win)} loses ${pct(r[0].loss)} in ${r[0].turns.toFixed(1)} turns | good wins ${pct(r[1].win)} loses ${pct(r[1].loss)} in ${r[1].turns.toFixed(1)} | start value for you ${verdict({ hands: lv.start, turn: lv.first }, lv.rules).value * (lv.first === 0 ? 1 : -1)}`);
}
ok('no level is hopeless', curve.every((w) => w > 0.08));
ok('levels get harder', curve.every((w, i) => i === 0 || w < curve[i - 1] + 0.01), curve.map(pct).join(' '));
const modes = (['rollover', 'cutoff', 'exact'] as const).map((v) => (['easy', 'medium', 'hard'] as const).map((k) => (rate(HUMANS[0][1], DIFFICULTY[k].skill, R(v), start.hands, 0).win + rate(HUMANS[0][1], DIFFICULTY[k].skill, R(v), start.hands, 1).win) / 2));
modes.forEach((m, i) => ok(`${['rollover', 'cutoff', 'exact'][i]}: easy > medium > hard`, m[0] > m[1] && m[1] > m[2], `casual win rate ${m.map(pct).join(' ')}`));
if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log('all checks passed');
