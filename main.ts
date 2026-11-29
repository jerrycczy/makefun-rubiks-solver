// Rubik's Cube solver for make.fun rubiks-cube-solver-01.
//
// One process reads every instance and writes every answer:
//   /input/<id>/cube.txt      54 facelets, Kociemba order U R F D L B
//   /output/<id>/solution.txt moves separated by spaces (U, U2, U', ...), half-turn metric
// MAKEFUN_INPUT_DIR and MAKEFUN_OUTPUT_DIR override the mounts. Nothing is installed.
// The search counts nodes and never reads the clock, so two runs write the same bytes.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Cube, invertMoves, moveName } from './cube.mjs';
import { initTables, solveMulti, solveOptimal } from './twophase.mjs';
import { ORIENTATIONS, mapMoves, reorient } from './orient.mjs';

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// 3 distinct U/D axes (original U/D, R/L, F/B) x {normal, inverse} = 6 genuinely distinct
// two-phase decompositions, searched in lockstep by Phase-1 depth with a shared best length.
const AXIS_ORIS = [0, 1, 2].map((f) => {
  const ori = ORIENTATIONS.find((o) => o.placed[0] === f);
  if (!ori) throw new Error(`missing orientation for face ${f}`);
  return ori;
});

// Move map from AXIS_ORIS[0] (identity frame) into each axis frame for 3-axis optimal IDA*.
const AXIS_MAPS = AXIS_ORIS.map((ori) => {
  const map = new Int8Array(18);
  for (let f = 0; f < 6; f++) {
    const dest = ori.colorMap[AXIS_ORIS[0].placed[f]];
    for (let p = 0; p < 3; p++) map[f * 3 + p] = dest * 3 + p;
  }
  return map;
});

// Deterministic node budgets per cube (calibrated to stay well under 45s for 10 cubes on 1 CPU).
const OPT_NODES = 100_000;
const TP_NODES = 10_000_000;

initTables();

function shortest(facelets: string): number[] {
  const axisCubes: Cube[] = [];
  const cubes: Cube[] = [];
  const meta: { ori: (typeof AXIS_ORIS)[number]; inv: boolean }[] = [];
  for (const ori of AXIS_ORIS) {
    const cube = Cube.fromFacelets(reorient(facelets, ori));
    if (cube === null) throw new Error('rotation produced no cube');
    axisCubes.push(cube);
    cubes.push(cube);
    meta.push({ ori, inv: false });
    cubes.push(cube.inverse());
    meta.push({ ori, inv: true });
  }

  // Fast 3-axis optimal check up to 14 moves: solves <=14-move cubes optimally in <150ms,
  // and when exhausted proves any 15-move solution found by two-phase is globally optimal.
  const opt = solveOptimal(axisCubes, AXIS_MAPS, { maxLength: 14, nodes: OPT_NODES });
  if (opt.moves !== null) {
    return mapMoves(opt.moves, AXIS_ORIS[0]);
  }
  const stopAtLength = opt.exhausted ? 15 : 0;

  let res = solveMulti(cubes, { maxLength: 22, nodes: TP_NODES, maxD2Cap: 9, stopAtLength });
  if (res.moves === null) {
    res = solveMulti(cubes, { maxLength: 30, nodes: TP_NODES, maxD2Cap: 18, first: true });
  }
  if (res.moves === null) throw new Error('no solution within 30 moves');

  const { ori, inv } = meta[res.index];
  const moves = inv ? invertMoves(res.moves) : res.moves;
  return mapMoves(moves, ori);
}

for (const id of readdirSync(INPUT).sort()) {
  const facelets = readFileSync(join(INPUT, id, 'cube.txt'), 'utf8').trim();
  const cube = Cube.fromFacelets(facelets);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = shortest(facelets);
  if (!Cube.fromFacelets(facelets)!.apply(moves).isSolved()) throw new Error(`${id} solution does not solve`);
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
