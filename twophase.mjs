// Two-phase Rubik's Cube solver (Kociemba's algorithm, derived from cubejs 1.3.2, MIT).
// Features:
// - 16-fold D4h symmetry-reduced FlipSlice x Twist Phase-1 pruning table (64,430 x 2,187,
//   4-bit packed = 70.5 MB, exact for depths 0..9 and >=10 for 10..12, built in ~2.4s).
// - Compact Uint16Array move tables and 10-move Phase-2 tables.
// - Pre-pruning, togo===1 short-circuits, and incremental Phase-2 prefix caching.
// - Interleaved lockstep multi-view search across 3 axes x {normal, inverse} = 6 views.
// Deterministic: counts nodes, never reads the clock.

import { BASIC, Cube, FACES } from './cube.mjs';

// ---------------------------------------------------------------- coordinates

const Cnk = (n, k) => {
  if (n < k) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) {
    s *= i;
    s /= j;
  }
  return s;
};
const factorial = (n) => {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
};
const rotateLeft = (a, l, r) => {
  const t = a[l];
  for (let i = l; i < r; i++) a[i] = a[i + 1];
  a[r] = t;
};
const rotateRight = (a, l, r) => {
  const t = a[r];
  for (let i = r; i > l; i--) a[i] = a[i - 1];
  a[l] = t;
};

function permutationIndex(corners, start, end, fromEnd = false) {
  const maxOur = end - start;
  const maxB = factorial(maxOur + 1);
  const maxAll = corners ? 7 : 11;
  const name = corners ? 'cp' : 'ep';
  const our = new Int8Array(maxOur + 1);
  return {
    set(cube, index) {
      for (let i = 0; i <= maxOur; i++) our[i] = i + start;
      let b = index % maxB;
      let a = (index / maxB) | 0;
      const perm = cube[name];
      for (let i = 0; i <= maxAll; i++) perm[i] = -1;
      for (let j = 1; j <= maxOur; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) {
          rotateRight(our, 0, j);
          k--;
        }
      }
      let x = maxOur;
      if (fromEnd) {
        for (let j = 0; j <= maxAll; j++) {
          const c = Cnk(maxAll - j, x + 1);
          if (a - c >= 0) {
            perm[j] = our[maxOur - x];
            a -= c;
            x--;
          }
        }
      } else {
        for (let j = maxAll; j >= 0; j--) {
          const c = Cnk(j, x + 1);
          if (a - c >= 0) {
            perm[j] = our[x];
            a -= c;
            x--;
          }
        }
      }
      return cube;
    },
    get(cube) {
      const perm = cube[name];
      for (let i = 0; i <= maxOur; i++) our[i] = -1;
      let a = 0;
      let b = 0;
      let x = 0;
      if (fromEnd) {
        for (let j = maxAll; j >= 0; j--) {
          if (start <= perm[j] && perm[j] <= end) {
            a += Cnk(maxAll - j, x + 1);
            our[maxOur - x] = perm[j];
            x++;
          }
        }
      } else {
        for (let j = 0; j <= maxAll; j++) {
          if (start <= perm[j] && perm[j] <= end) {
            a += Cnk(j, x + 1);
            our[x] = perm[j];
            x++;
          }
        }
      }
      for (let j = maxOur; j >= 0; j--) {
        let k = 0;
        while (our[j] !== start + j) {
          rotateLeft(our, 0, j);
          k++;
        }
        b = (j + 1) * b + k;
      }
      return a * maxB + b;
    },
  };
}

const COORD = {
  twist: {
    set(cube, twist) {
      let parity = 0;
      for (let i = 6; i >= 0; i--) {
        const ori = twist % 3;
        twist = (twist / 3) | 0;
        cube.co[i] = ori;
        parity += ori;
      }
      cube.co[7] = (3 - (parity % 3)) % 3;
      return cube;
    },
    get(cube) {
      let v = 0;
      for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i];
      return v;
    },
  },
  flip: {
    set(cube, flip) {
      let parity = 0;
      for (let i = 10; i >= 0; i--) {
        const ori = flip & 1;
        flip >>>= 1;
        cube.eo[i] = ori;
        parity ^= ori;
      }
      cube.eo[11] = parity;
      return cube;
    },
    get(cube) {
      let v = 0;
      for (let i = 0; i <= 10; i++) v = (v << 1) | cube.eo[i];
      return v;
    },
  },
  URFtoDLF: permutationIndex(true, 0, 5),
  URtoUL: permutationIndex(false, 0, 2),
  UBtoDF: permutationIndex(false, 3, 5),
  URtoDF: permutationIndex(false, 0, 5),
  FRtoBR: permutationIndex(false, 8, 11, true),
};

const cornerParity = (cube) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s & 1;
};

// ---------------------------------------------------------------- constants & move masks

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FRtoBR = 11880;
const N_SLICE1 = 495;
const N_SLICE2 = 24;
const N_URFtoDLF = 20160;
const N_URtoDF = 20160;
const N_URtoUL = 1320;
const N_UBtoDF = 1320;
const N_PARITY = 2;
const N_FLIPSLICE_SYM = 64430;

const MOVE_FACE = Int8Array.from({ length: 18 }, (_, m) => (m / 3) | 0);
const PARITY_FLIP = Uint8Array.from([1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1]);

