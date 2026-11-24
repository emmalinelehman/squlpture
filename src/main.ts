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
if (import.meta.env.DEV) (window as unknown as { squl: App }).squl = app; // for debugging and screenshot scripts
