# squlpture: spec

A web app where you shape a 3D form with your hands in front of your webcam, then export it as an STL for 3D printing. The camera feed fills the screen like a mirror and the form floats in front of you, spinning on a turntable you control with a hand gesture.

Reference for the feel: an Instagram piece by sonicdeadhorse (ink drawn in the air, painting spins around the body). We take the overlay-on-camera presentation, the spin, and ribbons and lines drawn in the air around a spinning form from it. We do not take the ink splatter look.

---

## 1. Decisions made

| Topic | Decision |
|---|---|
| Main mode | **Clay wheel**: start from a lump, press, pull and smooth it while it spins |
| Second mode | **Air drawing** (2026-11-25, replaces silhouette drawing): pinch and draw lines and ribbons in the air around the form, recorded in its spinning frame so drawing while it spins wraps them round it. They print merged with the form |
| Look | Shiny or semi-translucent material, no clay brown, no ink splatter. Default preset: frosted resin |
| Display | Mirrored webcam feed full screen, form rendered on top. No studio background |
| UI | Minimal. Nothing covers the form or the user's hands |
| Platform | Browser app, deployed on Vercel. Not TouchDesigner (needs a shareable link and a code workflow) |
| Default printer | UMSI makerspace filament printer (model TBD, see section 11) |
| Second printer | A resin printer at home, used to test the export |
| Privacy | Hand tracking runs in the browser. Camera frames never leave the device |

## 2. Stack

- Vite + TypeScript, plain Three.js (no React unless a later phase needs it)
- MediaPipe Tasks Vision `HandLandmarker` (in-browser, GPU delegate)
- Vitest for unit tests
- Deployed on Vercel (camera access needs HTTPS, which Vercel provides)

## 3. Architecture

Keep the shape logic pure and separate from rendering. The renderer, the exporter, the tests and save files all read the same shape data.

```
src/
  geometry/   pure TS, no Three.js imports. Profile model, sculpt ops, outline, revolve, STL, checks
  tracking/   webcam + HandLandmarker, landmark smoothing
  gestures/   gesture classifier with hysteresis, hand roles, spin physics
  render/     Three.js scene, materials, display mesh, cursor, video background
  ui/         dock, onboarding, readouts, warnings
  app/        state, undo/redo, save/load, record mode
tests/        geometry and export tests
reference/    stl-export-reference.mjs (tested exporter to port), material-test.html
```

### Shape model

```ts
type Shape = {
  heightMm: number          // 20..printer max, default 100
  radii: number[]           // outer radius in mm at evenly spaced heights, base to rim, ~200 rows
  wallMm: number            // default from printer profile
  floorMm: number           // default 2.5
  mode: 'hollow' | 'solid'
}
```

Everything is in millimeters. Internal axes are Y-up (Three.js). Only the STL writer converts to Z-up.

## 4. Interaction

### 4.1 Camera overlay

- Webcam fills the window, mirrored. Use it as the Three.js scene background (VideoTexture) so translucent materials refract the user behind the form.
- The form sits centered at about chest height. The 3D camera is fixed while shaping so hand-to-clay mapping stays stable.
- One control to dim or blur the feed (off, low, high) so the form reads against a busy room.
- If the camera is off or denied: plain dark backdrop and mouse controls.

### 4.2 Hand roles

- Default: **left hand spins, right hand shapes**. A setting swaps them.
- MediaPipe handedness labels assume an unmirrored image. Verify which label maps to the user's actual left hand in the mirrored view and write a test for the mapping.

### 4.3 Gestures

| Gesture | Hand | Action |
|---|---|---|
| Open palm swipe left/right | Spin hand | Spins the turntable with momentum and friction, like a lazy Susan |
| Fist | Spin hand | Brakes to a stop |
| Point (index extended) | Shape hand | Press: wall moves in to the fingertip where it crosses the outline |
| Pinch (thumb + index) | Shape hand | Grab: wall follows the pinch in or out |
| Pinch above or at the rim | Shape hand | Raise or lower the height |
| Open palm | Shape hand | Smooth the profile near the hand's height |
| Fist or hand down | Shape hand | Rest. No effect |

