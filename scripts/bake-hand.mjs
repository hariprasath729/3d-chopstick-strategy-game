/**
 * Bakes the in-game hand from the MIT-licensed WebXR "generic-hand" mesh
 * (@webxr-input-profiles/assets, right.glb, copied next to this script).
 *
 *   node scripts/bake-hand.mjs
 *
 * The source mesh is well proportioned but smooth as a mannequin, so this:
 *   1. welds and Loop-subdivides it once, carrying UVs and skin weights
 *   2. sculpts knuckles and joints into the geometry
 *   3. paints nails, knuckle wrinkles, tendons, veins and palm creases into two maps
 *
 * Output space: 1 unit = 10 cm, fingers along -Z, back of the hand +Y, thumb on -X.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';

const here = (p) => new URL(p, import.meta.url);
const SIZE = 2048;
const MM = 0.01;

/* ---------- small maths ---------- */
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const gauss = (x, s) => Math.exp(-(x * x) / (s * s));

const hash = (x, y, z) => {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 1440662683);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const vnoise = (x, y, z) => {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  let fx = x - xi, fy = y - yi, fz = z - zi;
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz);
  const l = (a, b, t) => a + (b - a) * t;
  return l(
    l(l(hash(xi, yi, zi), hash(xi + 1, yi, zi), fx), l(hash(xi, yi + 1, zi), hash(xi + 1, yi + 1, zi), fx), fy),
    l(l(hash(xi, yi, zi + 1), hash(xi + 1, yi, zi + 1), fx), l(hash(xi, yi + 1, zi + 1), hash(xi + 1, yi + 1, zi + 1), fx), fy),
    fz,
  );
};
const fbm = (p, s, o = 3) => {
  let v = 0, a = 0.5, f = s, t = 0;
  for (let i = 0; i < o; i++) { v += a * vnoise(p[0] * f + i * 17, p[1] * f, p[2] * f); t += a; a *= 0.5; f *= 2.03; }
  return v / t;
};
/** Distance between the two nearest cells: thin where skin cells meet. */
const cellEdge = (p, s) => {
  const x = p[0] * s, y = p[1] * s, z = p[2] * s;
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  let f1 = 9, f2 = 9;
  for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) for (let k = -1; k < 2; k++) {
    const a = xi + i, b = yi + j, c = zi + k;
    const d = Math.hypot(a + hash(a, b, c) - x, b + hash(a + 91, b, c) - y, c + hash(a, b + 57, c) - z);
    if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) f2 = d;
  }
  return f2 - f1;
};
const inverse4 = (m) => {
  const a = Array.from(m), inv = new Array(16).fill(0); for (let i = 0; i < 4; i++) inv[i * 5] = 1;
  for (let c = 0; c < 4; c++) {
    let p = c; for (let r = c + 1; r < 4; r++) if (Math.abs(a[c * 4 + r]) > Math.abs(a[c * 4 + p])) p = r;
    for (let k = 0; k < 4; k++) { [a[k * 4 + c], a[k * 4 + p]] = [a[k * 4 + p], a[k * 4 + c]]; [inv[k * 4 + c], inv[k * 4 + p]] = [inv[k * 4 + p], inv[k * 4 + c]]; }
    const d = a[c * 4 + c];
    for (let k = 0; k < 4; k++) { a[k * 4 + c] /= d; inv[k * 4 + c] /= d; }
    for (let r = 0; r < 4; r++) if (r !== c) { const f = a[c * 4 + r]; for (let k = 0; k < 4; k++) { a[k * 4 + r] -= f * a[k * 4 + c]; inv[k * 4 + r] -= f * inv[k * 4 + c]; } }
  }
  return inv;
};

