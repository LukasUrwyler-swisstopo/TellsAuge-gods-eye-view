import { createCubeStats, differences, medianNmad, shiftStep } from './cubeModel.js';
import { chooseField, matchPoints, prepareImage } from './flowModel.js';

/** @file Rechnet den Data Cube neben der Karte her (cubeModel.js, flowModel.js); Aufträge der Reihe nach. */
let stats = null;
const JOBS = {
  start: (set) => {
    stats = createCubeStats(set);
  },
  block: (block) => stats.add(block),
  finish: () => {
    const out = stats.finish();
    stats = null;
    return { out, move: Object.values(out.layers).map((values) => values.buffer) };
  },
  shift: ({ ref, moved, width, height, res }) => ({ out: shiftStep(ref, moved, width, height, res) }),
  flow: ({ a, b, points, plan }) => ({ out: matchPoints(prepareImage(a, plan), prepareImage(b, plan), points, plan) }),
  choose: ({ found, options }) => ({ out: chooseField(found, options) }),
  spread: ({ a, b }) => ({ out: medianNmad(differences(a, b)) }),
};
self.onmessage = ({ data: { id, job, payload } }) => {
  try {
    const { out = null, move = [] } = JOBS[job](payload) ?? {};
    self.postMessage({ id, out }, move);
  } catch (error) {
    self.postMessage({ id, error: error?.message || String(error) });
  }
};
