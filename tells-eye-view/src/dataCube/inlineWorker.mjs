/** Worker-Ersatz: dieselben Aufträge im selben Faden. */
export async function inlineWorker() {
  const scope = {};
  const before = globalThis.self;
  globalThis.self = scope;
  await import(`./cube.worker.js?${Math.random()}`);
  globalThis.self = before;
  return () => {
    const worker = { onmessage: null, terminate() {}, postMessage: (data) => queueMicrotask(() => {
      const own = globalThis.self;
      globalThis.self = { postMessage: (reply) => queueMicrotask(() => worker.onmessage?.({ data: reply })) };
      scope.onmessage({ data });
      globalThis.self = own;
    }) };
    return worker;
  };
}