/* ---------- 1. read the GLB ---------- */
const glb = fs.readFileSync(here('./hand-right.glb'));
const jsonLen = glb.readUInt32LE(12);
const gltf = JSON.parse(glb.subarray(20, 20 + jsonLen).toString());
const bin = glb.subarray(20 + jsonLen + 8);
const read = (i) => {
  const a = gltf.accessors[i], v = gltf.bufferViews[a.bufferView];
  const n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[a.type];
  const T = { 5126: Float32Array, 5121: Uint8Array, 5123: Uint16Array }[a.componentType];
  const off = (v.byteOffset || 0) + (a.byteOffset || 0);
  const out = new T(bin.buffer.slice(bin.byteOffset + off, bin.byteOffset + off + a.count * n * T.BYTES_PER_ELEMENT));
  return { n, count: a.count, data: out, at: (k) => Array.from(out.subarray(k * n, k * n + n)) };
};
const prim = gltf.meshes[0].primitives[0];
const POS = read(prim.attributes.POSITION), UV = read(prim.attributes.TEXCOORD_0);
const JNT = read(prim.attributes.JOINTS_0), WGT = read(prim.attributes.WEIGHTS_0), IDX = read(prim.indices);
const IBM = read(gltf.skins[0].inverseBindMatrices);
const jointNames = gltf.skins[0].joints.map((j) => gltf.nodes[j].name);
const J = jointNames.length;

const toCanon = (p) => [p[2] * 10, p[0] * 10, p[1] * 10];
const joints = jointNames.map((name, i) => {
  const m = inverse4(IBM.at(i));
  const axis = (c) => norm([m[c * 4 + 2], m[c * 4], m[c * 4 + 1]]);
  return { name, pos: toCanon([m[12], m[13], m[14]]), x: axis(0), y: axis(1), z: axis(2) };
});
const jid = (n) => jointNames.indexOf(n);
const FINGERS = ['thumb', 'index-finger', 'middle-finger', 'ring-finger', 'pinky-finger'];
const chain = FINGERS.map((f) => (f === 'thumb'
  ? ['metacarpal', 'phalanx-proximal', 'phalanx-distal', 'tip']
  : ['metacarpal', 'phalanx-proximal', 'phalanx-intermediate', 'phalanx-distal', 'tip']).map((s) => jid(`${f}-${s}`)));
const parents = new Array(J).fill(-1);
chain.forEach((c) => c.forEach((id, k) => { parents[id] = k ? c[k - 1] : jid('wrist'); }));
const fingerOf = new Array(J).fill(-1);
chain.forEach((c, f) => c.slice(1).forEach((id) => { fingerOf[id] = f; }));

/* ---------- weld ---------- */
const weld = new Map(), verts = [], remap = [];
for (let i = 0; i < POS.count; i++) {
  const p = POS.at(i), k = p.map((v) => Math.round(v * 1e5)).join();
  if (!weld.has(k)) {
    const w = new Array(J).fill(0); const jj = JNT.at(i), ww = WGT.at(i);
    for (let q = 0; q < 4; q++) w[jj[q]] += ww[q];
    weld.set(k, verts.length); verts.push([...toCanon(p), ...w]);
  }
  remap.push(weld.get(k));
}
let faces = [], fuv = [];
for (let i = 0; i < IDX.count; i += 3) {
  const c = [0, 1, 2].map((k) => IDX.data[i + k]), uv = c.map((k) => UV.at(k));
  // the flat disc that closes the wrist lives in its own UV island; the sleeve hides that opening
  if (uv.every(([u, v]) => u > 0.15 && u < 0.31 && v > 0.1 && v < 0.23)) continue;
  const t = c.map((k) => remap[k]);
  if (t[0] === t[1] || t[1] === t[2] || t[0] === t[2]) continue;
  faces.push(t); fuv.push(uv);
}
console.log('welded', verts.length, 'faces', faces.length);

