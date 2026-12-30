import { buffersOf, createTinSession } from './tinSession.js';

/** @file Worker der TIN-Werkzeuge (tinTool.js, rasterTinTool.js, editTinTool.js). */
const session = createTinSession();
addEventListener('message', ({ data: { task, payload } }) => {
  try {
    let reported = 0;
    const result = session.run(task, payload, (value) => {
      if (performance.now() - reported < 100) return;
      reported = performance.now();
      postMessage({ type: 'progress', value });
    });
    postMessage({ type: 'done', result }, buffersOf(result));
  } catch (error) {
    postMessage({ type: 'error', code: error?.code ?? '', message: error?.message || String(error) });
  }
});
