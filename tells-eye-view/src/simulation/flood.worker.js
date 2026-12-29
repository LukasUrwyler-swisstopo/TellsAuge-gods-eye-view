import { runFlood } from './floodRun.js';
import { createCpuSolver } from './shallowWater.js';
import { createGpuSolver } from './shallowWaterGpu.js';

/**
 * @file Worker der Hochwassersimulation: rechnet neben der Oberfläche und
 * meldet Fortschritt, Zeitbilder und das Ergebnis (floodTool.js).
 *
 * Eingang: `{type: 'start', model, run, engine}` oder `{type: 'stop'}`.
 * Ausgang: `{type: 'engine' | 'progress' | 'frame' | 'done' | 'error', …}`.
 * @module simulation/flood.worker
 */

/** Millisekunden zwischen zwei Meldungen; dazwischen kommt `stop` an. */
const REPORT_MS = 120;
let stop = false;

/** Tiefen als Millimeter (0 … 65.535 m): halb so viel Speicher für den Ablauf. */
function toMillimetres(depth) {
  const out = new Uint16Array(depth.length);
  for (let i = 0; i < depth.length; i += 1) out[i] = Math.min(65535, Math.round(depth[i] * 1000));
  return out;
}

async function start({ model, run, engine }) {
  let solver = null;
  try {
    if (engine !== 'cpu') {
      try {
        solver = createGpuSolver(model);
      } catch (error) {
        console.warn('[Flood] GPU not usable:', error);
      }
    }
    solver ??= createCpuSolver(model);
    postMessage({ type: 'engine', engine: solver.engine, name: solver.name ?? '' });
    let reported = performance.now();
    let latest = null;
    const result = await runFlood(solver, run, {
      onFrame({ depth, ...frame }) {
        const values = toMillimetres(depth);
        postMessage({ type: 'frame', ...frame, depth: values }, [values.buffer]);
      },
      onProgress: (progress) => {
        latest = progress;
      },
      async pause() {
        if (performance.now() - reported < REPORT_MS) return false;
        postMessage({ type: 'progress', ...latest });
        await new Promise((resolve) => setTimeout(resolve, 0));
        reported = performance.now();
        return stop;
      },
    });
    const { maxDepth, maxSpeed, maxFlow, arrival } = result;
    postMessage({ type: 'done', ...result }, [maxDepth.buffer, maxSpeed.buffer, maxFlow.buffer, arrival.buffer]);
  } catch (error) {
    postMessage({ type: 'error', code: error?.code ?? '', message: error?.message || String(error) });
  } finally {
    solver?.destroy();
  }
}

addEventListener('message', ({ data }) => {
  if (data?.type === 'stop') stop = true;
  else if (data?.type === 'start') void start(data);
});