/* ---------- Loop subdivision ---------- */
function subdivide(V, F, U) {
  const D = V[0].length, edges = new Map(), nb = V.map(() => new Set());
  const key = (a, b) => (a < b ? a * 1e5 + b : b * 1e5 + a);
  F.forEach((t) => { for (let k = 0; k < 3; k++) {
    const a = t[k], b = t[(k + 1) % 3], o = t[(k + 2) % 3], e = edges.get(key(a, b)) || { a, b, opp: [] };
    e.opp.push(o); edges.set(key(a, b), e); nb[a].add(b); nb[b].add(a);
  } });
  const rim = V.map(() => []);
  edges.forEach((e) => { if (e.opp.length === 1) { rim[e.a].push(e.b); rim[e.b].push(e.a); } });
  const out = V.map((v, i) => {
    const r = new Array(D);
    if (rim[i].length >= 2) { for (let d = 0; d < D; d++) r[d] = 0.75 * v[d] + 0.125 * (V[rim[i][0]][d] + V[rim[i][1]][d]); return r; }
    const n = nb[i].size, beta = n === 3 ? 3 / 16 : 3 / (8 * n);
    for (let d = 0; d < D; d++) { let s = 0; nb[i].forEach((q) => { s += V[q][d]; }); r[d] = (1 - n * beta) * v[d] + beta * s; }
    return r;
  });
  edges.forEach((e) => {
    const r = new Array(D);
    for (let d = 0; d < D; d++) r[d] = e.opp.length === 2
      ? 0.375 * (V[e.a][d] + V[e.b][d]) + 0.125 * (V[e.opp[0]][d] + V[e.opp[1]][d]) : 0.5 * (V[e.a][d] + V[e.b][d]);
    e.id = out.length; out.push(r);
  });
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const nf = [], nu = [];
  F.forEach((t, i) => {
    const [a, b, c] = t, ab = edges.get(key(a, b)).id, bc = edges.get(key(b, c)).id, ca = edges.get(key(c, a)).id;
    const [A, B, C] = U[i], AB = mid(A, B), BC = mid(B, C), CA = mid(C, A);
    nf.push([a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]);
    nu.push([A, AB, CA], [AB, B, BC], [CA, BC, C], [AB, BC, CA]);
  });
  return [out, nf, nu];
}
const normals = (V, F) => {
  const N = V.map(() => [0, 0, 0]);
  F.forEach(([a, b, c]) => {
    const n = cross(sub(V[b], V[a]), sub(V[c], V[a]));
    [a, b, c].forEach((k) => { N[k][0] += n[0]; N[k][1] += n[1]; N[k][2] += n[2]; });
  });
  return N.map(norm);
};
const [V, F, U] = subdivide(verts, faces, fuv);

/* ---------- anatomy frames ---------- */
const wsum = (v, f) => chain[f].slice(1).reduce((s, id) => s + v[3 + id], 0);
const finger = FINGERS.map((_, f) => {
  const c = chain[f], thumb = f === 0;
  const mcp = joints[c[1]], pip = thumb ? null : joints[c[2]], dip = joints[thumb ? c[2] : c[3]], tip = joints[c[c.length - 1]];
  const fwd = norm(sub(tip.pos, dip.pos)), up = norm(sub(dip.y, fwd.map((v) => v * dot(dip.y, fwd)))), side = cross(fwd, up);
  let end = 0; V.forEach((v) => { if (wsum(v, f) > 0.6) end = Math.max(end, dot(sub(v, dip.pos), fwd)); });
  const widthAt = (o, a, s0) => { let w = 0; V.forEach((v) => { if (wsum(v, f) > 0.6) { const q = sub(v, o); if (Math.abs(dot(q, a) - s0) < 2.5 * MM) w = Math.max(w, Math.abs(dot(q, side))); } }); return w; };
  const L = [14.5, 11.5, 12, 11.5, 9.5][f] * MM;
  const nailMid = end - 2.2 * MM - L / 2;
  return { mcp, pip, dip, tip, fwd, up, side, end, L, nailMid, nailW: widthAt(dip.pos, fwd, nailMid) * 0.74, dipW: widthAt(dip.pos, fwd, 0),
    pipW: pip ? widthAt(pip.pos, norm(sub(dip.pos, pip.pos)), 0) : 0, pipDir: pip ? norm(sub(dip.pos, mcp.pos)) : null };
});
finger.forEach((q, f) => console.log(FINGERS[f], 'end(mm)', (q.end / MM).toFixed(1), 'nail half-width', (q.nailW / MM).toFixed(1), 'up', q.up.map((v) => v.toFixed(2)).join(),
  'fwd·-z', (-dot(joints[chain[f][1]].z, norm(sub(joints[chain[f][2]].pos, joints[chain[f][1]].pos)))).toFixed(3)));