/** Phase 2 moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
const MOVES2 = Int8Array.from([0, 1, 2, 4, 7, 9, 10, 11, 13, 16]);
const MOVE2_FACE = Int8Array.from([0, 0, 0, 1, 2, 3, 3, 3, 4, 5]);
const PARITY_FLIP2 = Uint8Array.from([1, 0, 1, 0, 0, 1, 0, 1, 0, 0]);
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

/** Allowed moves after face `last` (6 = start). */
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) {
    if (last === 6 || (face !== last && face !== last - 3)) {
      for (let p = 0; p < 3; p++) out.push(face * 3 + p);
    }
  }
  return Int8Array.from(out);
});

/** Allowed final moves of Phase 1 (must not be in MOVES2). */
const NEXT1_END = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) {
    if (last === 6 || (face !== last && face !== last - 3)) {
      for (let p = 0; p < 3; p++) {
        const m = face * 3 + p;
        if (!IN_MOVES2[m]) out.push(m);
      }
    }
  }
  return Int8Array.from(out);
});

/** Allowed compact Phase-2 move indices (0..9) after face `last` (6 = start). */
const NEXT2 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let m2 = 0; m2 < 10; m2++) {
    const face = MOVE2_FACE[m2];
    if (last === 6 || (face !== last && face !== last - 3)) out.push(m2);
  }
  return Int8Array.from(out);
});

// ---------------------------------------------------------------- table builders

const T = {};

function moveTable18(corners, coord, size) {
  const table = new Uint16Array(size * 18);
  const cube = new Cube();
  const c = COORD[coord];
  if (corners) {
    for (let i = 0; i < size; i++) {
      c.set(cube, i);
      const base = i * 18;
      for (let j = 0; j < 6; j++) {
        const bj = BASIC[j];
        const fBase = base + j * 3;
        cube.cornerMultiply(bj); table[fBase] = c.get(cube);
        cube.cornerMultiply(bj); table[fBase + 1] = c.get(cube);
        cube.cornerMultiply(bj); table[fBase + 2] = c.get(cube);
        cube.cornerMultiply(bj);
      }
    }
  } else {
    for (let i = 0; i < size; i++) {
      c.set(cube, i);
      const base = i * 18;
      for (let j = 0; j < 6; j++) {
        const bj = BASIC[j];
        const fBase = base + j * 3;
        cube.edgeMultiply(bj); table[fBase] = c.get(cube);
        cube.edgeMultiply(bj); table[fBase + 1] = c.get(cube);
        cube.edgeMultiply(bj); table[fBase + 2] = c.get(cube);
        cube.edgeMultiply(bj);
      }
    }
  }
  return table;
}

function moveTablePhase2Edge(coord, size) {
  const table = new Uint16Array(size * 10);
  const cube = new Cube();
  const c = COORD[coord];
  const B0 = BASIC[0], B1 = BASIC[1], B2 = BASIC[2], B3 = BASIC[3], B4 = BASIC[4], B5 = BASIC[5];
  for (let i = 0; i < size; i++) {
    c.set(cube, i);
    const base = i * 10;
    cube.edgeMultiply(B0); table[base + 0] = c.get(cube);
    cube.edgeMultiply(B0); table[base + 1] = c.get(cube);
    cube.edgeMultiply(B0); table[base + 2] = c.get(cube);
    cube.edgeMultiply(B0);
    cube.edgeMultiply(B1); cube.edgeMultiply(B1); table[base + 3] = c.get(cube);
    cube.edgeMultiply(B1); cube.edgeMultiply(B1);
    cube.edgeMultiply(B2); cube.edgeMultiply(B2); table[base + 4] = c.get(cube);
    cube.edgeMultiply(B2); cube.edgeMultiply(B2);
    cube.edgeMultiply(B3); table[base + 5] = c.get(cube);
    cube.edgeMultiply(B3); table[base + 6] = c.get(cube);
    cube.edgeMultiply(B3); table[base + 7] = c.get(cube);
    cube.edgeMultiply(B3);
    cube.edgeMultiply(B4); cube.edgeMultiply(B4); table[base + 8] = c.get(cube);
    cube.edgeMultiply(B4); cube.edgeMultiply(B4);
    cube.edgeMultiply(B5); cube.edgeMultiply(B5); table[base + 9] = c.get(cube);
    cube.edgeMultiply(B5); cube.edgeMultiply(B5);
  }
  return table;
}

function compactPhase2Table(table18, size) {
  const out = new Uint16Array(size * 10);
  for (let i = 0; i < size; i++) {
    const src = i * 18;
    const dst = i * 10;
    for (let m2 = 0; m2 < 10; m2++) out[dst + m2] = table18[src + MOVES2[m2]];
  }
  return out;
}

function buildPhase1PairPruning(size, nB, moveA, moveB, queue) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const idx = queue[head++];
    const nd = table[idx] + 1;
    const b = idx % nB;
    const a = (idx - b) / nB;
    const aOff = a * 18;
    const bOff = b * 18;
    for (let m = 0; m < 18; m++) {
      const next = moveA[aOff + m] * nB + moveB[bOff + m];
      if (table[next] === 255) {
        table[next] = nd;
        queue[tail++] = next;
      }
    }
  }
  return table;
}

function buildPhase2Pruning(size, moveA2, frtobr2, queue) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const idx = queue[head++];
    const nd = table[idx] + 1;
    const parity = idx & 1;
    const half = idx >>> 1;
    const slice = half % N_SLICE2;
    const a = (half - slice) / N_SLICE2;
    const aOff = a * 10;
    const sOff = slice * 10;
    for (let m2 = 0; m2 < 10; m2++) {
      const next = ((moveA2[aOff + m2] * N_SLICE2 + frtobr2[sOff + m2]) << 1) | (parity ^ PARITY_FLIP2[m2]);
      if (table[next] === 255) {
        table[next] = nd;
        queue[tail++] = next;
      }
    }
  }
  return table;
}

