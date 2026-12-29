import { cropFrame, runSlide } from './slideRun.js';
import { createCpuSolver } from './shallowWater.js';
import { createGpuSolver } from './shallowWaterGpu.js';

/**
 * @file Worker des Bergsturzes (slideTool.js), Meldungen wie flood.worker.js:
 * Eingang `{type: 'start', model, run, engine}` oder `{type: 'stop'}`,
 * Ausgang `{type: 'engine' | 'progress' | 'frame' | 'done' | 'error', …}`.
 * @module simulation/slide.worker
 */

const REPORT_MS = 120;
let stop = false;

async function start({ model, run, engine }) {
  let solver = null;
  try {
    if (engine !== 'cpu') {
      try {
        solver = createGpuSolver(model);
      } catch (error) {
        console.warn('[Slide] GPU not usable:', error);
      }
    }
    solver ??= createCpuSolver(model);
    postMessage({ type: 'engine', engine: solver.engine, name: solver.name ?? '' });
    let reported = performance.now();
    let latest = null;
    const result = await runSlide(solver, model, run, {
      onFrame(state) {
        const { time, stored, outflow, top, mean } = state;
        const frame = cropFrame(state, model.width, model.height);
        postMessage({ type: 'frame', time, stored, outflow, top, mean, ...frame }, [frame.depth.buffer, frame.east.buffer, frame.south.buffer]);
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
    const { maxDepth, maxSpeed, arrival } = result;
    postMessage({ type: 'done', time: result.time, steps: result.steps, stopped: result.stopped, atRest: result.atRest, maxDepth, maxSpeed, arrival }, [maxDepth.buffer, maxSpeed.buffer, arrival.buffer]);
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