/* ---------- 2. sculpt ---------- */
{
  const N = normals(V, F);
  V.forEach((v, i) => {
    const n = N[i]; let h = 0.35 * MM; // give back the volume Loop smoothing takes away
    for (let f = 1; f < 5; f++) {
      const q = finger[f], up = clamp(dot(n, q.mcp.y));
      h += 1.5 * MM * gauss(len(sub(v, add(q.mcp.pos, q.mcp.y, 6 * MM))), 9.5 * MM) * smooth(0.1, 0.8, up);
      if (wsum(v, f) > 0.3) {
        h += 0.75 * MM * gauss(dot(sub(v, q.pip.pos), q.pipDir), 7 * MM);
        h += 0.35 * MM * gauss(dot(sub(v, q.dip.pos), q.fwd), 5 * MM);
        h -= 0.35 * MM * gauss(dot(sub(v, q.pip.pos), q.pipDir) - 13 * MM, 5 * MM);
      }
    }
    for (let d = 0; d < 3; d++) v[d] += n[d] * h;
  });
}
const N = normals(V, F);

/* ---------- 3. paint ---------- */
const polyDist = (x, z, pts) => {
  let best = 9, bt = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1], dx = bx - ax, dz = bz - az;
    const t = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)), d = Math.hypot(x - ax - dx * t, z - az - dz * t);
    if (d < best) { best = d; bt = (i + t) / (pts.length - 1); }
  }
  return [best, bt];
};
const VEINS = [
  [[0.36, 0.5], [0.3, 0.3], [0.345, 0.12], [0.33, -0.04], [0.355, -0.2]],
  [[0.305, 0.28], [0.21, 0.14], [0.165, -0.02], [0.17, -0.22]],
  [[0.02, 0.46], [-0.03, 0.26], [0.0, 0.08], [-0.04, -0.08], [-0.035, -0.26]],
  [[-0.01, 0.12], [0.08, 0.04], [0.16, 0.0]],
];
const CREASES = [
  [[0.52, -0.02], [0.36, -0.13], [0.16, -0.18], [-0.02, -0.25]],
  [[-0.24, -0.09], [-0.04, -0.07], [0.16, 0.02], [0.4, 0.16]],
  [[-0.24, -0.09], [-0.1, 0.03], [-0.03, 0.2], [-0.03, 0.4], [0.02, 0.5]],
];

