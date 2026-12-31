/** @file Aufträge an einen Worker und Aufgaben mit begrenzter Gleichzeitigkeit. @module dataCube/workerLink */

/** Auftragskanal zum Worker (cube.worker.js). */
export function connectWorker(create, signal) {
  const worker = create();
  const waiting = new Map();
  let id = 0;
  const fail = (error) => {
    for (const { reject } of waiting.values()) reject(error);
    waiting.clear();
  };
  worker.onmessage = ({ data }) => {
    const entry = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error) entry?.reject(new Error(data.error));
    else entry?.resolve(data.out);
  };
  worker.onerror = (event) => fail(new Error(event.message || 'Worker'));
  const abort = () => {
    worker.terminate();
    fail(new DOMException('Aborted', 'AbortError'));
  };
  signal?.addEventListener('abort', abort, { once: true });
  return {
    run: (job, payload, move = []) =>
      new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        id += 1;
        waiting.set(id, { resolve, reject });
        worker.postMessage({ id, job, payload }, move);
      }),
    close() {
      signal?.removeEventListener?.('abort', abort);
      worker.terminate();
    },
  };
}

/** Aufgaben mit höchstens `limit` gleichzeitig, Ergebnisse in ihrer Reihenfolge. */
export async function pooled(count, limit, run) {
  const out = new Array(count);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, count) }, async () => {
    for (let i = next++; i < count; i = next++) out[i] = await run(i);
  }));
  return out;
}
