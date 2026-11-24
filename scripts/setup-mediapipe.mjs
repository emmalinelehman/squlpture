// Self-hosts the MediaPipe hand tracking assets so the app loads nothing from a CDN at runtime:
//  - copies the WASM runtime from node_modules/@mediapipe/tasks-vision/wasm to public/mediapipe/wasm
//  - downloads the hand landmarker model to public/mediapipe/hand_landmarker.task (checksum pinned)
// Runs before `npm run dev` and `npm run build`. Both outputs are gitignored.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'mediapipe');
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const MODEL_SHA256 = 'fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1';

mkdirSync(join(out, 'wasm'), { recursive: true });
const wasmSrc = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
for (const f of readdirSync(wasmSrc)) copyFileSync(join(wasmSrc, f), join(out, 'wasm', f));

const modelPath = join(out, 'hand_landmarker.task');
const sha = buf => createHash('sha256').update(buf).digest('hex');
if (!existsSync(modelPath) || sha(readFileSync(modelPath)) !== MODEL_SHA256) {
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error(`model download failed: ${res.status} ${res.statusText}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (sha(buf) !== MODEL_SHA256) throw new Error('hand_landmarker.task checksum mismatch; refusing to use it');
  writeFileSync(modelPath, buf);
  console.log(`downloaded hand_landmarker.task (${(buf.length / 1e6).toFixed(1)} MB)`);
}