/**
 * Builds the 16-fold D4h symmetry-reduced FlipSlice x Twist Phase-1 pruning table:
 * 64,430 FlipSlice symmetry classes x 2,187 Twist values = 140,908,410 states,
 * 4 bits/state (70.45 MB). Exact for depths 0..9; unmarked (15) means >= 10.
 */
function buildFlipSliceTwistPruning(twistMove, flipMove, sliceMove, queue) {
  // Build the 16 D4h symmetries via 3D sticker coordinates (handles mirrors automatically).
  const S = [];
  const add = (x, y, z) => S.push({ i: S.length, x, y, z });
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) add(c - 1, 3, r - 1);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) add(3, 1 - r, 1 - c);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) add(c - 1, 1 - r, 3);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) add(c - 1, -3, 1 - r);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) add(-3, 1 - r, c - 1);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) add(1 - c, 1 - r, -3);
  const at = new Map(S.map((s) => [`${s.x},${s.y},${s.z}`, s.i]));
  const permOf = (fn) => S.map((s) => { const [x, y, z] = fn(s.x, s.y, s.z); return at.get(`${x},${y},${z}`); });
  const compose = (a, b) => a.map((i) => b[i]);
  const ID = Array.from({ length: 54 }, (_, i) => i);
  const PF2 = permOf((x, y, z) => [-x, -y, z]);
  const PU4 = permOf((x, y, z) => [-z, y, x]);
  const PLR2 = permOf((x, y, z) => [-x, y, z]);

  const syms = [];
  for (let a = 0; a < 2; a++) {
    const pa = a ? PF2 : ID;
    for (let b = 0; b < 4; b++) {
      let pb = pa;
      for (let k = 0; k < b; k++) pb = compose(pb, PU4);
      for (let c = 0; c < 2; c++) {
        const pc = c ? compose(pb, PLR2) : pb;
        const src = new Array(54);
        for (let i = 0; i < 54; i++) src[pc[i]] = i;
        const placed = new Array(6);
        for (let f = 0; f < 6; f++) placed[f] = (src[9 * f + 4] / 9) | 0;
        const colorMap = new Array(6);
        for (let d = 0; d < 6; d++) colorMap[placed[d]] = d;
        syms.push({ perm: pc, src, colorMap, reflect: c });
      }
    }
  }

  const keyToSym = new Map(syms.map((s, i) => [s.perm.join(','), i]));
  const symInv = new Uint8Array(16);
  for (let s = 0; s < 16; s++) {
    const inv = new Array(54);
    for (let i = 0; i < 54; i++) inv[syms[s].perm[i]] = i;
    symInv[s] = keyToSym.get(inv.join(','));
  }

  const reori = (f, s) => {
    let o = '';
    for (let j = 0; j < 54; j++) o += FACES[s.colorMap[FACES.indexOf(f[s.src[j]])]];
    return o;
  };

  // Extract corner & edge slot permutations for each of the 16 symmetries.
  const symCornerPos = Array.from({ length: 16 }, () => new Uint8Array(8));
  const symEdgePos = Array.from({ length: 16 }, () => new Uint8Array(12));
  for (let s = 0; s < 16; s++) {
    for (let i = 0; i < 8; i++) {
      const c1 = new Cube(); c1.co[i] = 1; c1.co[(i + 1) % 8] = 2;
      const c2 = new Cube(); c2.co[i] = 1; c2.co[(i + 2) % 8] = 2;
      const r1 = Cube.fromFacelets(reori(c1.toFacelets(), syms[s]));
      const r2 = Cube.fromFacelets(reori(c2.toFacelets(), syms[s]));
      for (let k = 0; k < 8; k++) if (r1.co[k] !== 0 && r2.co[k] !== 0) { symCornerPos[s][i] = k; break; }
    }
    for (let i = 0; i < 12; i++) {
      const c1 = new Cube(); c1.eo[i] = 1; c1.eo[(i + 1) % 12] = 1;
      const c2 = new Cube(); c2.eo[i] = 1; c2.eo[(i + 2) % 12] = 1;
      const r1 = Cube.fromFacelets(reori(c1.toFacelets(), syms[s]));
      const r2 = Cube.fromFacelets(reori(c2.toFacelets(), syms[s]));
      for (let k = 0; k < 12; k++) if (r1.eo[k] === 1 && r2.eo[k] === 1) { symEdgePos[s][i] = k; break; }
    }
  }

  // Twist conjugation table: twistConj[(twist << 4) | s]
  const twistConj = new Uint16Array(N_TWIST * 16);
  const co = new Uint8Array(8);
  const co2 = new Uint8Array(8);
  for (let t = 0; t < N_TWIST; t++) {
    let x = t, p = 0;
    for (let i = 6; i >= 0; i--) { const o = x % 3; x = (x / 3) | 0; co[i] = o; p += o; }
    co[7] = (3 - (p % 3)) % 3;
    for (let s = 0; s < 16; s++) {
      const map = symCornerPos[s];
      const ref = syms[s].reflect;
      for (let i = 0; i < 8; i++) co2[map[i]] = ref ? (3 - co[i]) % 3 : co[i];
      let v = 0;
      for (let i = 0; i <= 6; i++) v = 3 * v + co2[i];
      twistConj[(t << 4) | s] = v;
    }
  }

  // Flip & Slice conjugation tables
  const flipConj = new Uint16Array(N_FLIP * 16);
  const eo = new Uint8Array(12);
  const eo2 = new Uint8Array(12);
  for (let f = 0; f < N_FLIP; f++) {
    let x = f, p = 0;
    for (let i = 10; i >= 0; i--) { const o = x & 1; x >>>= 1; eo[i] = o; p ^= o; }
    eo[11] = p;
    for (let s = 0; s < 16; s++) {
      const map = symEdgePos[s];
      for (let i = 0; i < 12; i++) eo2[map[i]] = eo[i];
      let v = 0;
      for (let i = 0; i <= 10; i++) v = (v << 1) | eo2[i];
      flipConj[(f << 4) | s] = v;
    }
  }

  const sliceConj = new Uint16Array(N_SLICE1 * 16);
  const sliceFlipMask = new Uint16Array(N_SLICE1 * 16);
  const inSlice = new Uint8Array(12);
  const inSlice2 = new Uint8Array(12);
  for (let sl = 0; sl < N_SLICE1; sl++) {
    inSlice.fill(0);
    let a = sl, x = 3;
    for (let j = 0; j <= 11; j++) {
      const cn = Cnk(11 - j, x + 1);
      if (a >= cn) { inSlice[j] = 1; a -= cn; x--; }
    }
    for (let s = 0; s < 16; s++) {
      const map = symEdgePos[s];
      const swapFB = (s >>> 1) & 1;
      inSlice2.fill(0);
      let mask = 0;
      for (let i = 0; i < 12; i++) {
        if (inSlice[i]) inSlice2[map[i]] = 1;
        if (swapFB && ((i >= 8) !== (inSlice[i] === 1))) {
          const dst = map[i];
          if (dst <= 10) mask |= 1 << (10 - dst);
        }
      }
      let na = 0, nx = 0;
      for (let j = 11; j >= 0; j--) if (inSlice2[j]) { na += Cnk(11 - j, nx + 1); nx++; }
      sliceConj[(sl << 4) | s] = na;
      sliceFlipMask[(sl << 4) | s] = mask;
    }
  }

  // Build FlipSlice equivalence classes (64,430 classes)
  const N_RAW = N_SLICE1 * N_FLIP;
  const rawToSym = new Int32Array(N_RAW).fill(-1);
  const symToRaw = new Int32Array(N_FLIPSLICE_SYM);
  const classSelfSym = new Uint16Array(N_FLIPSLICE_SYM);
  let numClasses = 0;
  for (let raw = 0; raw < N_RAW; raw++) {
    if (rawToSym[raw] !== -1) continue;
    const cls = numClasses++;
    symToRaw[cls] = raw;
    const sl = raw >>> 11;
    const fl = raw & 2047;
    let self = 0;
    for (let s = 0; s < 16; s++) {
      const raw2 = (sliceConj[(sl << 4) | s] << 11) | (flipConj[(fl << 4) | s] ^ sliceFlipMask[(sl << 4) | s]);
      if (raw2 === raw) self |= 1 << s;
      if (rawToSym[raw2] === -1) rawToSym[raw2] = (cls << 4) | symInv[s];
    }
    classSelfSym[cls] = self;
  }

  // FlipSlice sym-move table for pruning table construction
  const fsSymMove = new Int32Array(N_FLIPSLICE_SYM * 18);
  for (let cls = 0; cls < N_FLIPSLICE_SYM; cls++) {
    const raw = symToRaw[cls];
    const slOff = (raw >>> 11) * 18;
    const flOff = (raw & 2047) * 18;
    const dst = cls * 18;
    for (let m = 0; m < 18; m++) {
      fsSymMove[dst + m] = rawToSym[(sliceMove[slOff + m] << 11) | flipMove[flOff + m]];
    }
  }

  // 4-bit packed pruning table (exact for depths 0..9; 15 means >= 10)
  const N_STATES = N_FLIPSLICE_SYM * N_TWIST;
  const prun = new Uint8Array((N_STATES + 1) >>> 1).fill(0xff);
  prun[0] = 0xf0; // idx=0 -> 0, idx=1 -> 15
  queue[0] = 0;
  let head = 0;
  let tail = 1;

  // Forward BFS for depths 0..7 (fills depths 1..8)
  for (let d = 0; d <= 7; d++) {
    const nd = d + 1;
    const end = tail;
    while (head < end) {
      const idx = queue[head++];
      const twist = idx % N_TWIST;
      const cls = (idx - twist) / N_TWIST;
      const fsOff = cls * 18;
      const twOff = twist * 18;
      for (let m = 0; m < 18; m++) {
        const nfs = fsSymMove[fsOff + m];
        const nCls = nfs >>> 4;
        const nTw = twistConj[(twistMove[twOff + m] << 4) | (nfs & 15)];
        const nIdx = nCls * N_TWIST + nTw;
        const b = nIdx >>> 1;
        const shift = (nIdx & 1) << 2;
        if (((prun[b] >>> shift) & 15) === 15) {
          prun[b] = (prun[b] & ~(15 << shift)) | (nd << shift);
          if (nd <= 7) queue[tail++] = nIdx;
          const self = classSelfSym[nCls];
          if (self !== 1) {
            for (let s = 1; s < 16; s++) {
              if (self & (1 << s)) {
                const sIdx = nCls * N_TWIST + twistConj[(nTw << 4) | s];
                const sb = sIdx >>> 1;
                const sShift = (sIdx & 1) << 2;
                if (((prun[sb] >>> sShift) & 15) === 15) {
                  prun[sb] = (prun[sb] & ~(15 << sShift)) | (nd << sShift);
                  if (nd <= 7) queue[tail++] = sIdx;
                }
              }
            }
          }
        }
      }
    }
  }

  // Forward pass for depth 8 -> 9 (fills depth 9; remaining 15s are >= 10)
  for (let cls = 0; cls < N_FLIPSLICE_SYM; cls++) {
    const fsOff = cls * 18;
    const baseIdx = cls * N_TWIST;
    for (let twist = 0; twist < N_TWIST; twist++) {
      const idx = baseIdx + twist;
      if (((prun[idx >>> 1] >>> ((idx & 1) << 2)) & 15) !== 8) continue;
      const twOff = twist * 18;
      for (let m = 0; m < 18; m++) {
        const nfs = fsSymMove[fsOff + m];
        const nCls = nfs >>> 4;
        const nTw = twistConj[(twistMove[twOff + m] << 4) | (nfs & 15)];
        const nIdx = nCls * N_TWIST + nTw;
        const b = nIdx >>> 1;
        const shift = (nIdx & 1) << 2;
        if (((prun[b] >>> shift) & 15) === 15) {
          prun[b] = (prun[b] & ~(15 << shift)) | (9 << shift);
          const self = classSelfSym[nCls];
          if (self !== 1) {
            for (let s = 1; s < 16; s++) {
              if (self & (1 << s)) {
                const sIdx = nCls * N_TWIST + twistConj[(nTw << 4) | s];
                const sb = sIdx >>> 1;
                const sShift = (sIdx & 1) << 2;
                if (((prun[sb] >>> sShift) & 15) === 15) {
                  prun[sb] = (prun[sb] & ~(15 << sShift)) | (9 << sShift);
                }
              }
            }
          }
        }
      }
    }
  }

  T.rawToSym = rawToSym;
  T.twistConj = twistConj;
  T.fsTwistPrun = prun;
}

