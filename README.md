# Rubik's Cube solver

A deterministic 3×3×3 solver for the make.fun bounty [Build the best Rubik's Cube solver, 29 November 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129). Node 22 runs `main.ts`. Nothing is installed at run time.

Each instance is one scrambled cube. `cube.txt` is 54 facelets in Kociemba's order, faces U, R, F, D, L, B. The answer is `solution.txt`, face turns separated by spaces (`U`, `U2`, `U'`, and the same for R, F, D, L, B). Each token counts as one move.

The program reads `$MAKEFUN_INPUT_DIR/<id>/cube.txt` (default `/input`) and writes `$MAKEFUN_OUTPUT_DIR/<id>/solution.txt` (default `/output`). A set is ten cubes, `i001` through `i010`, and the whole run must finish in 60 seconds.

Search is Kociemba's two-phase algorithm (cubejs 1.3.2, MIT; see `NOTICE`). The house baseline, two-phase 1.0.0, stops at its first solution in one orientation, which is usually 21 or 22 moves. This entry takes a first solution in all 24 orientations of the cube, then keeps searching the six most promising ones for a shorter solution. The search counts nodes, so two runs write the same bytes.

## Run locally

From the unpacked bounty kit, with this repository as the bot:

```bash
node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver process --worktree
```

There is no Docker on every machine. `--driver process` runs the bot with Node on the host and scores it with the kit's checker. `--baseline` grades make.fun's two-phase 1.0.0 on the same practice set.

A reward on the scored set requires a score strictly above that baseline. The practice set is not the final set.
