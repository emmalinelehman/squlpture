import { App } from './app/app';
import { Stage } from './render/stage';

let stage: Stage;
try {
  stage = new Stage(document.body);
} catch (e) {
  document.getElementById('err')!.style.display = 'grid';
  throw e;
}
const app = new App(stage);
app.start();

// The GPU can reset under load (or when another app needs it). Keep the page alive and reload
// once the browser gives the graphics back; the shape is autosaved, so nothing is lost.
const SAFE_KEY = 'squlpture.safeGraphics';
stage.canvas.addEventListener('webglcontextlost', e => {
  e.preventDefault(); // allows the browser to restore the context
  app.onGraphicsLost();
  try { sessionStorage.setItem(SAFE_KEY, '1'); } catch { /* ignore */ }
  const err = document.getElementById('err')!;
  err.textContent = 'The graphics card reset. Restoring…';
  err.style.display = 'grid';
  setTimeout(() => {
    if (!stage.renderer.getContext().isContextLost()) return;
    err.textContent = 'The graphics card reset and the browser has not given it back. Your shape is saved: quit the browser completely, open it again and reload this page.';
  }, 6000);
});
stage.canvas.addEventListener('webglcontextrestored', () => location.reload());
// for debugging and screenshot scripts; in production builds only with ?debug in the URL
if (import.meta.env.DEV || new URLSearchParams(location.search).has('debug')) (window as unknown as { squl: App }).squl = app;