/** Height (units), pigment (0.5 neutral), blood, nail code (0 skin, .6 plate, 1 white edge). */
function surface(p, n, f, fw) {
  let h = 0, pig = 0.5, red = 0.16, nail = 0;
  const up = f >= 0 ? finger[f].up : [0, 1, 0];
  const d = dot(n, up) * fw + n[1] * (1 - fw), dorsal = smooth(-0.1, 0.45, d), palm = smooth(0.05, 0.6, -d);

  const mott = fbm(p, 14, 3), fine = fbm(p, 60, 2);
  pig += (mott - 0.5) * 0.2 + (fine - 0.5) * 0.1;
  red += (fbm(p, 9, 2) - 0.45) * 0.34 + palm * 0.2;

  const cell = cellEdge(p, 72);
  h -= (0.05 * dorsal + 0.03) * MM * (1 - smooth(0, 0.3, cell));
  pig -= 0.035 * (1 - smooth(0, 0.22, cell));
  h += (fine - 0.5) * 0.12 * MM;

  // back of the hand
  if (fw < 0.98) {
    const body = (1 - smooth(0.4, 0.98, fw)) * dorsal;
    for (let k = 1; k < 5; k++) {
      const m = finger[k].mcp.pos;
      const [td, tt] = polyDist(p[0], p[2], [[0.1 + (k - 2.4) * 0.05, 0.5], [m[0], m[2]]]);
      const run = smooth(0.12, 0.5, tt) * (1 - smooth(0.82, 1, tt));
      h += 0.95 * MM * gauss(td, 2.7 * MM) * run * body;
      pig += 0.035 * gauss(td, 3 * MM) * run * body;
    }
    const wx = p[0] + (vnoise(p[0] * 22, 3, p[2] * 22) - 0.5) * 0.035, wz = p[2] + (vnoise(p[0] * 22, 9, p[2] * 22) - 0.5) * 0.03;
    VEINS.forEach((poly) => {
      const [vd, vt] = polyDist(wx, wz, poly), run = smooth(0, 0.15, vt) * (1 - smooth(0.85, 1, vt)) * body;
      h += 0.62 * MM * gauss(vd, 1.9 * MM) * run;
      red -= 0.2 * gauss(vd, 2.4 * MM) * run; pig -= 0.05 * gauss(vd, 2.2 * MM) * run;
    });
    CREASES.forEach((poly) => {
      const [cd, ct] = polyDist(wx, wz, poly), run = smooth(0, 0.08, ct) * (1 - smooth(0.88, 1, ct)) * palm;
      h -= 0.9 * MM * gauss(cd, 0.9 * MM) * run; pig -= 0.16 * gauss(cd, 1.2 * MM) * run; red += 0.2 * gauss(cd, 2.5 * MM) * run;
    });
  }
  // knuckles at the base of the fingers
  for (let k = 1; k < 5; k++) {
    const m = finger[k].mcp, q = sub(p, add(m.pos, m.y, 8 * MM)), r = len(q);
    if (r < 16 * MM) {
      const e = gauss(r, 8.5 * MM) * dorsal, s = -dot(q, m.z), warp = (vnoise(p[0] * 40, 5, p[2] * 40) - 0.5) * 2.4 * MM;
      const line = Math.pow(0.5 + 0.5 * Math.cos((2 * Math.PI * (s + warp)) / (2.6 * MM)), 5);
      h -= 0.24 * MM * line * e; pig -= 0.06 * line * e; red += 0.34 * e;
    }
  }

  if (f >= 0) {
    const q = finger[f];
    const joint = (o, dir, w, spread, depth, gap) => {
      const v = sub(p, o), s = dot(v, dir), l = dot(v, q.side) / (w || 1);
      if (Math.abs(s) > spread * 3.2) return;
      const warp = (vnoise(p[0] * 34, p[1] * 34, p[2] * 34) - 0.5) * 1.8 * MM + l * l * 0.9 * MM * Math.sign(s);
      const env = gauss(s, spread) * (1 - smooth(0.6, 1.05, Math.abs(l))) * dorsal * fw;
      const line = Math.pow(0.5 + 0.5 * Math.cos((2 * Math.PI * (s + warp)) / gap), 4);
      h -= depth * line * env; pig -= 0.17 * line * env; red += 0.42 * gauss(s, spread * 1.7) * dorsal * fw;
      // flexion creases on the inside of the finger
      const under = palm * fw;
      [-0.8 * MM, 0.9 * MM].forEach((o2) => { const g = gauss(s - o2 + warp * 0.4, 0.55 * MM); h -= 0.45 * MM * g * under; pig -= 0.13 * g * under; });
    };
    if (q.pip) joint(q.pip.pos, q.pipDir, q.pipW, 5 * MM, 0.4 * MM, 1.95 * MM);
    joint(q.dip.pos, q.fwd, q.dipW, 2.7 * MM, 0.24 * MM, 1.45 * MM);

    const v = sub(p, q.dip.pos), ax = dot(v, q.fwd), sd = dot(v, q.side), dn = dot(n, q.up);
    red += 0.3 * smooth(q.end - 12 * MM, q.end, ax) * fw; // fingertips
    if (ax > q.nailMid - q.L && dn > -0.25) {
      const nx = Math.abs(sd) / q.nailW, ny = (ax - q.nailMid) / (q.L / 2);
      const e = Math.pow(Math.pow(nx, 3.2) + Math.pow(Math.abs(ny), ny > 0 ? 2.5 : 2.2), 1 / 2.7);
      const dist = (1 - e) * q.nailW; // + inside the plate
      const facing = smooth(-0.2, 0.05, dn), m = smooth(-0.12 * MM, 0.16 * MM, dist) * facing;
      const front = smooth(0.45, 0.85, ny);
      h = h * (1 - m) + m * (0.18 + 0.42 * front) * MM;
      h -= 0.5 * MM * gauss(dist + 0.1 * MM, 0.32 * MM) * facing * (1 - front * 0.55);
      h += 0.42 * MM * gauss(dist + 1.35 * MM, 0.85 * MM) * facing * (1 - front);
      red += 0.16 * gauss(dist + 0.9 * MM, 1.1 * MM) * facing * (1 - m);
      pig = pig * (1 - m) + m * (0.52 + 0.03 * Math.sin(sd / (0.32 * MM)));
      pig -= 0.18 * gauss(dist + 0.12 * MM, 0.4 * MM) * facing;
      const lunula = smooth(0.1, -0.12, Math.hypot(nx * 1.25, (ny + 1.02) * 1.35) - 0.55) * (f === 4 ? 0.3 : 0.75);
      const free = smooth(0.62, 0.74, ny + 0.1 * (1 - nx * nx));
      nail = m * (0.6 + 0.4 * Math.max(lunula * 0.6, free));
      red = red * (1 - m) + m * 0.42;
    }
  }
  return [h, clamp(pig), clamp(red), clamp(nail)];
}

