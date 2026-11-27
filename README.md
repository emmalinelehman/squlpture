# squlpture

Shape a 3D form with your hands in front of your webcam, then export it as an STL for 3D printing.

The camera fills the screen like a mirror and the form floats in front of you on a turntable. One hand spins the wheel, the other presses, pulls and smooths the form, like clay. Everything runs in the browser.

<!-- TODO: add the demo clip and a photo of a real print, then delete this comment.
![Shaping a vase by hand](docs/demo.gif)
![The printed vase](docs/print.jpg)
-->

## Run it

```
npm install
npm run dev
```

Open the address Vite prints (use `localhost`, the camera needs a secure page). The first run downloads the hand-tracking model into `public/mediapipe/`.

Works without a camera too: every tool has a mouse fallback.

## Hands

By default the left hand spins and the right hand shapes. The swap button (or `X`) turns that around.

| Gesture | Hand | What it does |
|---|---|---|
| Open palm, swipe sideways | Spin hand | Spins the turntable. It coasts and slows like a lazy Susan |
| Fist | Spin hand | Brakes |
| Point | Shape hand | Press: the wall moves in to your fingertip |
| Pinch at the wall | Shape hand | Pull: the wall follows the pinch in or out |
| Pinch at or above the rim | Shape hand | Raises or lowers the height |
| Open palm | Shape hand | Smooths the form near your hand |
| Fist, or hand down | Shape hand | Rest |

The form only changes while it spins, and faster spin shapes faster.

**Air drawing**: choose Draw (`D`), then pinch and draw lines or ribbons in the air around the form. While it spins, a stroke wraps round it. Strokes must touch the form (or another stroke that does) and be at least the printer's minimum thickness; those that don't are striped red with the reason, and `N` snaps a loose one onto the nearest surface. The export merges the form and the strokes into one solid.

## Mouse and keyboard

| Action | Input |
|---|---|
| Draw mode, then drag to draw | `D` |
| Line or ribbon, thinner, thicker (draw mode) | `B`, `[`, `]` |
| Snap a loose stroke to the surface | `N` |
| Pull, smooth without switching tools | Shift+drag, Alt+drag |
| Height | Drag from the rim |
| Spin faster, slower, stop | `→` `←` Space, or the slider |
| Undo, redo | Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z |
| Reset to the starting shape | `R` |
| Camera on/off, soften the backdrop, swap hands | `C` `B` `X` |
| Look (material, color, overhangs, reduce motion) | `L` |
| Export panel | `E` |
| Save project, open project | Cmd/Ctrl+S, Cmd/Ctrl+O |
| Record a video (hides the controls) | `V`, stop with `V` or Esc |

## Printing

The export panel has two printer profiles (filament and resin), a solid or hollow mode, and checks before download: watertight, wall thickness, overhangs, fits the build volume, flat base. It also shows height, width, volume and an estimated weight.

- STL files are binary, in millimeters, Z-up, named `squlpture-YYYY-MM-DD-HHmm.stl`.
- **Solid** is meant for your slicer's vase (spiral) mode. **Hollow** is always open at the top, with the wall measured at right angles to the surface.
- The export is rebuilt from the shape at higher detail than the preview, and is never downloaded unless it is watertight.
- Build volumes in `src/geometry/printers.ts` are placeholders until the real printers are filled in.

A project (`.squlpture.json`) keeps the shape and settings so you can come back to it. An STL cannot be opened back into the app. The last session is also restored automatically.

## Privacy

Your camera stays on your device. Hand tracking (MediaPipe HandLandmarker) runs in the browser, the model and its runtime are served from this site, and no video is uploaded or analyzed anywhere else. Recordings and exports are saved straight to your computer.

## Development

| Command | What it does |
|---|---|
| `npm run dev` | Local dev server |
| `npm test` | Vitest: geometry, export, gestures, project files |
| `npm run typecheck` | TypeScript check |
| `npm run build` | Typecheck and production build to `dist/` |
| `node reference/stl-export-reference.mjs` | Regenerates and checks the test cups in `test-prints/` |

```
src/
  geometry/   pure TypeScript, no Three.js: clay brick grid, sculpt tools, air strokes, print solid, STL, checks
  tracking/   webcam, HandLandmarker, landmark smoothing, low-light check
  gestures/   pose and gesture classifier, hand roles, swipe and turntable physics
  render/     Three.js scene, materials, display mesh, video backdrop
  ui/         camera chip, hands indicator, onboarding, look and export panels
  app/        state and frame loop, tools, undo/redo, project files, recorder
tests/        Vitest
reference/    the tested export reference and the material test page
test-prints/  two 50 mm test cups (hollow for resin, solid for filament vase mode)
```

Add `?debug` to the URL to show the pinch ratio and pose in the corner and expose the app as `window.squl`. `?onboarding` replays the first-run walkthrough. `?perf=off` keeps the full material even when frames run slow. `?sculpt=main` runs sculpting on the main thread instead of its worker, and `?mesh=2` draws the clay from every other sample. Press `P` (or open with `?perf`) to record a 10-second performance report you can copy.

`SPEC.md` has the full plan and the reasons behind the decisions.
