import { buffersOf } from './tinSession.js';
import { buildSplats } from './splatModel.js';

/** @file Worker des Werkzeugs "3D-Splatting" (splatTool.js); Antworten wie tin.worker.js. */
addEventListener('message', ({ data: { payload } }) => {
  try {
    let reported = 0;
    const result = buildSplats(payload.points, {
      ...payload.options,
      onProgress: (value) => {
        if (performance.now() - reported < 100) return;
        reported = performance.now();
        postMessage({ type: 'progress', value });
      },
    });
    postMessage({ type: 'done', result }, buffersOf(result));
  } catch (error) {
    postMessage({ type: 'error', code: error?.code ?? '', message: error?.message || String(error) });
  }
});
