# squlpture

Gesture-controlled 3D sculpting in the browser: shape a spinning form with your hands over a mirrored webcam feed, export an STL for 3D printing.

**Read `SPEC.md` before starting any task.** Work through its phases in order and check off tasks as they're done. Ask before changing a decision listed in SPEC.md section 1.

## Commands

(Fill in after Phase 0 scaffolding.)
- `npm run dev`: local dev server
- `npm test`: Vitest
- `node reference/stl-export-reference.mjs`: regenerates the test cups in `test-prints/` and checks them

## Rules

- `src/geometry/` is pure TypeScript with no Three.js imports. All shape math, export and printability checks live there and have tests.
- Units are millimeters. Internal axes are Y-up. Only the STL writer converts to Z-up, by rotating (x, y, z) to (x, -z, y). Never swap axes.
- Never export the display mesh. Exports are rebuilt from the shape data (SPEC.md section 6).
- Every export path must pass the watertight test. Run `npm test` before each commit.
- Camera frames never leave the browser. No uploads, no analytics on video.
- Keep the UI minimal. Nothing may cover the form or the user's hands.
- Small commits, one task per commit, message says what changed.
