// Rubik's Cube solver: Kociemba two-phase search tuned for short solutions.
//
// Each cube is attacked from six directions (the cube itself, its inverse, and
// both under whole-cube rotations that move the phase-1 slice axis to RL and
// FB).  For every direction we enumerate phase-1 solutions (orientation fixed,
// slice edges home) in increasing depth; each phase-1 leaf is finished with a
// bounded phase-2 search, and the bound tightens whenever a shorter complete
// solution turns up, so the search is anytime: it keeps the best solution seen
// so far and spends a fixed node budget per cube.  Budgeting by node count
// (never by clock) makes the output byte-for-byte deterministic.
//
// Coordinates: twist 2187, flip 2048, UD-slice 495 (phase 1); corner perm
// 40320, UD-edge perm 40320, slice-edge perm 24 (phase 2).  Pruning tables:
// twist x slice, flip x slice, twist x flip, corner x sliceperm and
// UDedge x sliceperm, all built by BFS at startup into typed arrays.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cubies
// Faces U R F D L B = 0..5.  Corner positions URF UFL ULB UBR DFR DLF DBL DRB,
// edge positions UR UF UL UB DR DF DL DB FR FL BL BR.  A cubie state is
// cp/co/ep/eo: cp[i] is the corner sitting at position i, co[i] which of its
// three facelets carries the U/D colour; likewise ep/eo for edges, eo[i]=0
// when the reference colour (U/D if it has one, else F/B) is on the reference
// facelet of the position.
const FACE = 'URFDLB';
const CF = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
            [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const CC = [[0, 1, 2], [0, 2, 4], [0, 4, 5], [0, 5, 1],
            [3, 2, 1], [3, 4, 2], [3, 5, 4], [3, 1, 5]];
const EF = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
            [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const EC = [[0, 1], [0, 2], [0, 4], [0, 5], [3, 1], [3, 2],
            [3, 4], [3, 5], [2, 1], [2, 4], [5, 4], [5, 1]];

// The six clockwise quarter turns as cubie permutations.
const QUARTER = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

function identity() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
           ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
// State after applying move/state b to state a.
function compose(a, b) {
  const r = identity();
  for (let i = 0; i < 8; i++) { r.cp[i] = a.cp[b.cp[i]]; r.co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { r.ep[i] = a.ep[b.ep[i]]; r.eo[i] = (a.eo[b.ep[i]] + b.eo[i]) & 1; }
  return r;
}
function invert(a) {
  const r = identity();
  for (let i = 0; i < 8; i++) { r.cp[a.cp[i]] = i; r.co[a.cp[i]] = (3 - a.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { r.ep[a.ep[i]] = i; r.eo[a.ep[i]] = a.eo[i]; }
  return r;
}

// 18 moves, index = face*3 + power (0 quarter, 1 half, 2 counter-quarter).
const MOVES = [];
for (let f = 0; f < 6; f++) {
  MOVES.push(QUARTER[f]);
  MOVES.push(compose(QUARTER[f], QUARTER[f]));
  MOVES.push(compose(MOVES[f * 3 + 1], QUARTER[f]));
}
const MOVE_NAME = [];
for (let f = 0; f < 6; f++) for (const s of ['', '2', "'"]) MOVE_NAME.push(FACE[f] + s);
// Phase-2 moves: U/D any power, half turns of R F L B.
const P2 = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

function faceletsToCubie(s) {
  const col = [];
  for (let i = 0; i < 54; i++) col.push(FACE.indexOf(s[i]));
  const cub = identity();
  for (let i = 0; i < 8; i++) {
    const a = col[CF[i][0]], b = col[CF[i][1]], c = col[CF[i][2]];
    for (let j = 0; j < 8; j++) {
      const cc = CC[j];
      if ((cc[0] === a || cc[1] === a || cc[2] === a) &&
          (cc[0] === b || cc[1] === b || cc[2] === b) &&
          (cc[0] === c || cc[1] === c || cc[2] === c)) { cub.cp[i] = j; break; }
    }
    cub.co[i] = (a === 0 || a === 3) ? 0 : (b === 0 || b === 3) ? 1 : 2;
  }
  for (let i = 0; i < 12; i++) {
    const a = col[EF[i][0]], b = col[EF[i][1]];
    for (let j = 0; j < 12; j++) {
      const ec = EC[j];
      if ((ec[0] === a && ec[1] === b) || (ec[0] === b && ec[1] === a)) { cub.ep[i] = j; break; }
    }
    cub.eo[i] = a === EC[cub.ep[i]][0] ? 0 : 1;
  }
  return cub;
}

// Whole-cube rotations, built geometrically: a position's coordinates are the
// sum of its face normals; rotating the cube sends each cubie to the position
// with rotated coordinates, its reference sticker pointing along the rotated
// normal.  x turns like R, z turns like F.
const NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
function rotation(rot) {
  const r = identity();
  const posOf = (coords, table) => {
    for (let i = 0; i < table.length; i++) {
      const c = [0, 0, 0];
      for (const f of table[i]) { c[0] += NORMAL[f][0]; c[1] += NORMAL[f][1]; c[2] += NORMAL[f][2]; }
      if (c[0] === coords[0] && c[1] === coords[1] && c[2] === coords[2]) return i;
    }
    return -1;
  };
  for (let i = 0; i < 8; i++) {
    const c = [0, 0, 0];
    for (const f of CC[i]) { c[0] += NORMAL[f][0]; c[1] += NORMAL[f][1]; c[2] += NORMAL[f][2]; }
    const j = posOf(rot(c), CC);
    r.cp[j] = i;
    const n = rot(NORMAL[CC[i][0]]);
    for (let k = 0; k < 3; k++) if (NORMAL[CC[j][k]].join() === n.join()) r.co[j] = k;
  }
  for (let i = 0; i < 12; i++) {
    const c = [0, 0, 0];
    for (const f of EC[i]) { c[0] += NORMAL[f][0]; c[1] += NORMAL[f][1]; c[2] += NORMAL[f][2]; }
    const j = posOf(rot(c), EC);
    r.ep[j] = i;
    const n = rot(NORMAL[EC[i][0]]);
    r.eo[j] = NORMAL[EC[j][0]].join() === n.join() ? 0 : 1;
  }
  return r;
}
const ROT_X = rotation(([x, y, z]) => [x, z, -y]);
const ROT_Z = rotation(([x, y, z]) => [y, -x, z]);

// ------------------------------------------------------------ coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POP = new Uint8Array(256);
for (let i = 1; i < 256; i++) POP[i] = POP[i >> 1] + (i & 1);
function permCode(p, n) {
  let code = 0, mask = 0;
  for (let i = 0; i < n; i++) {
    code += (p[i] - POP[mask & ((1 << p[i]) - 1)]) * FACT[n - 1 - i];
    mask |= 1 << p[i];
  }
  return code;
}
function permDecode(code, n, out) {
  const used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    let k = (code / FACT[n - 1 - i]) | 0;
    code -= k * FACT[n - 1 - i];
    for (let v = 0; v < n; v++) if (!used[v]) { if (k === 0) { out[i] = v; used[v] = true; break; } k--; }
  }
  return out;
}
const CHOOSE = [];
for (let n = 0; n < 13; n++) { CHOOSE.push([]); for (let k = 0; k < 5; k++) CHOOSE[n].push(k === 0 ? 1 : (CHOOSE[n - 1]?.[k - 1] ?? 0) + (CHOOSE[n - 1]?.[k] ?? 0)); }
function sliceCode(ep) {
  let code = 0, k = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) { code += CHOOSE[i][k + 1]; k++; }
  return code;
}
const SLICE_GOAL = 494; // slice edges in positions 8..11
function twistCode(co) { let c = 0, p = 1; for (let i = 0; i < 7; i++) { c += co[i] * p; p *= 3; } return c; }
function flipCode(eo) { let c = 0; for (let i = 0; i < 11; i++) c |= eo[i] << i; return c; }

// Move tables, flat [coord * stride + move].
const twistMove = new Int32Array(2187 * 18);
const flipMove = new Int32Array(2048 * 18);
const sliceMove = new Int32Array(495 * 18);
const cornerMove = new Int32Array(40320 * 10);
const udEdgeMove = new Int32Array(40320 * 10);
const slicePermMove = new Int32Array(24 * 10);
const cornerMove18 = new Int32Array(40320 * 18);
let cornerMin;

function buildMoveTables() {
  const co = new Array(8), eo = new Array(12), ep = new Array(12), cp = new Array(8);
  for (let t = 0; t < 2187; t++) {
    let x = t, sum = 0;
    for (let i = 0; i < 7; i++) { co[i] = x % 3; sum += co[i]; x = (x / 3) | 0; }
    co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m], nco = new Array(8);
      for (let i = 0; i < 8; i++) nco[i] = (co[mv.cp[i]] + mv.co[i]) % 3;
      twistMove[t * 18 + m] = twistCode(nco);
    }
  }
  for (let t = 0; t < 2048; t++) {
    let sum = 0;
    for (let i = 0; i < 11; i++) { eo[i] = (t >> i) & 1; sum += eo[i]; }
    eo[11] = sum & 1;
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m], neo = new Array(12);
      for (let i = 0; i < 12; i++) neo[i] = eo[mv.ep[i]] ^ mv.eo[i];
      flipMove[t * 18 + m] = flipCode(neo);
    }
  }
  for (let s = 0; s < 495; s++) {
    // decode combination: positions of the four slice edges
    const pos = [];
    let rest = s;
    for (let k = 4; k >= 1; k--) {
      let p = k - 1;
      while (CHOOSE[p + 1][k] <= rest) p++;
      pos.unshift(p);
      rest -= CHOOSE[p][k];
    }
    let ud = 0, sl = 8;
    for (let i = 0; i < 12; i++) ep[i] = pos.includes(i) ? sl++ : ud++;
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m], nep = new Array(12);
      for (let i = 0; i < 12; i++) nep[i] = ep[mv.ep[i]];
      sliceMove[s * 18 + m] = sliceCode(nep);
    }
  }
  const perm = new Array(8);
  for (let c = 0; c < 40320; c++) {
    permDecode(c, 8, perm);
    for (let j = 0; j < 10; j++) {
      const mv = MOVES[P2[j]], ncp = new Array(8), nep = new Array(8);
      for (let i = 0; i < 8; i++) { ncp[i] = perm[mv.cp[i]]; nep[i] = perm[mv.ep[i]]; }
      cornerMove[c * 10 + j] = permCode(ncp, 8);
      udEdgeMove[c * 10 + j] = permCode(nep, 8);
    }
  }
  for (let c = 0; c < 40320; c++) {
    permDecode(c, 8, perm);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m], ncp = new Array(8);
      for (let i = 0; i < 8; i++) ncp[i] = perm[mv.cp[i]];
      cornerMove18[c * 18 + m] = permCode(ncp, 8);
    }
  }
  const q = new Array(4);
  for (let c = 0; c < 24; c++) {
    permDecode(c, 4, q);
    for (let i = 0; i < 12; i++) ep[i] = i < 8 ? i : 8 + q[i - 8];
    for (let j = 0; j < 10; j++) {
      const mv = MOVES[P2[j]], nq = new Array(4);
      for (let i = 0; i < 4; i++) nq[i] = ep[mv.ep[8 + i]] - 8;
      slicePermMove[c * 10 + j] = permCode(nq, 4);
    }
  }
}

