import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuit } from './quit.js';

function call(options, { method = 'POST', headers = {} } = {}) {
  let exits = 0;
  const res = { headers: {}, setHeader() {}, end() {} };
  createQuit({ delayMs: 0, exit: () => (exits += 1), ...options })({ method, headers: { host: '127.0.0.1:4173', 'sec-fetch-site': 'same-origin', 'x-tells-auge': 'quit', ...headers } }, res);
  return new Promise((resolve) => setTimeout(() => resolve({ status: res.statusCode, exits }), 5));
}

test('Beenden: nur mit Launcher, nur POST der eigenen Seite mit Header', async () => {
  assert.deepEqual(await call({ launched: true }), { status: 204, exits: 1 });
  assert.deepEqual(await call({ launched: false }), { status: 409, exits: 0 });
  assert.equal((await call({ launched: true }, { method: 'GET' })).exits, 0);
  assert.equal((await call({ launched: true }, { headers: { 'x-tells-auge': '' } })).exits, 0);
  const foreign = await call({ launched: true }, { headers: { 'sec-fetch-site': 'cross-site', origin: 'https://example.org' } });
  assert.equal(foreign.exits, 0);
  assert.equal(foreign.status, 403);
});
