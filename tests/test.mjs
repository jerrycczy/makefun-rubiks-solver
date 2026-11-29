import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Cube, parseMoves } from '../cube.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MAIN = join(ROOT, 'main.ts');

// Deterministic PRNG (mulberry32)
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomScramble(rng, len) {
  const moves = [];
  let lastFace = -1;
  let prevFace = -1;
  while (moves.length < len) {
    const face = (rng() * 6) | 0;
    if (face === lastFace) continue;
    // Avoid redundant opposite-face commutation like U D U
    if (prevFace === face && (lastFace % 3) === (face % 3)) continue;
    const power = (rng() * 3) | 0;
    moves.push(face * 3 + power);
    prevFace = lastFace;
    lastFace = face;
  }
  return moves;
}

function generateSet(dir, seed, count = 10) {
  const rng = mulberry32(seed);
  const cubes = [];
  for (let i = 1; i <= count; i++) {
    const id = `i${String(i).padStart(3, '0')}`;
    const len = 16 + ((rng() * 3) | 0); // 16..18 moves
    const scramble = randomScramble(rng, len);
    const cube = new Cube().apply(scramble);
    const facelets = cube.toFacelets();
    const caseDir = join(dir, id);
    mkdirSync(caseDir, { recursive: true });
    writeFileSync(join(caseDir, 'cube.txt'), facelets + '\n');
    cubes.push({ id, len, facelets });
  }
  return cubes;
}

function runSolver(inputDir, outputDir) {
  const t0 = process.hrtime.bigint();
  execFileSync(process.execPath, [MAIN], {
    cwd: ROOT,
    env: {
      ...process.env,
      MAKEFUN_INPUT_DIR: inputDir,
      MAKEFUN_OUTPUT_DIR: outputDir,
    },
    stdio: 'inherit',
  });
  const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;
  return elapsedMs;
}

function verifyAndMeasure(cubes, outputDir) {
  const results = [];
  const rawBytes = new Map();
  for (const { id, len, facelets } of cubes) {
    const solPath = join(outputDir, id, 'solution.txt');
    const raw = readFileSync(solPath);
    rawBytes.set(id, raw);
    const text = raw.toString('utf8').trim();
    const moves = parseMoves(text);
    if (moves === null) {
      throw new Error(`${id}: invalid move string: ${JSON.stringify(text)}`);
    }
    const cube = Cube.fromFacelets(facelets);
    if (!cube.apply(moves).isSolved()) {
      throw new Error(`${id}: solution does not solve cube: ${text}`);
    }
    results.push({ id, scrambleLen: len, moves: moves.length, text });
  }
  return { results, rawBytes };
}

function main() {
  const seed = Number(process.argv[2] ?? 20261129);
  const count = Number(process.argv[3] ?? 10);
  const work = mkdtempSync(join(tmpdir(), 'rubiks-test-'));
  try {
    const inputDir = join(work, 'input');
    const out1 = join(work, 'out1');
    const out2 = join(work, 'out2');
    const cubes = generateSet(inputDir, seed, count);

    console.log(`Running pass 1 (${count} cubes, seed=${seed})...`);
    const ms1 = runSolver(inputDir, out1);
    const r1 = verifyAndMeasure(cubes, out1);

    console.log(`Running pass 2 (determinism check)...`);
    const ms2 = runSolver(inputDir, out2);
    const r2 = verifyAndMeasure(cubes, out2);

    for (const { id } of cubes) {
      const b1 = r1.rawBytes.get(id);
      const b2 = r2.rawBytes.get(id);
      if (!b1.equals(b2)) {
        throw new Error(`${id}: non-deterministic output between run 1 and run 2`);
      }
    }

    let totalMoves = 0;
    let totalScore15 = 0;
    for (const r of r1.results) {
      totalMoves += r.moves;
      const ratio = Math.min(1, 15 / Math.max(1, r.moves));
      const score = 200 + 800 * ratio * ratio;
      totalScore15 += score;
      console.log(`  ${r.id}: scramble=${r.scrambleLen} moves=${r.moves} score(par=15)=${score.toFixed(1)}  ${r.text}`);
    }
    const meanMoves = totalMoves / r1.results.length;
    const meanScore = totalScore15 / r1.results.length;
    console.log('');
    console.log(`All ${count} solutions verified and byte-for-byte identical across 2 runs.`);
    console.log(`Mean moves: ${meanMoves.toFixed(3)} (min=${Math.min(...r1.results.map((r) => r.moves))}, max=${Math.max(...r1.results.map((r) => r.moves))})`);
    console.log(`Mean score (par=15): ${meanScore.toFixed(1)}`);
    console.log(`Time pass 1: ${(ms1 / 1000).toFixed(2)}s | pass 2: ${(ms2 / 1000).toFixed(2)}s | max: ${(Math.max(ms1, ms2) / 1000).toFixed(2)}s`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

main();