/** Builds every table once. */
export function initTables() {
  if (T.ready) return;
  T.twist = moveTable18(true, 'twist', N_TWIST);
  T.flip = moveTable18(false, 'flip', N_FLIP);
  T.FRtoBR = moveTable18(false, 'FRtoBR', N_FRtoBR);
  T.sliceMove = new Uint16Array(N_SLICE1 * 18);
  for (let s = 0; s < N_SLICE1; s++) {
    const src = s * 24 * 18;
    const dst = s * 18;
    for (let m = 0; m < 18; m++) T.sliceMove[dst + m] = (T.FRtoBR[src + m] / 24) | 0;
  }
  T.FRtoBR2 = compactPhase2Table(T.FRtoBR, N_SLICE2);
  T.URFtoDLF = moveTable18(true, 'URFtoDLF', N_URFtoDLF);
  T.URFtoDLF2 = compactPhase2Table(T.URFtoDLF, N_URFtoDLF);
  T.URtoDF2 = moveTablePhase2Edge('URtoDF', N_URtoDF);
  T.URtoUL = moveTable18(false, 'URtoUL', N_URtoUL);
  T.UBtoDF = moveTable18(false, 'UBtoDF', N_UBtoDF);

  T.merge = new Int16Array(336 * 336);
  const a = new Cube();
  const b = new Cube();
  for (let x = 0; x < 336; x++) {
    COORD.URtoUL.set(a, x);
    for (let y = 0; y < 336; y++) {
      COORD.UBtoDF.set(b, y);
      let v = 0;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) {
            v = -1;
            break;
          }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = v === -1 ? -1 : COORD.URtoDF.get(b);
    }
  }

  // Shared BFS queue (1.1M entries = 4.4 MB) used for Phase-1 pairs, Phase-2, and Phase-1 depths 0..7
  const queue = new Int32Array(1_100_000);
  T.sliceFlip = buildPhase1PairPruning(N_SLICE1 * N_FLIP, N_SLICE1, T.flip, T.sliceMove, queue);
  T.sliceTwist = buildPhase1PairPruning(N_SLICE1 * N_TWIST, N_SLICE1, T.twist, T.sliceMove, queue);
  T.sliceURFtoDLFParity = buildPhase2Pruning(N_SLICE2 * N_URFtoDLF * N_PARITY, T.URFtoDLF2, T.FRtoBR2, queue);
  T.sliceURtoDFParity = buildPhase2Pruning(N_SLICE2 * N_URtoDF * N_PARITY, T.URtoDF2, T.FRtoBR2, queue);
  buildFlipSliceTwistPruning(T.twist, T.flip, T.sliceMove, queue);
  T.ready = true;
}

