import { App } from './app/app';
import { Stage } from './render/stage';

let stage: Stage;
try {
  stage = new Stage(document.body);
} catch (e) {
  document.getElementById('err')!.style.display = 'grid';
  throw e;
}
new App(stage).start();