Classifier rules:
- Pinch ratio = distance(thumb tip, index tip) / distance(wrist, middle MCP). Start pinch below 0.30, end above 0.42 (hysteresis so it doesn't flicker).
- A gesture must hold for about 120 ms before it takes effect.
- Smooth landmark positions (One Euro filter or exponential smoothing) before anything else uses them.

### 4.4 Shaping rules

- Map the fingertip by casting a ray from the 3D camera through its (mirrored) screen position onto the vertical plane through the spin axis that faces the camera. Horizontal distance to the axis = target radius, height = target row.
- **The form only changes while it spins**, and shaping speed scales with spin speed. This matches pottery and hides tracking noise.
- Changes ease toward the target with a smooth falloff over neighboring rows (gaussian, width about 6% of height), never snapping.
- Clamp radius: minimum = minOpening / 2 + wall (hollow mode), maximum = half the printer bed's smaller side.
- Undo snapshot is taken when a shaping gesture starts, not every frame.

### 4.5 Air drawing

- Draw mode (`D`): pinch to draw, release to finish (the mouse: drag). Each frame the pen's point on the axis plane is recorded in the clay's spinning frame, `(x cos a, y, x sin a)`, so a still pen against a spinning form draws a ring. The path is resampled to 1 mm and smoothed (tuning: Stroke smoothing).
- Two pens on the Draw bar: **Line** (round) and **Ribbon** (a flat band with rounded edges whose broad face looks toward the spin axis: a ring is a band, a vertical stroke faces out). Thickness is the thin dimension, 0.6 to 12 mm (`[` `]`); `B` switches pen. Ribbon width is a tuning value.
- The stroke shows live while drawn: red and pulsing until it reaches the form.
- **A stroke prints only if** it is at least the printer's minimum wall thick, and reaches at least 0.4 mm into the form or into another stroke that prints. Strokes that don't print stay, striped red, with the reason in a note ("Too thin to print: 0.8 mm, needs at least 1.2 mm", "Not touching the form", "Only touches strokes that don't reach the form"). For a loose stroke the note offers **Snap to surface** (`N`): the nearer end bends onto the nearest surface (the form or a stroke that prints), fading out along the stroke.
- Each stroke and each snap is one undo step. Loading a preset or Reset clears the strokes (undoable).
- A webcam can't see depth: strokes are drawn on the plane through the axis that faces the camera. Spin the form to wrap round it, stop it to draw flat shapes like a handle.

### 4.6 Mouse fallback

Drag = press, Shift+drag = pull, Alt+drag = smooth, drag at the rim = height, arrow keys or a slider = spin. Needed for users without a camera and for faster debugging.

### 4.7 Onboarding

First run only (remembered locally): camera permission, "hand detected" indicator, low-light warning, then a 4-step gesture walkthrough the user completes by doing each gesture. Skippable.

## 5. Look and rendering

- Material presets, ported from `reference/material-test.html`: **Frosted resin** (default), **Clear PETG**, **Silk**, **Glazed**, each with six tints. Presets are named after real print materials so the preview roughly matches the print.
- Turntable plate under the form. Soft rim light so the outline reads against video.
- Display mesh: about 128 segments, rebuilt only when the shape changes.
- Cursor: small glowing dot at the shaping fingertip, color by gesture. Small text label for the current gesture in a corner.
- Overhang preview: optional red tint on surfaces steeper than the printer profile allows.
- Performance: target 60 fps rendering, hand tracking about 30 Hz. If frame time stays over 25 ms for 2 seconds, switch to a non-transmission version of the material and say so in a small notice.

## 6. Export (STL)

`reference/stl-export-reference.mjs` implements and tests these rules. Port it to `src/geometry/` first.

1. **Separate export mesh.** Never export the display mesh. Rebuild from the shape at higher detail: 256 segments, rows resampled with a smooth spline.
2. **Closed outline**: base center, outer wall up, rim, inner wall down, floor, back to the axis. Solid mode skips the inner wall.
3. **Watertight**: seam vertices shared (index wraps at 360 degrees), axis points merged to one vertex, consistent winding, flip if signed volume is negative.
4. **Wall thickness measured at right angles to the surface**: horizontal offset = wall x sqrt(1 + slope^2). Inner radius never below minOpening / 2, so the vessel can't seal itself.
5. **Z-up for slicers**: convert (x, y, z) to (x, -z, y). This is a rotation. Swapping Y and Z would mirror the model and flip every normal.
6. **Binary STL**, units mm, file name `squlpture-YYYY-MM-DD-HHmm.stl`.
7. **Never export a closed hollow shape.** Hollow always means open at the top (resin would trap liquid inside).
8. Later: 3MF export (Bambu and Prusa prefer it), and a project file (section 7).
9. **Air strokes merge with the form into one solid** (`src/geometry/solid.ts`). Both are signed distance fields: the clay's from its density grid, each stroke's exact. The union (the larger value), cut flat at the bed, is sampled on a fine lattice and meshed with marching tetrahedra, so it is closed and never self-intersecting by construction, whatever the strokes overlap. Only blocks near the surface are filled. The lattice is 1 mm, finer for thin strokes (thinnest / 1.8, down to 0.5 mm) so a stroke at the printer minimum stays one piece. Strokes that don't print are left out.

### 6.1 Printer profiles

| Setting | Filament (default) | Resin |
|---|---|---|
| Default mode | Solid (for slicer vase/spiral mode) | Hollow, open top |
| Wall | 2.0 mm (min 1.2) | 1.6 mm (min 1.0) |
| Floor | 2.5 mm | 2.0 mm |
| Min opening | 8 mm | 8 mm |
| Overhang warning | over 45 degrees | off (slicer adds supports) |
| Build volume | makerspace printer, TBD (placeholder 250 x 250 x 250 mm) | home printer, TBD (placeholder 120 x 68 x 150 mm) |
| Density for weight estimate | 1.24 g/cm3 (PLA) | 1.10 g/cm3 |

Profiles live in one config file so real printer numbers drop in later.

### 6.2 Checks before download

Shown in a small export panel, each as pass or warning (warnings don't block):
- Watertight (must pass; if it fails, it's a bug)
- Wall at or above the profile minimum everywhere
- Overhang within limit (filament only)
- Fits the build volume
- Flat base on the bed
- Strokes join the form (a warning lists the strokes left out and why)
- Readout: height, max width, wall, volume, estimated grams

### 6.3 Tests (Vitest)

- Every export is watertight (each directed edge appears once and its reverse once)
- Signed volume is positive; outer wall normals point away from the axis
- Bounding box: base at z = 0, height matches `heightMm`
- Hollow mode: inner radius never below minOpening / 2; wall thickness along the normal within 5% of `wallMm` on a sloped test profile
- Z-up conversion keeps winding (normals still outward after conversion)
- Form plus strokes (`tests/solid.test.ts`): watertight, one piece, no two vertices sharing a position, nothing under the bed, for rings, lines, handles, self-crossing strokes, strokes at the printer minimum, strokes beyond the clay grid and random sessions

## 7. Saving, undo, sharing

- Undo/redo (Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z), reset, starting presets: cup, bowl, vase, bud vase.
- **Save project**: downloads a small `.squlpture.json` with the shape and settings. Open project loads it back. STL can't be edited back into the app.
- Last session autosaves to localStorage (with try/catch).
- **Record mode**: hides all UI and records camera + form as a video (MediaRecorder on a composited canvas). This makes the portfolio demo clip.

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

### Phase 1: Clay wheel with the mouse, plus export
- [x] Shape model, presets, display mesh from the shape
- [x] Turntable spin (slider + arrow keys), shaping only while spinning
- [x] Mouse tools: press, pull, smooth, height
- [x] Undo/redo, reset
- [x] Printer profiles, export panel with checks and readouts, STL download
- **Done when**: an STL made in the app opens in Lychee or Chitubox (resin) and in Bambu Studio or PrusaSlicer with no repair warnings, at the right size

### Phase 2: Camera and hand tracking
- [x] Mirrored webcam as scene background, permission and denied states
- [x] HandLandmarker, landmark smoothing, hand-detected indicator
- [x] Fingertip cursor mapped onto the axis plane
- [x] Dim/blur control
- **Done when**: the cursor follows the fingertip on the form without visible lag or jitter at rest

### Phase 3: Gestures
- [x] Classifier with hysteresis and hold time; on-screen gesture label
- [x] Hand roles and the swap setting
- [x] Spin gesture with momentum, fist to brake
- [x] Press, pull, height, smooth, rest
- [x] Onboarding walkthrough
- **Done when**: a first-time user can make a cup with hands only, without reading instructions outside the app

### Phase 4: Air drawing (rebuilt 2026-11-25; silhouette drawing removed)
- [x] Lines and ribbons in the spinning frame, Draw bar with thickness, live preview, undo per stroke
- [x] Which strokes print, with the reason; snap a loose end to the nearest surface
- [x] Export merges the form and every stroke that prints into one watertight solid, with tests
- [ ] Hands-on test with a real hand and a slicer
- **Done when**: a ribbon wrapped round a spinning form and a handle drawn with it stopped export as one solid that opens in a slicer with no repair

### Phase 5: Look and polish
- [x] Material presets and tints from the material test; video refraction through translucent presets
- [x] Overhang tint, performance fallback
- [x] Save/open project, autosave
- **Done when**: it looks finished at 1280 x 720 and on a 13-inch laptop screen

### Phase 6: Portfolio
- [x] Record mode
- [ ] README with a short demo GIF and a photo of a real print
- [x] Privacy line, accessibility pass (keyboard, focus, reduced motion)

### Stretch
- 3MF export
- Hands drawn in front of the form (MediaPipe segmentation)
- Form follows the user's position using face or shoulder tracking
- "Describe a pot" text prompt that generates a starting profile with AI

## 10. Out of scope for now

Accounts, a gallery, mobile layout, multiplayer, sound, non-round (asymmetric) sculpting.

## 11. Open questions

- Makerspace printer model and build volume (fill in the filament profile)
- Home resin printer model and build volume (fill in the resin profile)
- Final app name (repo is `squlpture`)