// ---------------------------------------------------------------- search

/**
 * Interleaved multi-view two-phase search across an array of `Cube` instances
 * (typically 3 axes x {normal, inverse} = 6 views).
 * Shares `bestLen` across all views and deepens `d1 = 0, 1, 2, ...` in lockstep.
 * Deterministic: counts nodes, never reads the clock.
 */
export function solveMulti(cubes, { maxLength = 22, nodes = 10_000_000, maxD2Cap = 9, first = false, stopAtLength = 0 } = {}) {
  initTables();

  const flipMove = T.flip;
  const twistMove = T.twist;
  const sliceMove = T.sliceMove;
  const frtobrMove = T.FRtoBR;
  const frtobr2Move = T.FRtoBR2;
  const urftodlfMove = T.URFtoDLF;
  const urftodlf2Move = T.URFtoDLF2;
  const urtodf2Move = T.URtoDF2;
  const urtoulMove = T.URtoUL;
  const ubtodfMove = T.UBtoDF;
  const mergeTab = T.merge;
  const sliceFlipPrun = T.sliceFlip;
  const sliceTwistPrun = T.sliceTwist;
  const rawToSym = T.rawToSym;
  const twistConj = T.twistConj;
  const fsTwistPrun = T.fsTwistPrun;
  const p2CornerPrun = T.sliceURFtoDLFParity;
  const p2EdgePrun = T.sliceURtoDFParity;

  const dist1 = (flip, twist, slice) => {
    const fsSym = rawToSym[(slice << 11) | flip];
    const idx = (fsSym >>> 4) * N_TWIST + twistConj[(twist << 4) | (fsSym & 15)];
    const v = (fsTwistPrun[idx >>> 1] >>> ((idx & 1) << 2)) & 15;
    return v === 15 ? 10 : v;
  };

  const K = cubes.length;
  const views = new Array(K);
  for (let p = 0; p < K; p++) {
    const cube = cubes[p];
    const flip0 = COORD.flip.get(cube);
    const twist0 = COORD.twist.get(cube);
    const frtobr0 = COORD.FRtoBR.get(cube);
    const slice0 = (frtobr0 / 24) | 0;
    const parity0 = cornerParity(cube);
    const urftodlf0 = COORD.URFtoDLF.get(cube);
    const urtoul0 = COORD.URtoUL.get(cube);
    const ubtodf0 = COORD.UBtoDF.get(cube);
    const d1min = dist1(flip0, twist0, slice0);
    views[p] = { flip0, twist0, frtobr0, slice0, parity0, urftodlf0, urtoul0, ubtodf0, d1min };
  }

  const path = new Int8Array(64);
  const cUrftodlf = new Uint16Array(32);
  const cFrtobr = new Uint16Array(32);
  const cParity = new Uint8Array(32);
  const cUrtoul = new Uint16Array(32);
  const cUbtodf = new Uint16Array(32);

  let bestMoves = null;
  let bestIdx = -1;
  let bestLen = maxLength + 1;
  let totalSpent = 0;

  let curP = 0;
  let curLimit = 0;
  let curSpent = 0;
  let stopView = false;
  let valid1 = 0;
  let valid1e = 0;

  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (++curSpent > curLimit) {
      stopView = true;
      return false;
    }
    const next = NEXT2[last];
    const nLen = next.length;
    const eOff = urtodf * 10;
    const cOff = urftodlf * 10;
    const fOff = frtobr * 10;
    if (togo === 1) {
      for (let k = 0; k < nLen; k++) {
        const m2 = next[k];
        if (frtobr2Move[fOff + m2] === 0 && urftodlf2Move[cOff + m2] === 0 && urtodf2Move[eOff + m2] === 0) {
          path[depth] = MOVES2[m2];
          return true;
        }
      }
      return false;
    }
    const rem = togo - 1;
    for (let k = 0; k < nLen; k++) {
      const m2 = next[k];
      const nFr = frtobr2Move[fOff + m2];
      const nP = parity ^ PARITY_FLIP2[m2];
      const nC = urftodlf2Move[cOff + m2];
      if (p2CornerPrun[((nC * N_SLICE2 + nFr) << 1) | nP] > rem) continue;
      const nE = urtodf2Move[eOff + m2];
      if (p2EdgePrun[((nE * N_SLICE2 + nFr) << 1) | nP] > rem) continue;
      path[depth] = MOVES2[m2];
      if (phase2(depth + 1, rem, nE, nC, nFr, nP, MOVE2_FACE[m2])) return true;
      if (stopView) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    for (let i = valid1; i < d1; i++) {
      const m = path[i];
      cUrftodlf[i + 1] = urftodlfMove[cUrftodlf[i] * 18 + m];
      cFrtobr[i + 1] = frtobrMove[cFrtobr[i] * 18 + m];
      cParity[i + 1] = cParity[i] ^ PARITY_FLIP[m];
    }
    valid1 = d1;

    let maxD2 = bestLen - 1 - d1;
    if (maxD2 < 0) return;
    if (d1 > 0 && maxD2 > maxD2Cap) maxD2 = maxD2Cap;

    const urftodlf = cUrftodlf[d1];
    const frtobr = cFrtobr[d1];
    const parity = cParity[d1];
    const d2c = p2CornerPrun[((urftodlf * N_SLICE2 + frtobr) << 1) | parity];
    if (d2c > maxD2) return;

    for (let i = valid1e; i < d1; i++) {
      const m = path[i];
      cUrtoul[i + 1] = urtoulMove[cUrtoul[i] * 18 + m];
      cUbtodf[i + 1] = ubtodfMove[cUbtodf[i] * 18 + m];
    }
    valid1e = d1;

    const urtodf = mergeTab[cUrtoul[d1] * 336 + cUbtodf[d1]];
    const d2e = p2EdgePrun[((urtodf * N_SLICE2 + frtobr) << 1) | parity];
    const d2min = d2c > d2e ? d2c : d2e;
    if (d2min > maxD2) return;

    if (d2min === 0) {
      bestMoves = Array.from(path.subarray(0, d1));
      bestIdx = curP;
      bestLen = d1;
      stopView = true;
      return;
    }

    const last = d1 === 0 ? 6 : MOVE_FACE[path[d1 - 1]];
    for (let d2 = d2min; d2 <= maxD2 && d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        bestMoves = Array.from(path.subarray(0, d1 + d2));
        bestIdx = curP;
        bestLen = d1 + d2;
        if (first || d1 >= bestLen || bestLen <= stopAtLength) stopView = true;
        return;
      }
      if (stopView) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++curSpent > curLimit) {
      stopView = true;
      return;
    }
    const fOff = flip * 18;
    const tOff = twist * 18;
    const sOff = slice * 18;
    if (togo === 1) {
      const next = NEXT1_END[last];
      const nLen = next.length;
      for (let k = 0; k < nLen; k++) {
        const m = next[k];
        if (flipMove[fOff + m] === 0 && twistMove[tOff + m] === 0 && sliceMove[sOff + m] === 0) {
          path[depth] = m;
          if (valid1 > depth) valid1 = depth;
          if (valid1e > depth) valid1e = depth;
          startPhase2(depth + 1);
          if (stopView) return;
        }
      }
      return;
    }
    const rem = togo - 1;
    const next = NEXT1[last];
    const nLen = next.length;
    for (let k = 0; k < nLen; k++) {
      const m = next[k];
      const nF = flipMove[fOff + m];
      const nS = sliceMove[sOff + m];
      if (sliceFlipPrun[nF * N_SLICE1 + nS] > rem) continue;
      const nT = twistMove[tOff + m];
      if (sliceTwistPrun[nT * N_SLICE1 + nS] > rem) continue;
      if (rem < 10) {
        const fsSym = rawToSym[(nS << 11) | nF];
        const pIdx = (fsSym >>> 4) * N_TWIST + twistConj[(nT << 4) | (fsSym & 15)];
        let d = (fsTwistPrun[pIdx >>> 1] >>> ((pIdx & 1) << 2)) & 15;
        if (d === 15) d = 10;
        if (d > rem) continue;
      }
      path[depth] = m;
      if (valid1 > depth) valid1 = depth;
      if (valid1e > depth) valid1e = depth;
      phase1(depth + 1, rem, nF, nT, nS, MOVE_FACE[m]);
      if (stopView) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && bestLen > stopAtLength && totalSpent < nodes; d1++) {
    for (let p = 0; p < K && d1 < bestLen && bestLen > stopAtLength && totalSpent < nodes; p++) {
      const v = views[p];
      if (d1 < v.d1min) continue;
      const rem = nodes - totalSpent;
      curP = p;
      curLimit = Math.max(1, Math.floor(rem / (K - p)));
      curSpent = 0;
      stopView = false;
      cUrftodlf[0] = v.urftodlf0;
      cFrtobr[0] = v.frtobr0;
      cParity[0] = v.parity0;
      cUrtoul[0] = v.urtoul0;
      cUbtodf[0] = v.ubtodf0;
      valid1 = 0;
      valid1e = 0;

      if (d1 === 0) {
        startPhase2(0);
      } else {
        phase1(0, d1, v.flip0, v.twist0, v.slice0, 6);
      }
      totalSpent += curSpent;
      if (first && bestMoves !== null) {
        return { index: bestIdx, moves: bestMoves, nodes: totalSpent };
      }
    }
  }

  return { index: bestIdx, moves: bestMoves, nodes: totalSpent };
}

