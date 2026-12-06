# Rubik's Cube Solver — near-optimal two-phase

[![rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/joninyeleh/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/joninyeleh/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

Reads ten scrambled cubes (`/input/i001..i010/cube.txt`, 54-letter facelet
strings in Kociemba order U, R, F, D, L, B) and writes a short half-turn-metric
solution for each to `/output/<id>/solution.txt`. Plain JavaScript in a single
`main.ts`, no dependencies, no network.

## Algorithm

A Kociemba two-phase solver written from scratch, tuned for short solutions
under a fixed work budget:

- **Cubie model** (corner/edge permutation + orientation) with facelet
  conversion, and whole-cube rotations built geometrically from face normals.
- **Coordinates**: twist (2187), flip (2048), UD-slice (495) for phase 1;
  corner permutation (40320), UD-edge permutation (40320), slice-edge
  permutation (24) for phase 2. Move tables for every coordinate, generated
  at startup.
- **Pruning tables** by BFS at startup (~1.5 s): twist×slice, flip×slice,
  twist×flip (phase 1); corner×sliceperm, UDedge×sliceperm (phase 2).
- **Anytime search**: phase-1 solutions are enumerated in increasing depth
  stages (≤12, then 13, then 14 — the shortest totals usually hide in a long
  phase 1 with a short phase 2); each leaf is finished with a bounded,
  estimate-ordered phase-2 search, and the bound tightens whenever a shorter
  complete solution is found. Phase-1 candidates are ordered by
  corner-permutation distance so leaves that finish short come first.
- **Six search directions** per cube: the cube, its inverse, and both under
  rotations that move the phase-1 slice axis to RL and FB.
- **Deterministic budgeting**: the search spends a fixed node budget
  (3.6M nodes/cube), never reading the clock, so two runs produce
  byte-identical output. Total wall for ten cubes including table generation
  is ~17 s locally, about a third of the 60 s budget, leaving headroom for a
  slower sandbox and a harder final set.

## Measured results

Verified with an independent geometric checker (facelets as 3D
position/normal pairs, moves as layer rotations) that shares no code with the
solver.

Practice set (par = scramble length − 2):

| cube | scramble | par | moves | score |
|------|----------|-----|-------|-------|
| i001 | 18 | 16 | 19 | 767 |
| i002 | 16 | 14 | 20 | 592 |
| i003 | 17 | 15 | 19 | 699 |
| i004 | 16 | 14 | 20 | 592 |
| i005 | 18 | 16 | 19 | 767 |
| i006 | 16 | 14 | 19 | 634 |
| i007 | 18 | 16 | 20 | 712 |
| i008 | 17 | 15 | 19 | 699 |
| i009 | 17 | 15 | 20 | 650 |
| i010 | 17 | 15 | 16 | 903 |

Practice total **7015 / 10000**, average 19.1 moves, wall 17.3 s for the set.

Stress test, 200 random scrambles of 16–18 moves generated with the kit's
rules (no same face twice, opposite faces only in U<D, R<L, F<B order), run in
batches of ten exactly as graded: **200/200 solved**, move lengths
min 15 / avg 18.7 / max 21 (distribution: 15×3, 16×13, 17×14, 18×33, 19×84,
20×51, 21×2), average score **718 / 1000** per cube against par.

Determinism: two runs on the practice set produce byte-identical outputs.
Edge cases: solved cube → empty solution; single move → 1 move; a hard
20-move-class scramble solves correctly.

## How to run

```sh
node main.ts
```

Reads `/input`, writes `/output`. For a local run against the kit's practice
set:

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```
