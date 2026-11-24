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
// for debugging and screenshot scripts; in production builds only with ?debug in the URL
if (import.meta.env.DEV || new URLSearchParams(location.search).has('debug')) (window as unknown as { squl: App }).squl = app;