/** Single-cube wrapper preserving the original solve() signature. */
export function solve(cube, { maxLength = 22, nodes = Infinity, first = false } = {}) {
  const res = solveMulti([cube], { maxLength, nodes, first, maxD2Cap: 18 });
  return { moves: res.moves, nodes: res.nodes };
}

/**
 * Kociemba's 3-axis Optimal Solver (IDA*) using max(dist1_UD, dist1_RL, dist1_FB)
 * from the already-built FlipSlice x Twist pruning table.
 * `axisCubes` is [cubeUD, cubeRL, cubeFB] and `axisMoveMaps` is [mapUD, mapRL, mapFB]
 * where mapA[m] is the move number in axis A corresponding to move m in axis 0.
 * Deterministic: counts nodes, never reads the clock.
 */
export function solveOptimal(axisCubes, axisMoveMaps, { maxLength = 16, nodes = 2_000_000 } = {}) {
  initTables();

  const flipMove = T.flip;
  const twistMove = T.twist;
  const sliceMove = T.sliceMove;
  const sliceFlipPrun = T.sliceFlip;
  const sliceTwistPrun = T.sliceTwist;
  const rawToSym = T.rawToSym;
  const twistConj = T.twistConj;
  const fsTwistPrun = T.fsTwistPrun;

  const map0 = axisMoveMaps[0];
  const map1 = axisMoveMaps[1];
  const map2 = axisMoveMaps[2];

  const f0 = COORD.flip.get(axisCubes[0]);
  const t0 = COORD.twist.get(axisCubes[0]);
  const s0 = (COORD.FRtoBR.get(axisCubes[0]) / 24) | 0;
  const f1 = COORD.flip.get(axisCubes[1]);
  const t1 = COORD.twist.get(axisCubes[1]);
  const s1 = (COORD.FRtoBR.get(axisCubes[1]) / 24) | 0;
  const f2 = COORD.flip.get(axisCubes[2]);
  const t2 = COORD.twist.get(axisCubes[2]);
  const s2 = (COORD.FRtoBR.get(axisCubes[2]) / 24) | 0;

  if (axisCubes[0].isSolved()) return { moves: [], nodes: 0 };

  const dist1 = (fl, tw, sl) => {
    const fsSym = rawToSym[(sl << 11) | fl];
    const idx = (fsSym >>> 4) * N_TWIST + twistConj[(tw << 4) | (fsSym & 15)];
    const v = (fsTwistPrun[idx >>> 1] >>> ((idx & 1) << 2)) & 15;
    return v === 15 ? 10 : v;
  };

  const h0 = dist1(f0, t0, s0);
  const h1 = dist1(f1, t1, s1);
  const h2 = dist1(f2, t2, s2);
  const minD = Math.max(1, h0, h1, h2);

  const path = new Int8Array(32);
  let spent = 0;
  let stop = false;
  let found = null;
  const baseCube = axisCubes[0];

  function dfs(depth, togo, af0, at0, as0, af1, at1, as1, af2, at2, as2, last) {
    if (++spent > nodes) {
      stop = true;
      return false;
    }
    const next = NEXT1[last];
    const nLen = next.length;
    const f0Off = af0 * 18, t0Off = at0 * 18, s0Off = as0 * 18;
    const f1Off = af1 * 18, t1Off = at1 * 18, s1Off = as1 * 18;
    const f2Off = af2 * 18, t2Off = at2 * 18, s2Off = as2 * 18;

    if (togo === 1) {
      for (let k = 0; k < nLen; k++) {
        const m = next[k];
        const m0 = map0[m];
        if (flipMove[f0Off + m0] !== 0 || twistMove[t0Off + m0] !== 0 || sliceMove[s0Off + m0] !== 0) continue;
        const m1 = map1[m];
        if (flipMove[f1Off + m1] !== 0 || twistMove[t1Off + m1] !== 0 || sliceMove[s1Off + m1] !== 0) continue;
        const m2 = map2[m];
        if (flipMove[f2Off + m2] !== 0 || twistMove[t2Off + m2] !== 0 || sliceMove[s2Off + m2] !== 0) continue;
        path[depth] = m;
        const cand = Array.from(path.subarray(0, depth + 1));
        if (baseCube.clone().apply(cand).isSolved()) {
          found = cand;
          return true;
        }
      }
      return false;
    }

    const rem = togo - 1;
    for (let k = 0; k < nLen; k++) {
      const m = next[k];
      const m0 = map0[m];
      const nf0 = flipMove[f0Off + m0];
      const ns0 = sliceMove[s0Off + m0];
      if (sliceFlipPrun[nf0 * N_SLICE1 + ns0] > rem) continue;
      const nt0 = twistMove[t0Off + m0];
      if (sliceTwistPrun[nt0 * N_SLICE1 + ns0] > rem) continue;

      const m1 = map1[m];
      const nf1 = flipMove[f1Off + m1];
      const ns1 = sliceMove[s1Off + m1];
      if (sliceFlipPrun[nf1 * N_SLICE1 + ns1] > rem) continue;
      const nt1 = twistMove[t1Off + m1];
      if (sliceTwistPrun[nt1 * N_SLICE1 + ns1] > rem) continue;

      const m2 = map2[m];
      const nf2 = flipMove[f2Off + m2];
      const ns2 = sliceMove[s2Off + m2];
      if (sliceFlipPrun[nf2 * N_SLICE1 + ns2] > rem) continue;
      const nt2 = twistMove[t2Off + m2];
      if (sliceTwistPrun[nt2 * N_SLICE1 + ns2] > rem) continue;

      if (rem < 10) {
        const fs0 = rawToSym[(ns0 << 11) | nf0];
        const i0 = (fs0 >>> 4) * N_TWIST + twistConj[(nt0 << 4) | (fs0 & 15)];
        let d0 = (fsTwistPrun[i0 >>> 1] >>> ((i0 & 1) << 2)) & 15;
        if (d0 === 15) d0 = 10;
        if (d0 > rem) continue;

        const fs1 = rawToSym[(ns1 << 11) | nf1];
        const i1 = (fs1 >>> 4) * N_TWIST + twistConj[(nt1 << 4) | (fs1 & 15)];
        let d1 = (fsTwistPrun[i1 >>> 1] >>> ((i1 & 1) << 2)) & 15;
        if (d1 === 15) d1 = 10;
        if (d1 > rem) continue;

        const fs2 = rawToSym[(ns2 << 11) | nf2];
        const i2 = (fs2 >>> 4) * N_TWIST + twistConj[(nt2 << 4) | (fs2 & 15)];
        let d2 = (fsTwistPrun[i2 >>> 1] >>> ((i2 & 1) << 2)) & 15;
        if (d2 === 15) d2 = 10;
        if (d2 > rem) continue;
      }

      path[depth] = m;
      if (dfs(depth + 1, rem, nf0, nt0, ns0, nf1, nt1, ns1, nf2, nt2, ns2, MOVE_FACE[m])) return true;
      if (stop) return false;
    }
    return false;
  }

  for (let d = minD; d <= maxLength && !stop; d++) {
    if (dfs(0, d, f0, t0, s0, f1, t1, s1, f2, t2, s2, 6)) {
      return { moves: found, nodes: spent, exhausted: false };
    }
  }
  return { moves: null, nodes: spent, exhausted: !stop };
}