const masks = new Float32Array(SIZE * SIZE * 3), nrm = new Float32Array(SIZE * SIZE * 3), done = new Uint8Array(SIZE * SIZE);
let filled = 0;
F.forEach((t, i) => {
  const [a, b, c] = U[i].map(([u, v]) => [u * SIZE, v * SIZE]);
  const det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]); if (!det) return;
  const e1 = sub(V[t[1]], V[t[0]]), e2 = sub(V[t[2]], V[t[0]]);
  const du1 = b[0] - a[0], dv1 = b[1] - a[1], du2 = c[0] - a[0], dv2 = c[1] - a[1];
  const T0 = [0, 1, 2].map((k) => (e1[k] * dv2 - e2[k] * dv1) / det), B0 = [0, 1, 2].map((k) => (e2[k] * du1 - e1[k] * du2) / det);
  const pad = 1.2;
  for (let y = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]) - pad)); y <= Math.min(SIZE - 1, Math.max(a[1], b[1], c[1]) + pad); y++)
    for (let x = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]) - pad)); x <= Math.min(SIZE - 1, Math.max(a[0], b[0], c[0]) + pad); x++) {
      const px = x + 0.5 - a[0], py = y + 0.5 - a[1];
      const w1 = (px * dv2 - du2 * py) / det, w2 = (du1 * py - px * dv1) / det, w0 = 1 - w1 - w2;
      const inside = w0 >= -1e-6 && w1 >= -1e-6 && w2 >= -1e-6, o = y * SIZE + x;
      if (done[o] === 2 || (!inside && (done[o] || w0 < -0.35 || w1 < -0.35 || w2 < -0.35))) continue;
      const mix = (k, A) => A[t[0]][k] * w0 + A[t[1]][k] * w1 + A[t[2]][k] * w2;
      const P = [mix(0, V), mix(1, V), mix(2, V)], n = norm([mix(0, N), mix(1, N), mix(2, N)]);
      let f = -1, fw = 0.35;
      for (let k = 0; k < 5; k++) { const s = chain[k].slice(1).reduce((q, id) => q + mix(3 + id, V), 0); if (s > fw) { f = k; fw = s; } }
      if (f < 0) fw = 0;
      const ortho = (v) => norm(sub(v, n.map((q) => q * dot(v, n)))), T = ortho(T0), B = ortho(B0), E = 0.16 * MM;
      const s0 = surface(P, n, f, fw), hT = surface(add(P, T, E), n, f, fw)[0], hB = surface(add(P, B, E), n, f, fw)[0];
      const m = norm([-(hT - s0[0]) / E, -(hB - s0[0]) / E, 1]);
      for (let k = 0; k < 3; k++) { masks[o * 3 + k] = s0[k + 1]; nrm[o * 3 + k] = m[k] * 0.5 + 0.5; }
      if (inside) filled++;
      done[o] = inside ? 2 : 1;
    }
});
console.log('texels', filled);
// grow the islands so mipmaps never pick up empty space
for (let it = 0; it < 24; it++) {
  const add2 = [];
  for (let y = 1; y < SIZE - 1; y++) for (let x = 1; x < SIZE - 1; x++) {
    const o = y * SIZE + x; if (done[o]) continue;
    for (const q of [o - 1, o + 1, o - SIZE, o + SIZE]) if (done[q]) { add2.push([o, q]); break; }
  }
  add2.forEach(([o, q]) => { for (let k = 0; k < 3; k++) { masks[o * 3 + k] = masks[q * 3 + k]; nrm[o * 3 + k] = nrm[q * 3 + k]; } });
  add2.forEach(([o]) => { done[o] = 1; });
}
for (let o = 0; o < SIZE * SIZE; o++) if (!done[o]) { masks.set([0.5, 0.2, 0], o * 3); nrm.set([0.5, 0.5, 1], o * 3); }