// BFS pruning tables.  table[a * sizeB + b], moves given as [moveTableA,
// strideA, moveTableB, strideB, moveList] where moveList indexes both tables.
function bfsPrune(sizeA, sizeB, goalA, goalB, tabA, strideA, tabB, strideB, moveIdx) {
  const table = new Int8Array(sizeA * sizeB).fill(-1);
  const queue = new Int32Array(sizeA * sizeB);
  let head = 0, tail = 0;
  const start = goalA * sizeB + goalB;
  table[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0, b = cur - a * sizeB;
    const d = table[cur] + 1;
    const baseA = a * strideA, baseB = b * strideB;
    for (let k = 0; k < moveIdx.length; k++) {
      const m = moveIdx[k];
      const nxt = tabA[baseA + m] * sizeB + tabB[baseB + m];
      if (table[nxt] < 0) { table[nxt] = d; queue[tail++] = nxt; }
    }
  }
  return table;
}

const ALL18 = [...Array(18).keys()];
const ALL10 = [...Array(10).keys()];
let prunTwistSlice, prunFlipSlice, prunTwistFlip, prunCornerSP, prunEdgeSP;
function buildTables() {
  buildMoveTables();
  prunTwistSlice = bfsPrune(2187, 495, 0, SLICE_GOAL, twistMove, 18, sliceMove, 18, ALL18);
  prunFlipSlice = bfsPrune(2048, 495, 0, SLICE_GOAL, flipMove, 18, sliceMove, 18, ALL18);
  prunTwistFlip = bfsPrune(2187, 2048, 0, 0, twistMove, 18, flipMove, 18, ALL18);
  prunCornerSP = bfsPrune(40320, 24, 0, 0, cornerMove, 10, slicePermMove, 10, ALL10);
  prunEdgeSP = bfsPrune(40320, 24, 0, 0, udEdgeMove, 10, slicePermMove, 10, ALL10);
  cornerMin = new Int8Array(40320);
  for (let c = 0; c < 40320; c++) {
    let mn = 99;
    for (let sp = 0; sp < 24; sp++) mn = Math.min(mn, prunCornerSP[c * 24 + sp]);
    cornerMin[c] = mn;
  }
}

