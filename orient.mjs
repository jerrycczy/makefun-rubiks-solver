// The 24 whole-cube rotations. Two-phase search fixes the U/D axis (only U and D turn
// freely in phase 2), so the same scramble is a different length in another orientation.
// A rotation moves stickers, then colours are renamed so the centres spell URFDLB again.
// A solution in that frame is the same turns of the faces that sit there now.

import { FACES } from './cube.mjs';

function slots() {
  const out = [];
  const add = (coord) => out.push({ i: out.length, ...coord });
  // The face normal is ±3, so a sticker never shares coordinates with another face.
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) add({ x: col - 1, y: 3, z: row - 1 });
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) add({ x: 3, y: 1 - row, z: 1 - col });
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) add({ x: col - 1, y: 1 - row, z: 3 });
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) add({ x: col - 1, y: -3, z: 1 - row });
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) add({ x: -3, y: 1 - row, z: col - 1 });
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) add({ x: 1 - col, y: 1 - row, z: -3 });
  return out;
}

const S = slots();
const at = new Map(S.map((s) => [`${s.x},${s.y},${s.z}`, s.i]));

function permOf(rot) {
  const p = new Array(54);
  for (const s of S) {
    const [x, y, z] = rot(s.x, s.y, s.z);
    const j = at.get(`${x},${y},${z}`);
    if (j === undefined) throw new Error('rotation missed a sticker');
    p[s.i] = j;
  }
  return p;
}

// x: same sense as R (U goes to B). y: same sense as U (F goes to L).
const rx = (x, y, z) => [x, z, -y];
const ry = (x, y, z) => [-z, y, x];
const compose = (a, b) => a.map((i) => b[i]);
const ID = Array.from({ length: 54 }, (_, i) => i);
const PX = permOf(rx);
const PY = permOf(ry);

const rots = [];
const seen = new Set([ID.join(',')]);
const queue = [ID];
while (queue.length) {
  const p = queue.pop();
  rots.push(p);
  for (const g of [PX, PY]) {
    const n = compose(p, g);
    const k = n.join(',');
    if (!seen.has(k)) {
      seen.add(k);
      queue.push(n);
    }
  }
}
if (rots.length !== 24) throw new Error(`expected 24 rotations, found ${rots.length}`);

function faceAtCenters(perm) {
  const src = new Array(54);
  for (let i = 0; i < 54; i++) src[perm[i]] = i;
  const faces = [];
  for (let f = 0; f < 6; f++) faces[f] = (src[9 * f + 4] / 9) | 0;
  return faces;
}

export const ORIENTATIONS = rots.map((perm) => {
  const src = new Array(54);
  for (let i = 0; i < 54; i++) src[perm[i]] = i;
  const placed = faceAtCenters(perm);
  const colorMap = new Array(6);
  for (let dest = 0; dest < 6; dest++) colorMap[placed[dest]] = dest;
  return { src, colorMap, placed };
});

/** Facelet string of `facelets` as the cube looks after this rotation. */
export function reorient(facelets, ori) {
  let out = '';
  for (let j = 0; j < 54; j++) out += FACES[ori.colorMap[FACES.indexOf(facelets[ori.src[j]])]];
  return out;
}

/** Moves found in the rotated frame, as moves of the original cube. */
export function mapMoves(moves, ori) {
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    out[i] = ori.placed[(m / 3) | 0] * 3 + (m % 3);
  }
  return out;
}
