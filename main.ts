// Rubik's Cube solver for make.fun rubiks-cube-solver-01.
//
// One process reads every instance and writes every answer:
//   /input/<id>/cube.txt      54 facelets, Kociemba order U R F D L B
//   /output/<id>/solution.txt moves separated by spaces (U, U2, U', ...), half-turn metric
// MAKEFUN_INPUT_DIR and MAKEFUN_OUTPUT_DIR override the mounts. Nothing is installed.
// The search counts nodes and never reads the clock, so two runs write the same bytes.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Cube, moveName } from './cube.mjs';
import { initTables, solve } from './twophase.mjs';
import { ORIENTATIONS, mapMoves, reorient } from './orient.mjs';

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// First solutions are taken in every orientation (phase 2 depends on which axis is U/D).
// The orientations whose first solution is shortest are then searched for a shorter one.
// 6 x 10_000_000 nodes finishes the practice set in well under the 60s budget on one core.
const PROBES = 6;
const NODES = 10_000_000;

initTables();

function shortest(facelets: string): number[] {
  const views: { ori: number; cube: Cube; moves: number[] }[] = [];
  for (let o = 0; o < ORIENTATIONS.length; o++) {
    const ori = ORIENTATIONS[o];
    const cube = Cube.fromFacelets(reorient(facelets, ori));
    if (cube === null) throw new Error('rotation produced no cube');
    let found = solve(cube, { maxLength: 22, first: true }).moves;
    if (found === null) found = solve(cube, { maxLength: 30, first: true }).moves;
    if (found === null) throw new Error('no solution within 30 moves');
    views.push({ ori: o, cube, moves: found });
  }
  views.sort((a, b) => a.moves.length - b.moves.length || a.ori - b.ori);

  let best: number[] | null = null;
  const n = Math.min(PROBES, views.length);
  for (let i = 0; i < n; i++) {
    const view = views[i];
    const ceiling = best === null ? view.moves.length : Math.min(best.length, view.moves.length);
    let moves = view.moves;
    if (ceiling > 0) {
      const deep = solve(view.cube, { maxLength: ceiling - 1, nodes: NODES, first: false }).moves;
      if (deep !== null) moves = deep;
    }
    const back = mapMoves(moves, ORIENTATIONS[view.ori]);
    if (best === null || back.length < best.length) best = back;
  }
  for (const view of views) {
    const back = mapMoves(view.moves, ORIENTATIONS[view.ori]);
    if (best === null || back.length < best.length) best = back;
  }
  if (best === null) throw new Error('no solution');
  return best;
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