// ---------------------------------------------------------------- search
// Per-cube node budget, split across search directions and phase-1 depth
// stages.  Calibrated so ten cubes plus table generation stay near a third
// of the 60 s wall on this machine, leaving room for a slower sandbox and a
// harder final set.  Budgeting by node count (never by clock) makes the
// output byte-for-byte deterministic.
const NODE_BUDGET = 3600000;
// Phase-2 node cap per phase-1 leaf: leaves are plentiful, so abandon a leaf
// whose phase-2 search drags and move on to the next one.
const LEAF_CAP = 4000;

const MOVE_FACE = new Int8Array(18);
for (let m = 0; m < 18; m++) MOVE_FACE[m] = (m / 3) | 0;
// Moves allowed after each previous face (canonical order: no face twice,
// opposite faces only as U<D, R<L, F<B).  Phase-1 list puts the
// slice/orientation faces first and U/D last; phase-2 list holds indices
// into P2.
const P1_ALLOWED = [];
const P2_ALLOWED = [];
for (let prev = -1; prev < 6; prev++) {
  const l1 = [], l2 = [];
  for (const m of [3, 4, 5, 12, 13, 14, 6, 7, 8, 15, 16, 17, 0, 1, 2, 9, 10, 11]) {
    const face = MOVE_FACE[m];
    if (face !== prev && face !== prev - 3) l1.push(m);
  }
  for (let j = 0; j < 10; j++) {
    const face = MOVE_FACE[P2[j]];
    if (face !== prev && face !== prev - 3) l2.push(j);
  }
  P1_ALLOWED.push(Int8Array.from(l1));
  P2_ALLOWED.push(Int8Array.from(l2));
}

