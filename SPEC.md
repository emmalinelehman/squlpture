# squlpture: spec

A web app where you shape a 3D form with your hands in front of your webcam, then export it as an STL for 3D printing. The camera feed fills the screen like a mirror and the form floats in front of you, spinning on a wheel. You sculpt it as free-form clay and draw lines and ribbons in the air around it.

Reference for the feel: an Instagram piece by sonicdeadhorse (ink drawn in the air, painting spins around the body). We take the overlay-on-camera presentation, the spin, and ribbons and lines drawn in the air around a spinning form from it. We do not take the ink splatter look.

---

## 0. Status (2026-11-27)

Branch `hands-overhaul` (not merged to `main`; wait for Emmaline's OK). `npm test` passes (315 tests), `npm run build` passes.

**Done on this branch**
- Free-form clay replaces the round wheel model (approved 2026-11-24): density grid, marching-tetrahedra surface, push, scoop, grab and palm tools in the clay's spinning frame. A push displaces clay instead of deleting it; thin walls bend instead of tearing; hands first seen inside the form leave no mark.
- Spin only from the keyboard (Space, arrows) and the Settings panel (`S`); swipe and two-fist gestures removed. A Stopped badge shows while stopped.
- Look: semi-transparent rose resin by default, soft highlights; form at chest height; tracked hands drawn over the form; compact Look panel.
- **Air drawing** (draw mode rebuilt, section 4.5): lines and ribbons in the spinning frame, Draw bar with thickness, live preview, undo per stroke, which strokes print and why, snap to surface, and an export that merges form and strokes into one watertight solid (section 6, item 9). Tested in `tests/airStroke.test.ts` and `tests/solid.test.ts`; smoke-tested in a CPU-rendered browser with the mouse.
- GPU safety (section 5): the graphics card reset in the app on the Intel Iris Plus Mac. While the camera runs, resolution and frame rate follow how well frames keep up (1x at 60 fps to start, at most 1.25x, down to 30 fps); cheap materials; the hand overlay draws only over the hands. Safe graphics (1x, 30 fps, hand tracking on the CPU) turns on by itself after a reset and stays on until turned off in Settings.

**Now: make it look and feel right** (`prompts/07-make-it-look-and-feel-right.md`, started 2026-11-27 after Emmaline's screen recording; it takes priority over prompts/06). She saw: stair-steps and a checkerboard on the surface, crinkled bands where fingers pushed, a thin needle on top, strokes like grey plumbing, a flat grey opaque material, ghost hand outlines, the form too high and big. The order:
1. **Control.** Space stops and starts reliably, a wheel button in the dock; with the wheel stopped the form turns with the arrow keys, a drag on it, or a pinch in the air with the left hand (section 4.4). **Built 2026-11-27; waiting for her hands-on test (script in that session's last message).** The bug: Space did nothing when a click had left the focus on a slider, and pressed the button when it had left it on a button. No change to frame cost (not measured on her machine).
2. **Surface quality.** A signed distance field (Float32 or Int16) in a narrow band instead of 8-bit density, re-normalized after edits (replaces `sharpen()`); normals over a wider stencil; 1 mm against 2 mm measured on her laptop. Much of the brick grid from prompts/06 Part 1 is already there. Old saves migrate.
3. **Moves that move clay.** One re-sample per touch from a snapshot (inverse displacement), regularized Kelvinlets for push, grab and pinch, smoothing that restores the volume. Stop: test script.
4. **Nothing thinner than the printer can make.** A morphological opening after each operation; a pinch stops stretching at the minimum; strokes never thinner.
5. **A material that shows the form.** Semi-transparent always, cavity shading, a fresnel rim, inside the frame budget.
6. **Strokes become clay.** Stamped in with a fillet; cup handles. Stop: test script.
7. **Smaller fixes.** Hand cutout without trails, the form lower and smaller, stroke warnings as a small chip.
Rules: the mesh always valid, property tests for every change to the clay, every feel value in the tuning panel, perf numbers (`P`) in each commit, push after each part.

**After that: sculpting power** (`prompts/06-sculpting-power.md`, started 2026-11-27), minus what prompts/07 covers (its Part 3 is prompts/07 Part 6; its smoothing is redone in prompts/07 Part 3). The order:
0. **Tracking fast enough to feel direct.** 20 Hz or more with two hands, frames steady at 30 fps, no long tasks; why the worker's detection is twice as slow; the frame-skipping bug; fingertip prediction between samples. Stop: Emmaline sends a perf report. **Not started: on 2026-11-27 she asked for Part 1 first.**
1. **Clay that can look great.** A sparse brick grid at 1 mm cells in a sculpt worker, smooth shading, squash (palm down on top; two palms from the sides), smoothing with a flat finger or `F`. **Built 2026-11-27; waiting for Emmaline's hands-on test (script in that session's last message) and a perf report.** What it is:
   - **Brick grid** (section 3): 1 mm cells, bricks of 8 x 8 x 8 samples, only the bricks the surface passes through stored; a copy (an undo step) shares every brick that did not change. Project version 4 saves the surface bricks; version 2 and 3 files (2 mm) are resampled on open. Finer than 1 mm is not in reach: see the numbers below.
   - **Sculpt worker** (`src/app/clayEngine.ts`, `sculptWorker.ts`, `sculptClient.ts`): the tools and the display mesh run off the main thread; the app keeps its own copy of the clay and gets the changed bricks back. `?sculpt=main` runs it on the main thread (also the fallback).
   - **Smooth shading**: normals from a Sobel gradient of the density (1.2 degrees rms error on a sphere; 2.0 for plain differences). Sharpening after a move now stops at a clean ramp, so touched areas no longer show the grid as steps.
   - **Smoothing and squash**: sections 4.2 and 4.3. Tuning: flat finger angle, pad size, smoothing speed, squash speed, squash keeps volume.
   - **Numbers** (2026-11-27, the dev machine's CPU, no GPU reading): node, lump, 1 mm (2 mm in brackets): one finger with the wheel stopped, sculpt 5.8 ms and remesh 35 ms a step (1.4, 12.5); two full hands throwing, sculpt 42 and remesh 56 (6, 9); the whole surface 61 ms, 174k triangles in 26 blocks (43k). In headless Chromium with the mouse, per step in the worker: push 2.9 ms sculpt and 9.7 ms remesh; smoothing 1.5 and 4.6; a squash nothing while pressing, then 110 + 59 ms once.
   - **Not measured: the GPU.** The display has 4 times the triangles of the 2 mm grid (lump 174k, a hollow 180 mm vase 725k, drawn twice with the depth pass). Ask for a perf report (`P`) with the camera on before anything else raises the load. Safe graphics, or `?mesh=2`, draws from every other sample: a quarter of the triangles, the clay stays 1 mm.
2. **Hands as real 3D tools.** Depth from hand size with a calibration, rays from the camera through each fingertip, a glow under the fingers before they touch, finger orientation, symmetry, tool keys, stamps. Stop: test script.
3. **Draw becomes building with clay.** A finished stroke is stamped into the clay; handles with fillets; thickness from the pinch; edit a stroke before it bakes. Stop: test script.
4. **Looks that show off the form.** Light that shows thickness, throwing lines, contact glow, glowing hand outline.
5. **Show it.** Print preview by layers, present mode (`V`), later AR export (ask first).
Rules for all parts: the mesh is always valid on screen and in every export, with property tests for every new tool; every feel value is in the tuning panel; measure with the perf report (`P`) and put the numbers in the commit; push after each part.

**Performance work so far** (`prompts/05-performance.md`; what is left of it is now Part 0 above). The perf report (`P`, or `?perf`, records 10 s; `src/app/perfRecorder.ts`, `perfStats.ts`) gives per-phase average and p95, tracking Hz by hands in view, draw calls and triangles, long tasks, GPU frame time and the graphics settings. Baseline (2026-11-25, Iris Plus, Chrome 158, GPU delegate, 640 px input, 1x, 30 fps cap, simple resin):
  - No hands: 30 fps (interval 33 ms avg, 45 p95), detect 21 ms at 17 Hz, no long tasks.
  - Hands up, not touching: 19 fps (interval 52 ms avg, 65 p95), detect 42 ms at 20 Hz with two hands, 3.7 long tasks/s. One-time stalls when hands first appeared: one 730 ms detection, one 465 ms render.
  - Sculpting with both hands: 21 fps (interval 47 ms avg, 63 p95), detect 40 ms at 19 Hz, remesh 8.7 ms avg (12.6 p95) at 9/s, sculpt 1.0 ms (3.5 p95), frame work 6.9 ms (18.9 p95), 7.3 long tasks/s (42% of the time), autosave 7 ms.
  - Rendering is cheap everywhere: scene GPU time 1.6 ms, render submit under 1 ms, camera texture upload 0.3 ms, 55-74 draw calls, 87k triangles.
  Done since (each commit has its numbers): shaders for the hand overlay and fingertips compile at startup (the 465 ms stall); hand tracking runs in a worker (`src/tracking/handWorker.ts`; `?tracker=main` for the old path, also the fallback); 8 Hz tracking while no hand is in view. Headless CPU-only checks only so far.
  Waiting for Emmaline: perf reports with the worker on the GPU delegate (default) and on the CPU (`?delegate=cpu`), to choose the default delegate by measurement. Only one hand model exists for tasks-vision (full, float16; its networks take 192 and 224 px), so the detect input size (`?detectWidth=`, 640 now) changes the resize cost and crop sharpness, not the model's time.
  Worker reports (2026-11-25, Iris Plus): frames 60 fps (interval 16.3 ms, p95 17-26), no long tasks, the governor climbed to 1.25x at 60 fps; no stall when hands appear. But tracking is slower: GPU delegate 85 ms per detection, 8-9 Hz with two hands (was 40 ms, 19 Hz on the main thread); CPU delegate 134 ms, 6.5-7 Hz. GPU stays the default; the CPU is too slow on this machine. Both, measured at 1x 30 fps (`?gfx=0`): worker 53 ms per detection, 13.8 Hz, frames a steady 30 fps, no long tasks; main thread 40 ms, 18.9 Hz, but frames 19.5 fps with long tasks 60% of the time. So the worker stays the default, and now (a) frames are capped at 30 fps while hands are tracked (`frameCap`, frameBudget.ts) and (b) the worker gets the newest frame as soon as a detection ends, which should bring tracking to about 18 Hz. Not measured on the real machine yet; Emmaline asked for no more test rounds for now, so take the next numbers from a later session's report.
  Left of prompts/05: Step 4 (display mesh: remesh 8 ms, 12-14 p95, at 15-20/s), Step 7 hygiene, and Steps 2, 3, 5, 6 only if a report says they are needed. Rendering is not the bottleneck; the GPU shared between the hand model and the scene is. Sculpting while measuring: remesh 8.2 ms (13.9 p95) at 20/s, sculpt 1.4-1.7 ms (4.6 p95), frame work 5.6 ms (19 p95).
  Noticed: at full rate the tracker skips a camera frame that comes a hair under 33.3 ms after the last run, which may be why it ran at 17-20 Hz rather than 30. Not changed yet.
  Ranking: (1) hand detection on the main thread, about 75% of it with two hands; every detection is a 40-60 ms long task, which is what drops frames to about 20 fps. (2) the one-time stalls when hands first appear (likely model and shader warm-up). (3) remesh and sculpt while sculpting. (4) autosave. Rendering, the camera upload and draw calls are small. Palm detection with no hands (21 ms) costs about half of tracking two hands (40 ms), not more. Each later step is measured before and after with this report.
  Still to do from the air-drawing list, now folded into Parts 2 and 3: Emmaline's hands-on test of draw mode, the exported form-plus-strokes STL opened in a slicer, depth for strokes, tapered ends.

**Open issues**
- The turning pinch is untested with a real hand: whether closing a pinch "in the air" (more than the pinch size, 16 mm, from the clay) is easy to tell from grabbing the clay, and whether the left hand is the right default.
- Part 1 is untested with real hands. Unknown: whether the flat-finger test (30 degrees, on the axis plane only) picks pad from tip the way it feels; whether palm centers are the right surface for squash; how squash and the throwing push (which also narrows and raises) feel side by side.
- Two full hands throwing at 1 mm cost about 100 ms a step in the worker (sculpt 42, remesh 56): the display follows at about 10 updates a second in that case. A single finger gets 25 to 40.
- A pad held still flattens the spot under it slightly, as a finger would: up to 0.5 mm on a round wall, and a 4 mm vessel wall ends up to 0.9 mm thinner there (both faces), never under 2 mm. Moving the pad avoids it.
- A push leaves a slightly rough rim (the clay it displaces is put back in whole density steps). Smoothing with a pad evens it out; the smoothing a push does itself is tuned for 2 mm cells.
- A squash scales walls and floors with the form: squeezing a vessel thins its walls, squashing it thins its floor. Nothing stops a wall going under the printer minimum (one squash is limited to half, and stops at the edge of the working volume). Only smoothing keeps the minimum wall.
- Smoothing with the mouse (and any contact) works along the outline only, as all touching does until Part 2 puts contacts on the front face.
- The tool tests run on 2 mm cells for speed; `CLAY_CELL=1 npx vitest run tests/clay.test.ts tests/clayShape.test.ts` runs them at 1 mm (about 4 minutes; all pass).
- Throwing (section 4.3) is new and simulated only: coning the lump with two hands raises it 69 -> 78 mm at 100% of the volume; collaring a cup raises its rim 1.5 mm; opening the lump at the center makes a 27 mm hole. Not yet built: pulling up a wall between an inside and an outside finger (needs a finger inside the form, which the camera sees in front of it), rim techniques, the whole hand as the tool (prompts/04 Parts 3-4). Cost while throwing: about 2-11 ms per frame for two open hands after warm-up; the first throw of a session pays once for compiling and ~15 MB of buffers.
- The form is framed at its own height (x 1.1), so the default lump fills about 45% of the screen height (was 27%).
- Sculpting with real hands was not sensitive enough (Emmaline, 2026-11-25). Changed (section 4.3): simulated, a 10 mm press on the spinning wheel cut under 1 mm in 1.5 s before (the finger was ignored 60-80% of the time); now 7 mm on the first pass. Not yet felt with real hands. Saved tuning from before keeps everything but strength (tuning version 2). Not changed: scoop (9 mm around each curled finger) and pinch radii, which may feel large now that the clay responds.
- Moving a thin wall far smears it (density resampled on a 2 mm grid); stronger sharpening after each move now keeps it whole (a 4 mm wall survives a 20 mm press), at the cost of some thickening where it bends.
- Frame time and tracking rate are not measured on the real GPU since the graphics changes. Ask for perf reports (`P`) with Safe graphics on and off before raising any camera-on default.
- Never run a GPU-accelerated headless browser on this Mac: three machine hangs on 2026-11-24 came from one running next to her Chrome. A local Claude Code hook blocks it; CPU-only (SwiftShader) runs are allowed.
- At 1x with the camera on, edges may look more jagged than at 1.5x (she asked for smooth edges earlier). The governor's 1.25x step is the compromise.
- Hand tracking on the CPU (safe graphics) may run at a lower rate; not measured.
- Strokes are drawn on the camera-facing plane through the axis only (no depth).
- Strokes below the bed are cut flat in the export but drawn round on screen. Display caps on strokes are approximate; the export solid is exact.
- A stroke left loose by later sculpting (its anchor carved away) turns invalid quietly, re-checked a few times a second; there is no message beyond the stroke note.
- Exports with thin strokes are large (about 420k triangles, ~20 MB STL for a ring at 1.2 mm) and take about 1 s in the worker.
- Sections 6.2 wall and overhang checks were for the round model; the clay checks are watertight, fits, flat base and strokes. Overhang shows only as the display tint.
- `prompts/04-real-pottery-and-looks.md` (matcap looks, pottery techniques, shape model v2) was written before the move to free-form clay and air drawing. Not started; ask Emmaline which parts still apply.
- Phase 0's Vercel deploy and Phase 6's README demo are still open. Printer models are still TBD (section 11).

---

## 1. Decisions made

| Topic | Decision |
|---|---|
| Main mode | **Free-form clay** (2026-11-24, replaces the round clay wheel): the form spins and a touch shapes a ring; stopped, a touch shapes only the spot under the fingers. Curled fingers scoop clay out, a pinch pulls it. Printability warns, never blocks |
| Second mode | **Air drawing** (2026-11-25, replaces silhouette drawing): pinch and draw lines and ribbons in the air around the form, recorded in its spinning frame so drawing while it spins wraps them round it. They print merged with the form |
| Spin control | Keyboard (Space, arrows), the wheel button and the Settings panel. Hands never start, stop or speed the wheel: sculpting movements kept doing it by accident. One deliberate gesture turns the stopped form: a pinch in the air with the left hand (2026-11-27, her request) |
| Look | Shiny or semi-translucent material, no clay brown, no ink splatter. Default: semi-transparent rose resin |
| Display | Mirrored webcam feed full screen, form rendered on top. No studio background, no backdrop dimming options |
| UI | Minimal. Nothing covers the form or the user's hands |
| Platform | Browser app, deployed on Vercel. Not TouchDesigner (needs a shareable link and a code workflow) |
| Default printer | UMSI makerspace filament printer (model TBD, see section 11) |
| Second printer | A resin printer at home, used to test the export |
| Privacy | Hand tracking runs in the browser. Camera frames never leave the device |
| Graphics | Must stay safe on an Intel Iris Plus Mac with hand tracking on: the app lowers its own resolution and frame rate rather than saturate the GPU |

## 2. Stack

- Vite + TypeScript, plain Three.js (no React unless a later phase needs it)
- MediaPipe Tasks Vision `HandLandmarker` (in-browser; GPU delegate, CPU in safe graphics or as fallback)
- Vitest for unit tests
- Deployed on Vercel (camera access needs HTTPS, which Vercel provides)

## 3. Architecture

Keep the shape logic pure and separate from rendering. The renderer, the exporter, the tests and save files all read the same data: the clay and the strokes.

```
src/
  geometry/   pure TS, no Three.js imports. Clay brick grid, isosurface, display blocks, sculpt tools, air strokes,
              print solid, STL, checks, project packing (plus the old revolve exporter)
  tracking/   webcam + HandLandmarker, landmark smoothing
  gestures/   pose classifier with hysteresis, hand contacts, pen, spin
  render/     Three.js scene, materials, clay and stroke display meshes, hand overlay, cursor,
              video background, frame budget and graphics governor
  ui/         dock, panels (export, look, settings, tuning), onboarding, debug overlay
  app/        state, undo/redo, save/load, record mode, sculpt engine and worker, export worker
tests/        geometry, export, gesture and app-logic tests
reference/    stl-export-reference.mjs, material-test.html
```

### Data model

```ts
type Clay = {               // src/geometry/clay.ts
  nx: number; ny: number; nz: number   // 161 x 202 x 161 samples
  cell: number              // 1 mm
  bx: number; by: number; bz: number   // bricks of 8 x 8 x 8 samples along each axis
  bricks: (Uint8Array | null)[]        // null = all air, SOLID_BRICK = all clay, else 512
                                       // densities 0 (air) .. 255 (clay); the surface is at 127.5
}
type AirStroke = {          // src/geometry/airStroke.ts
  kind: 'line' | 'ribbon'
  thicknessMm: number       // a line's diameter, a ribbon's thickness
  widthMm: number           // a ribbon's width (a line's equals its thickness)
  points: Float64Array      // centerline in the clay frame, about 1 mm apart
}
```

Bricks are never changed in place: an edit puts a new brick in the table, so a copy of the clay is a copy of the table. Code that reads many samples (the tools, the mesher, the print solid) works on a dense copy kept in step with the bricks (`denseView`, `commitDense`). The sculpt engine, in a worker, owns the clay while it is shaped; the app's copy gets the changed bricks with each result (`src/app/clayEngine.ts`).

Everything is in millimeters. Internal axes are Y-up (Three.js), the spin axis at x = z = 0, the bed at y = 0. Only the STL writer converts to Z-up. Presets (lump, cup, bowl, vase, bud vase) are round profiles (`Shape`) filled into the clay grid.

## 4. Interaction

### 4.1 Camera overlay

- Webcam fills the window, mirrored, as the Three.js scene background (VideoTexture).
- The form sits at about chest height. The 3D camera is fixed while shaping so hand-to-clay mapping stays stable.
- Tracked hands are drawn again over the form (a soft mask from the landmarks), since a hand touching the form is between it and the camera.
- If the camera is off or denied: plain dark backdrop and mouse controls.

### 4.2 Contacts

Every tracked fingertip is a contact; there are no hand roles. Each contact is a small sphere on the vertical plane through the spin axis that faces the camera (a ray from the 3D camera through the mirrored screen point).

| Pose | Contacts | Effect on the clay |
|---|---|---|
| Extended fingertips, thumb | push | The clay can't be where the finger is; displaced clay bulges up around the dent (Keep volume) |
| Whole hand curled (fist) | scoop, at each finger's tip and middle joint | Clay inside the finger is carried away; reaching into the top digs a bowl |
| Pinch | grab, between thumb and index | Clay near the pinch moves with it, in or out |
| Open hand | palm, a big soft push | Flattens and smooths; pressed onto the top, or with the other palm onto the sides, it squashes the whole form (4.3) |
| A finger or hand lying flat on the surface, or any contact while `F` is held | smooth | Evens out bumps under the pad; never shrinks the form or thins a wall below the minimum |

Classifier rules: pinch ratio = distance(thumb tip, index tip) / distance(wrist, middle MCP), with hysteresis; a pose must hold about 120 ms; landmarks are smoothed (One Euro filter) first.

### 4.3 Shaping rules

- Throwing (2026-11-25): with the wheel spinning faster than 10 rpm, a push or palm shapes the whole ring at its height at once, as on a real wheel turning fast under a slow hand, and the clay it displaces rises instead of vanishing or bulging: squeezed from the side, onto the top of the form inside the ring (coning; collaring a cup lifts its rim); pressed down from above, onto the surface around the press (opening). Pushes on the same ring merge (two hands at one height, an open hand's fingertips).
- Slower than 10 rpm a touch sweeps the arc the clay turns through (partial rings, spirals); stopped, it shapes one spot. Scoop and pinch always act where they are.
- A contact first seen deep inside the clay (a hand passing in front) is ignored until it has been outside. A finger already pushing stays engaged up to 25 mm inside the surface (the clay is catching up); a contact moving faster than 200 mm/s, measured between tracking samples, is passing by and does nothing.
- Like clay (2026-11-25, replaces "gentle"): the clay ends at the fingertip (1.5 mm past it, not the finger's radius ahead of it) and keeps up with a hand pressing in (strength 20 by default, at most 150 mm/s). On the spinning wheel a fingertip held in cuts most of its depth in one pass and the whole ring within two turns. The open palm gives at a third of the strength.
- A thin wall (under 8 mm of clay behind the surface) bends instead of tearing: a deep press spreads wider, and one press bends it at most 6 mm. A scoop never digs a wall thinner than its minimum.
- Smoothing (2026-11-27): a fingertip or palm whose direction (the last finger joint to the tip; the wrist to the palm) lies within 30 degrees of the surface on the axis plane is a pad, not a tip, and smooths instead of pushing; it stays a pad up to 40 degrees. A finger already pushing keeps pushing, and a palm is a pad or not from when it lands until it lifts (end on it pushes over its whole size, so it must not flip mid-touch). Holding `F` makes every contact smooth. Under the pad (9 mm for a finger, the palm's size for a hand; the whole ring on a spinning wheel) the clay is blended, the surface ramp restored, and what the blend took is given back over a patch 8 mm wider, so a bump goes down and its clay spreads thin around it. Clay is never taken off where less than the minimum wall (two cells, 2 mm) lies behind the surface.
- Squash (2026-11-27): an open palm whose center comes down through the top of the form presses the whole form down: it gets shorter and as much wider, the volume kept (tuning: Squash keeps volume). Two open palms on opposite sides whose centers come in through the outline squeeze it: narrower and taller. The form follows the palms at up to 80 mm/s, only ever further, and lets go when a palm backs off 15 mm or is gone for 250 ms. While the palms press, the form is shown scaled and nothing else shapes it; on letting go the clay is resampled once and the strokes move with it. One squash goes at most to half, and stops where the form would leave the working volume. A palm over the top, or one of two placed at the sides, never dents.
- A touch session (until 400 ms without a change) is one undo step.

### 4.4 Spin

- Space stops and starts the wheel, wherever a click left the focus (a slider, a button); only a text field, a list, or a button reached with Tab keeps Space. A held Space toggles once. The dock has a wheel button (bars while it runs, a play mark while stopped), and Settings has the speed slider. With the wheel running, ← and → change the speed.
- With the wheel stopped the form turns on its axis (`src/gestures/turn.ts`); every input eases in, so nothing jumps:
  - ← and →: 15° a press; held longer than 0.3 s, steadily (tuning: Turn speed, 120°/s).
  - A plain mouse drag that starts on the form turns it, its surface following the pointer (a drag that shapes starts beside the form and comes in; Shift, Alt, `F` and `Q` drags are tools as before).
  - The turning pinch: the left hand (tuning: Turning pinch, left, right or off) pinching in the air and moving sideways turns the form like a turntable, until the pinch opens. That hand shapes nothing meanwhile. A pinch that closes on or near the clay pulls it as before. Not in draw mode, where a pinch draws.
  - Tuning: Turn follow (1: the surface moves with the hand).
- Hands never start, stop or speed the wheel.

### 4.5 Air drawing

- Draw mode (`D`): pinch to draw, release to finish (the mouse: drag). Each frame the pen's point on the axis plane is recorded in the clay's spinning frame, `(x cos a, y, x sin a)`, so a still pen against a spinning form draws a ring. The pen eases toward the tracked hand, and the path is resampled to 1 mm and smoothed (tuning: Stroke smoothing).
- Two pens on the Draw bar: **Line** (round) and **Ribbon** (a flat band with rounded edges whose broad face looks toward the spin axis: a ring is a band, a vertical stroke faces out). Thickness is the thin dimension, 0.6 to 12 mm (`[` `]`); `B` switches pen. Ribbon width is a tuning value (default 12 mm). The cursor is as wide as the stroke.
- The stroke shows live while drawn: red and pulsing until it reaches the form.
- **A stroke prints only if** it is at least the printer's minimum wall thick, and reaches at least 0.4 mm into the form or into another stroke that prints. Strokes that don't print stay, striped red, with the reason in a note ("Too thin to print: 0.8 mm, needs at least 1.2 mm", "Not touching the form", "Only touches strokes that don't reach the form"). For a loose stroke the note offers **Snap to surface** (`N`): the nearer end bends onto the nearest surface (the form or a stroke that prints), fading out along the stroke.
- Each stroke and each snap is one undo step. Loading a preset or Reset clears the strokes (undoable). Sculpting is off in draw mode.
- A webcam can't see depth: strokes are drawn on the plane through the axis that faces the camera. Spin the form to wrap round it, stop it to draw flat shapes like a handle.

### 4.6 Mouse and keyboard

Drag = push, Shift+drag = grab, Alt+drag = scoop; in draw mode a drag draws. Hold `F` and every touch (mouse or hands) smooths; hold `Q` and a mouse drag is an open palm, so a drag down through the top squashes. Space and arrows spin, and a drag on the stopped form turns it (4.4). `E` export, `L` look, `S` settings, `C` camera, `R` reset, `V` record, `P` perf report, Shift+T tuning, Cmd/Ctrl+Z undo.

### 4.7 Onboarding

First run only (remembered locally): camera permission, hand-detected indicator, low-light warning, then a walkthrough completed by doing each step: push, stop the wheel, scoop, pinch and pull, turn it. Skippable. Draw mode is not in the walkthrough yet.

## 5. Look and rendering

- Material presets, ported from `reference/material-test.html`: **Frosted resin** (default, rose tint), **Clear PETG**, **Silk**, **Glazed**, each with six tints. With the camera on (and in the fallbacks) each uses a cheap variant: no transmission, clearcoat, sheen, anisotropy or iridescence.
- The clay is drawn front faces only, with a depth pre-pass, so see-through materials show only the nearest surface. The display mesh is built in the sculpt worker in 32-cell blocks (32 mm); a touch rebuilds only the blocks whose bricks changed. Normals come from the density's gradient smoothed over its neighbors, so the surface shades as one skin. During a squash the form is drawn scaled.
- Strokes that print use the form's material; strokes that don't are striped red and pulse (still with reduced motion).
- Cursor: glowing dots at fingertip contacts, bright while shaping; in draw mode the pen dot.
- Overhang preview: optional red tint on surfaces steeper than the printer profile allows.
- **GPU budget.** Hand tracking and rendering share the GPU, and on the Intel Iris Plus Mac saturating it reset the graphics card (and, with a second GPU browser, hung the machine). While the camera runs, `GraphicsGovernor` (`src/render/frameBudget.ts`) sets resolution and frame rate from how late frames arrive: 1x at 60 fps to start, 1.25x after 4 s on time, down a level after half a second late (to 30 fps at the bottom), never back up past a level that overloaded. The hand overlay draws only over the hands' box. With the camera off, the full materials render at up to 1.5x, and if frames stay over 25 ms for 2 s the app switches to the cheap materials at 1x and says so.
- **Safe graphics** (Settings): 1x, 30 fps, hand tracking on the CPU, and the clay drawn from every other sample (a quarter of the triangles; the clay itself is unchanged). Turns on by itself when the WebGL context is lost and stays on until turned off. "Full graphics with the camera on" is the opposite, opt-in.

## 6. Export (STL)

The rules below were first written for the round model (`reference/stl-export-reference.mjs`, ported to `src/geometry/export.ts`, still tested). The app now exports the clay and strokes through `src/geometry/solid.ts` (item 9).

1. **Separate export mesh.** Never export the display mesh. Rebuild from the clay and stroke data.
2. **Closed outline** (round model): base center, outer wall up, rim, inner wall down, floor, back to the axis. Solid mode skips the inner wall.
3. **Watertight**: each directed edge once and its reverse once, consistent winding, positive signed volume. A failed watertight check blocks the download (it would be a bug).
4. **Wall thickness measured at right angles to the surface** (round model): horizontal offset = wall x sqrt(1 + slope^2). Inner radius never below minOpening / 2.
5. **Z-up for slicers**: convert (x, y, z) to (x, -z, y). This is a rotation. Swapping Y and Z would mirror the model and flip every normal.
6. **Binary STL**, units mm, file name `squlpture-YYYY-MM-DD-HHmm.stl`. Built in a worker.
7. **Never export a closed hollow shape** (round model). Hollow always means open at the top (resin would trap liquid inside).
8. Later: 3MF export (Bambu and Prusa prefer it).
9. **The form and the air strokes merge into one solid** (`src/geometry/solid.ts`). Both are signed distance fields: the clay's from its density grid, each stroke's exact. The union (the larger value), cut flat at the bed, is sampled on a fine lattice and meshed with marching tetrahedra, so it is closed and never self-intersecting by construction, whatever the strokes overlap. Only blocks near the surface are filled; no two vertices share a position. The lattice is 1 mm, finer for thin strokes (thinnest / 1.8, down to 0.5 mm) so a stroke at the printer minimum stays one piece. Strokes that don't print are left out.

### 6.1 Printer profiles

| Setting | Filament (default) | Resin |
|---|---|---|
| Wall | 2.0 mm (min 1.2; also the minimum stroke thickness) | 1.6 mm (min 1.0) |
| Floor | 2.5 mm | 2.0 mm |
| Min opening | 8 mm | 8 mm |
| Overhang warning | over 45 degrees | off (slicer adds supports) |
| Build volume | makerspace printer, TBD (placeholder 250 x 250 x 250 mm) | home printer, TBD (placeholder 120 x 68 x 150 mm) |
| Density for weight estimate | 1.24 g/cm3 (PLA) | 1.10 g/cm3 |

Profiles live in `src/geometry/printers.ts` so real printer numbers drop in later.

### 6.2 Checks before download

Shown in the export panel, each as pass or warning (warnings don't block):
- Watertight (must pass; if it fails, it's a bug)
- Fits the build volume (form and printing strokes; the form may be turned on the bed)
- Flat base on the bed
- Strokes join the form (a warning lists the strokes left out and why)
- Readout: height, max width, volume, estimated grams (stroke overlaps with the form counted twice: a slight overestimate)

### 6.3 Tests (Vitest)

- Round model exports (`tests/export.test.ts`, `tests/export-mesh.test.ts`): watertight, positive volume, outward normals, base at z = 0, hollow walls, Z-up keeps winding, byte-exact against the reference exporter
- Clay (`tests/clay.test.ts`): each tool, ring when spinning vs spot when stopped, displacement, thin walls bend, passing hands, mesh watertight after random sessions (all tools, flat fingers, squashes)
- Smoothing and squash (`tests/clayShape.test.ts`): bumps go and the volume stays, no shrinking, walls keep their thickness, pad or tip by angle; squash down and squeeze keep the volume and one valid solid, stopped and spinning, at 2 mm and 1 mm cells
- Brick grid (`tests/bricks.test.ts`): storage, copies sharing bricks, buffers for workers, seamless normals, old 2 mm files
- Sculpt engine (`tests/clayEngine.test.ts`): the app's copy and the blocks on screen always match the engine's clay
- Air strokes (`tests/airStroke.test.ts`): recording in the spinning frame, solids, which strokes print, preview agrees with the full check, snapping
- Form plus strokes (`tests/solid.test.ts`): watertight, one piece, no two vertices sharing a position, nothing under the bed, for rings, lines, handles, self-crossing strokes, strokes at the printer minimum, strokes beyond the clay grid and random sessions
- Graphics governor (`tests/frameBudget.test.ts`)
- Turning the stopped form (`tests/turn.test.ts`): a press is 15° and eased, a held key, drags, the pinch that turns against the pinch that pulls

## 7. Saving, undo, sharing

- Undo/redo (Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z) steps through the clay and the strokes together: a touch session, a stroke, a snap, a preset, a squash. About 40 steps, each sharing the bricks that did not change. Reset, starting presets: lump, cup, bowl, vase, bud vase.
- **Save project**: downloads a `.squlpture.json` (version 4: the clay's surface bricks, run-length packed, strokes, settings). Version 3 and 2 files (every sample of a 2 mm grid) are resampled to 1 mm on open; version 1 (round shape) files still open. STL can't be edited back into the app.
- Last session autosaves to localStorage (with try/catch).
- **Record mode**: hides all UI and records camera + form as a video (MediaRecorder on the canvas). This makes the portfolio demo clip.

## 8. Accessibility and trust

- Keyboard shortcuts for every tool; visible focus; reduced-motion setting slows the idle spin and turns off decorative motion.
- A short line in the UI: "Your camera stays on your device."
- Everything works with mouse only.

## 9. Build phases

Each phase ends with something that runs. Commit after each task.

### Phase 0: Setup
- [x] Scaffold Vite + TypeScript + Three.js + Vitest in this repo
- [x] Port `reference/stl-export-reference.mjs` to `src/geometry/` in TypeScript, with the tests in 6.3
- [ ] Deploy an empty page to Vercel
- **Done when**: tests pass and the deployed page loads

### Phase 1: Clay wheel with the mouse, plus export (round model; superseded by Phase 7)
- [x] Shape model, presets, display mesh, spin, mouse tools, undo/redo, printer profiles, export panel, STL download

### Phase 2: Camera and hand tracking
- [x] Mirrored webcam as scene background, permission and denied states
- [x] HandLandmarker, landmark smoothing, hand-detected indicator
- [x] Fingertip cursor mapped onto the axis plane
- **Done when**: the cursor follows the fingertip on the form without visible lag or jitter at rest

### Phase 3: Gestures (round model; superseded by Phase 7)
- [x] Classifier with hysteresis and hold time, onboarding walkthrough

### Phase 4: Air drawing (rebuilt 2026-11-25; silhouette drawing removed)
- [x] Lines and ribbons in the spinning frame, Draw bar with thickness, live preview, undo per stroke
- [x] Which strokes print, with the reason; snap a loose end to the nearest surface
- [x] Export merges the form and every stroke that prints into one watertight solid, with tests
- [ ] Hands-on test with a real hand and a slicer
- [ ] Draw mode in the walkthrough
- **Done when**: a ribbon wrapped round a spinning form and a handle drawn with it stopped export as one solid that opens in a slicer with no repair

### Phase 5: Look and polish
- [x] Material presets and tints from the material test; video refraction through translucent presets
- [x] Overhang tint, performance fallback, graphics governor, safe graphics
- [x] Save/open project, autosave
- [ ] Frame time measured on the Intel Iris Plus Mac with tracking on (target: under 20 ms)
- **Done when**: it looks finished at 1280 x 720 and on a 13-inch laptop screen

### Phase 6: Portfolio
- [x] Record mode
- [ ] README with a short demo GIF and a photo of a real print
- [x] Privacy line, accessibility pass (keyboard, focus, reduced motion)

### Phase 8: Sculpting power (`prompts/06-sculpting-power.md`, 2026-11-27)
- [ ] Part 0: tracking at 20 Hz or more, fingertip prediction
- [x] Part 1: brick grid at 1 mm in a sculpt worker, smooth shading, squash, smoothing (built; not yet tested with real hands)
- [ ] Part 2: hands as 3D tools
- [ ] Part 3: draw becomes clay
- [ ] Part 4: looks
- [ ] Part 5: show it

### Phase 7: Free-form clay (2026-11-24)
- [x] Clay core: density grid, marching tetrahedra, tools in the spinning frame, tests
- [x] In the app: sculpt with hands and mouse, chunked display, undo per touch session
- [x] Export and saving from the clay, project version 2
- [x] Pushes displace clay, gentler, passing hands ignored
- [ ] Emmaline's hands-on test of the latest shaping fixes
- **Done when**: she can dent one side with the wheel stopped, scoop a bowl, pull a spout and cut a ring, and it feels like sculpting

### Stretch
- 3MF export
- Depth for air strokes
- Form follows the user's position using face or shoulder tracking
- "Describe a pot" text prompt that generates a starting profile with AI

## 10. Out of scope for now

Accounts, a gallery, mobile layout, multiplayer, sound.

## 11. Open questions

- Makerspace printer model and build volume (fill in the filament profile)
- Home resin printer model and build volume (fill in the resin profile)
- Final app name (repo is `squlpture`)
- Which parts of `prompts/04-real-pottery-and-looks.md` still apply after the move to free-form clay