const png = (file, buf) => {
  const raw = Buffer.alloc(SIZE * (SIZE * 3 + 1));
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE * 3; x++) raw[y * (SIZE * 3 + 1) + 1 + x] = Math.round(clamp(buf[y * SIZE * 3 + x]) * 255);
  const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4); data.copy(b, 8);
    b.writeUInt32BE(zlib.crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(SIZE, 0); head.writeUInt32BE(SIZE, 4); head.set([8, 2, 0, 0, 0], 8);
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 4 })), chunk('IEND', Buffer.alloc(0))]));
};
const outDir = process.argv[2] || '/tmp/hands';
png(`${outDir}/hand-masks.png`, masks);
png(`${outDir}/hand-normal.png`, nrm);

/* ---------- 4. pack the mesh ---------- */
const uniq = new Map(), rows = [], index = [];
F.forEach((t, i) => t.forEach((v, k) => {
  const uv = U[i][k], key = `${v}_${Math.round(uv[0] * 65535)}_${Math.round(uv[1] * 65535)}`;
  if (!uniq.has(key)) { uniq.set(key, rows.length); rows.push([v, uv]); }
  index.push(uniq.get(key));
}));
const lo = [0, 1, 2].map((k) => Math.min(...V.map((v) => v[k]))), hi = [0, 1, 2].map((k) => Math.max(...V.map((v) => v[k])));
const vc = rows.length, head = 16 + 24 + J * 64 + J * 4, buf = Buffer.alloc(head + vc * 24 + index.length * 2);
buf.writeUInt32LE(0x484e4431, 0); buf.writeUInt32LE(vc, 4); buf.writeUInt32LE(index.length, 8); buf.writeUInt32LE(J, 12);
[...lo, ...hi].forEach((v, i) => buf.writeFloatLE(v, 16 + i * 4));
joints.forEach((q, i) => {
  [...q.x, 0, ...q.y, 0, ...q.z, 0, ...q.pos, 1].forEach((v, k) => buf.writeFloatLE(v, 40 + i * 64 + k * 4));
  buf.writeInt32LE(parents[i], 40 + J * 64 + i * 4);
});
rows.forEach(([v, uv], i) => {
  let o = head + i * 24; const p = V[v], n = N[v];
  for (let k = 0; k < 3; k++) buf.writeUInt16LE(Math.round(((p[k] - lo[k]) / (hi[k] - lo[k])) * 65535), o + k * 2);
  // which finger this belongs to, and how much of it faces the palm: drives self-shadowing in a fist
  let f = 0, fw = 0; for (let k = 0; k < 5; k++) { const s = wsum(p, k); if (s > fw) { f = k; fw = s; } }
  const up = finger[f].up, d = dot(n, up) * fw + n[1] * (1 - fw);
  buf[o + 6] = fw > 0.35 ? f + 1 : 0; buf[o + 7] = Math.round(smooth(0.35, -0.55, d) * 255);
  o += 8; for (let k = 0; k < 3; k++) buf.writeInt8(Math.round(n[k] * 127), o + k);
  o += 4; buf.writeUInt16LE(Math.round(uv[0] * 65535), o); buf.writeUInt16LE(Math.round(uv[1] * 65535), o + 2);
  const top = p.slice(3).map((w, k) => [w, k]).sort((a, b) => b[0] - a[0]).slice(0, 4), sum = top.reduce((s, q) => s + q[0], 0);
  const w8 = top.map(([w]) => Math.round((w / sum) * 255)); w8[0] += 255 - w8.reduce((s, q) => s + q, 0);
  o += 4; top.forEach(([, k], q) => { buf[o + q] = k; }); o += 4; w8.forEach((w, q) => { buf[o + q] = w; });
});
index.forEach((v, i) => buf.writeUInt16LE(v, head + vc * 24 + i * 2));
fs.writeFileSync(here('../src/assets/hand.bin'), buf);
console.log('hand.bin', (buf.length / 1024).toFixed(0) + 'KB', 'verts', vc, 'tris', index.length / 3, jointNames.join(' '));
