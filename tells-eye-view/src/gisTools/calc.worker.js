import { CALC_TASKS } from './calcTasks.js';
import { buffersOf } from './tinSession.js';

/** @file Worker der Werkzeuge aus formTool.js; Antworten wie tin.worker.js. */
addEventListener('message', ({ data: { task, payload } }) => {
  try {
    let reported = 0;
    const result = CALC_TASKS[task](payload, (value) => {
      if (performance.now() - reported < 100) return;
      reported = performance.now();
      postMessage({ type: 'progress', value });
    });
    postMessage({ type: 'done', result }, buffersOf(result));
  } catch (error) {
    postMessage({ type: 'error', code: error?.code ?? '', message: error?.message || String(error) });
  }
});
