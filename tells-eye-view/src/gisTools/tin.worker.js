import { buildTin } from './tin.js';

/** @file Worker des Werkzeugs "TIN" (tinTool.js): rechnet `buildTin`. */
addEventListener('message', ({ data: { points, options } }) => {
  try {
    let reported = 0;
    const result = buildTin(points, {
      ...options,
      onProgress(value) {
        if (performance.now() - reported < 100) return;
        reported = performance.now();
        postMessage({ type: 'progress', value });
      },
    });
    postMessage({ type: 'done', result }, [result.values.buffer, ...(result.faces ? [result.faces.heads.buffer, result.faces.coords.buffer] : [])]);
  } catch (error) {
    postMessage({ type: 'error', code: error?.code ?? '', message: error?.message || String(error) });
  }
});
