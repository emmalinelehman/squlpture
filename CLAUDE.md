# squlpture

Gesture-controlled 3D sculpting in the browser: sculpt a spinning form of free-form clay with your hands over a mirrored webcam feed, draw lines and ribbons in the air around it, export an STL for 3D printing.

**Read `SPEC.md` before starting any task.** Section 0 says where things stand, what's next and the open issues; keep it current. Work through the phases in order and check off tasks as they're done. Ask before changing a decision listed in SPEC.md section 1.

## Where things are

- `src/geometry/clay.ts`: the form as a sparse brick grid of densities (1 mm cells). `isosurface.ts`, `clayChunks.ts`: its surface, in blocks for display. `clayTools.ts`: the sculpt tools (push, scoop, grab, palm, smooth, squash).
- `src/app/clayEngine.ts`, `sculptWorker.ts`, `sculptClient.ts`: sculpting and the display mesh run in a worker; the app's copy of the clay gets the changed bricks back.
- `src/geometry/airStroke.ts`: draw-mode strokes, which ones print, snapping. `solid.ts`: the export, form and strokes merged.
- `src/app/app.ts`: state, frame loop, undo (clay and strokes together), draw mode. `src/render/stage.ts`: the scene.
- `src/render/frameBudget.ts`: the performance fallback and the graphics governor.
- `src/tracking/handTracker.ts`, `handWorker.ts`: hand tracking, in a worker by default. `src/app/perfRecorder.ts`, `perfStats.ts`: the perf report (`P`).

## Commands

- `npm run dev`: local dev server
- `npm test`: Vitest (geometry and export tests in `tests/`). The clay tool tests run on 2 mm cells for speed; `CLAY_CELL=1 npx vitest run tests/clay.test.ts tests/clayShape.test.ts` runs them on the app's 1 mm cells (about 4 minutes)
- `npm run typecheck`: TypeScript check
- `npm run build`: typecheck + production build to `dist/`
- `node reference/stl-export-reference.mjs`: regenerates the test cups in `test-prints/` and checks them

## Rules

- `src/geometry/` is pure TypeScript with no Three.js imports. All shape math, export and printability checks live there and have tests.
- Units are millimeters. Internal axes are Y-up. Only the STL writer converts to Z-up, by rotating (x, y, z) to (x, -z, y). Never swap axes.
- Never export the display mesh. Exports are rebuilt from the clay and stroke data through `solid.ts` (SPEC.md section 6).
- Every export path must pass the watertight test. Run `npm test` before each commit.
- Camera frames never leave the browser. No uploads, no analytics on video.
- Keep the UI minimal. Nothing may cover the form or the user's hands.
- Small commits, one task per commit, message says what changed. Commit each fix as soon as it passes: the laptop has crashed mid-session.

## The development machine's GPU

Emmaline's laptop is an Intel Iris Plus Mac, and its GPU has reset and hung the whole machine.
- Never launch a GPU-accelerated headless browser on it (`--use-angle=metal`, `--enable-gpu`). A local hook blocks it. For a browser check use `--use-angle=swiftshader --disable-gpu --enable-unsafe-swiftshader`, a small viewport, a hard deadline, and close the browser when done.
- Keep the camera-on defaults cheap (SPEC.md section 5). Don't raise the resolution, frame rate, material cost or triangle count while hand tracking runs without a frame-time reading from her machine (`?debug` overlay, or the perf report, `P`).
- Timings taken inside Vitest are about 3 times too slow for hot loops. Measure in the browser (the engine reports its own times) or in plain node.