function phase1Est(twist, flip, slice) {
  return Math.max(prunTwistSlice[twist * 495 + slice],
                  prunFlipSlice[flip * 495 + slice],
                  prunTwistFlip[twist * 2048 + flip]);
}

// Move-map for a conjugated cube r^-1 g r: a solution move m there is
// r m r^-1 on the original cube; find which face turn that is by matching
// cubie states.
function conjugateMap(r) {
  const rInv = invert(r);
  const map = [];
  for (let m = 0; m < 18; m++) {
    const conj = compose(compose(r, MOVES[m]), rInv);
    for (let n = 0; n < 18; n++) {
      if (MOVES[n].cp.join() === conj.cp.join() && MOVES[n].co.join() === conj.co.join() &&
          MOVES[n].ep.join() === conj.ep.join() && MOVES[n].eo.join() === conj.eo.join()) {
        map.push(n);
        break;
      }
    }
  }
  return map;
}
const MAP_X = conjugateMap(ROT_X);
const MAP_Z = conjugateMap(ROT_Z);
const revInv = (moves) => moves.slice().reverse().map((m) => MOVE_FACE[m] * 3 + (2 - (m % 3)));

function solve(cub) {
  // local aliases: the hot loops below run several times faster on closure
  // variables than on module globals
  const tM = twistMove, fM = flipMove, sM = sliceMove, cM = cornerMove18;
  const pTS = prunTwistSlice, pFS = prunFlipSlice, pTF = prunTwistFlip;
  const pCSP = prunCornerSP, pESP = prunEdgeSP, cMin = cornerMin;
  const cornerM = cornerMove, udEdgeM = udEdgeMove, spM = slicePermMove;
  const allowed1 = P1_ALLOWED, allowed2 = P2_ALLOWED, faceOf = MOVE_FACE;

  let bestLen = 21, bestMoves = null;
  let nodes = 0, nodeLimit = 0, aborted = false, leafNodes = 0;
  let initCub = cub, toOriginal = (moves) => moves, phase1Depth = 0;
  const stack1 = new Int8Array(20), stack2 = new Int8Array(20);
  const leafCp = new Int8Array(8), leafCo = new Int8Array(8);
  const leafEp = new Int8Array(12), leafEo = new Int8Array(12);
  const tmpCp = new Int8Array(8), tmpCo = new Int8Array(8);
  const tmpEp = new Int8Array(12), tmpEo = new Int8Array(12);
  const p2Order = Array.from({ length: 24 }, () => new Int32Array(50));

  function recordSolution(totalDepth) {
    const raw = Array.from(stack1.subarray(0, phase1Depth))
      .concat(Array.from(stack2.subarray(0, totalDepth - phase1Depth)));
    const moves = toOriginal(raw);
    // merge adjacent turns of the same face (can arise at the phase boundary)
    const out = [];
    for (const m of moves) {
      const face = faceOf[m];
      let exp = (m % 3) + 1;
      while (out.length && faceOf[out[out.length - 1]] === face) {
        exp = (exp + (out.pop() % 3) + 1) % 4;
        if (exp === 0) break;
      }
      if (exp !== 0) out.push(face * 3 + exp - 1);
    }
    if (out.length < bestLen) { bestLen = out.length; bestMoves = out; }
  }

  function phase2(corner, udEdge, sp, rem, prevFace, depth) {
    if (corner === 0 && udEdge === 0 && sp === 0) {
      recordSolution(phase1Depth + depth);
      return true;
    }
    if (rem === 0) return false;
    if (Math.max(pCSP[corner * 24 + sp], pESP[udEdge * 24 + sp]) > rem) return false;
    // candidate moves with child coordinates, insertion-sorted by estimate
    const row = p2Order[depth];
    let cnt = 0;
    const list = allowed2[prevFace + 1];
    for (let i = 0; i < list.length; i++) {
      const j = list[i];
      const c2 = cornerM[corner * 10 + j];
      const e2 = udEdgeM[udEdge * 10 + j];
      const s2 = spM[sp * 10 + j];
      const est2 = Math.max(pCSP[c2 * 24 + s2], pESP[e2 * 24 + s2]);
      if (est2 >= rem) continue;
      let k = cnt++;
      while (k > 0 && row[(k - 1) * 5] > est2) {
        row.copyWithin(k * 5, (k - 1) * 5, k * 5);
        k--;
      }
      row[k * 5] = est2; row[k * 5 + 1] = j; row[k * 5 + 2] = c2;
      row[k * 5 + 3] = e2; row[k * 5 + 4] = s2;
    }
    for (let k = 0; k < cnt; k++) {
      if (++nodes > nodeLimit) { aborted = true; return false; }
      if (++leafNodes > LEAF_CAP) return false;
      const j = row[k * 5 + 1];
      stack2[depth] = P2[j];
      if (phase2(row[k * 5 + 2], row[k * 5 + 3], row[k * 5 + 4],
                 rem - 1, faceOf[P2[j]], depth + 1)) return true;
      if (aborted) return false;
    }
    return false;
  }

  function phase1Leaf(corner) {
    const bound2 = bestLen - 1 - phase1Depth;
    if (cMin[corner] > bound2) return;
    leafCp.set(initCub.cp); leafCo.set(initCub.co);
    leafEp.set(initCub.ep); leafEo.set(initCub.eo);
    for (let i = 0; i < phase1Depth; i++) {
      const mv = MOVES[stack1[i]];
      for (let k = 0; k < 8; k++) { tmpCp[k] = leafCp[mv.cp[k]]; tmpCo[k] = (leafCo[mv.cp[k]] + mv.co[k]) % 3; }
      for (let k = 0; k < 12; k++) { tmpEp[k] = leafEp[mv.ep[k]]; tmpEo[k] = leafEo[mv.ep[k]] ^ mv.eo[k]; }
      leafCp.set(tmpCp); leafCo.set(tmpCo); leafEp.set(tmpEp); leafEo.set(tmpEo);
    }
    const udEdge = permCode(leafEp.subarray(0, 8), 8);
    const sp = permCode([leafEp[8] - 8, leafEp[9] - 8, leafEp[10] - 8, leafEp[11] - 8], 4);
    if (Math.max(pCSP[corner * 24 + sp], pESP[udEdge * 24 + sp]) > bound2) return;
    leafNodes = 0;
    phase2(corner, udEdge, sp, bound2, -1, 0);
  }

  // Candidates are tried in order of increasing corner-permutation distance
  // (a phase-2 difficulty proxy), so leaves that finish short come first.
  const p1Order = Array.from({ length: 16 }, () => new Int32Array(18 * 6));
  function phase1(twist, flip, slice, corner, rem, prevFace, depth) {
    if (rem === 0) { phase1Leaf(corner); return; }
    const list = allowed1[prevFace + 1];
    const twB = twist * 18, flB = flip * 18, slB = slice * 18, coB = corner * 18;
    const rem1 = rem - 1;
    const row = p1Order[depth];
    let cnt = 0;
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      const t2 = tM[twB + m];
      const s2 = sM[slB + m];
      if (pTS[t2 * 495 + s2] > rem1) continue;
      const f2 = fM[flB + m];
      if (pFS[f2 * 495 + s2] > rem1) continue;
      if (pTF[t2 * 2048 + f2] > rem1) continue;
      const c2 = cM[coB + m];
      const key = cMin[c2];
      let k = cnt++;
      while (k > 0 && row[(k - 1) * 6] > key) {
        row.copyWithin(k * 6, (k - 1) * 6, k * 6);
        k--;
      }
      row[k * 6] = key; row[k * 6 + 1] = m; row[k * 6 + 2] = t2;
      row[k * 6 + 3] = f2; row[k * 6 + 4] = s2; row[k * 6 + 5] = c2;
    }
    for (let k = 0; k < cnt; k++) {
      if (++nodes > nodeLimit) { aborted = true; return; }
      const m = row[k * 6 + 1];
      stack1[depth] = m;
      phase1(row[k * 6 + 2], row[k * 6 + 3], row[k * 6 + 4], row[k * 6 + 5],
             rem1, faceOf[m], depth + 1);
      if (aborted) return;
    }
  }

  function searchDirection(dirCub, transform, budget, d1From, d1To) {
    initCub = dirCub;
    toOriginal = transform;
    nodes = 0;
    nodeLimit = budget;
    aborted = false;
    const twist = twistCode(dirCub.co), flip = flipCode(dirCub.eo), slice = sliceCode(dirCub.ep);
    const lb1 = phase1Est(twist, flip, slice);
    const corner = permCode(dirCub.cp, 8);
    for (let d1 = Math.max(lb1, d1From); d1 <= d1To && d1 < bestLen; d1++) {
      phase1Depth = d1;
      phase1(twist, flip, slice, corner, d1, -1, 0);
      if (aborted) break;
    }
    return nodes;
  }

  // Six search directions: the cube, its inverse, and both under rotations
  // that move the phase-1 slice axis to RL and FB.
  const directions = [];
  for (const [rot, map] of [[null, null], [ROT_X, MAP_X], [ROT_Z, MAP_Z]]) {
    const g = rot ? compose(compose(invert(rot), cub), rot) : cub;
    const faceMap = map ? (moves) => moves.map((m) => map[m]) : (moves) => moves;
    directions.push([g, faceMap]);
    directions.push([invert(g), (moves) => faceMap(revInv(moves))]);
  }
  let lowerBound = 0;
  for (const [g] of directions) {
    lowerBound = Math.max(lowerBound,
      phase1Est(twistCode(g.co), flipCode(g.eo), sliceCode(g.ep)));
  }

  // Stages by phase-1 depth: shallow enumerations complete cheaply in every
  // direction first; deeper stages (long phase 1, short phase 2) are where
  // the shortest totals hide, and get most of the budget.
  const stages = [[0, 12, 0.1], [13, 13, 0.45], [14, 14, 0.45]];
  let budgetLeft = NODE_BUDGET;
  for (const [d1From, d1To, frac] of stages) {
    if (bestLen <= 14 || bestLen <= lowerBound || budgetLeft <= 0) break;
    if (d1From > bestLen - 4) continue;
    let stageBudget = Math.min(budgetLeft, Math.ceil(NODE_BUDGET * frac));
    for (let i = 0; i < directions.length; i++) {
      if (bestLen <= 14 || stageBudget <= 0) break;
      const share = Math.ceil(stageBudget / (directions.length - i));
      const used = Math.min(
        searchDirection(directions[i][0], directions[i][1], share, d1From, d1To), share);
      stageBudget -= used;
      budgetLeft -= used;
    }
  }
  // Nothing at 20 or under (very rare); widen the bound and search again,
  // with the fallback itself node-capped so the wall stays bounded.
  for (const widened of [23, 26]) {
    if (bestMoves) break;
    bestLen = widened;
    let left = NODE_BUDGET;
    for (let i = 0; i < directions.length && !bestMoves && left > 0; i++) {
      const share = Math.ceil(left / (directions.length - i));
      left -= Math.min(searchDirection(directions[i][0], directions[i][1], share, 0, 14), share);
    }
  }
  return bestMoves ?? [];
}

// ------------------------------------------------------------------- main
buildTables();
const inDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(inDir).sort()) {
  const facelets = readFileSync(join(inDir, id, 'cube.txt'), 'utf8').trim();
  const moves = solve(faceletsToCubie(facelets));
  mkdirSync(join(outDir, id), { recursive: true });
  writeFileSync(join(outDir, id, 'solution.txt'),
                moves.map((m) => MOVE_NAME[m]).join(' ') + '\n');
}
