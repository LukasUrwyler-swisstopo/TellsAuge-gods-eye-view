import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { createStacBridgeMiddleware, sameOrigin } from './stacBridge.js';

function fakeResponse() {
  const res = new PassThrough();
  res.statusCode = 0;
  res.headers = {};
  res.headersSent = false;
  res.writeHead = (status, headers) => {
    res.statusCode = status;
    res.headers = headers;
    res.headersSent = true;
  };
  const chunks = [];
  res.on('data', (chunk) => chunks.push(chunk));
  res.body = () => new Promise((resolve) => res.on('finish', () => resolve(Buffer.concat(chunks).toString('utf8'))));
  return res;
}

function fakeRequest({ method = 'GET', url = '/api/status', headers = {} } = {}) {
  const req = new PassThrough();
  Object.assign(req, { method, url, headers: { host: '127.0.0.1:4173', ...headers } });
  return req;
}

test('ohne Brücke: 503 mit Hinweis', async () => {
  const middleware = createStacBridgeMiddleware({ env: {} });
  const res = fakeResponse();
  const body = res.body();
  middleware(fakeRequest({ headers: { 'x-gev-request': '1' } }), res);
  assert.equal(res.statusCode, 503);
  assert.equal(JSON.parse(await body).error, 'bridge-not-running');
});

test('ohne Pflicht-Header oder von fremder Herkunft: 403', async () => {
  const middleware = createStacBridgeMiddleware({ env: { GEV_STAC_BRIDGE_PORT: '4290', GEV_STAC_BRIDGE_TOKEN: 'secret' } });
  for (const headers of [{}, { 'x-gev-request': '1', origin: 'https://evil.example' }]) {
    const res = fakeResponse();
    const body = res.body();
    middleware(fakeRequest({ headers }), res);
    assert.equal(res.statusCode, 403);
    assert.ok(!(await body).includes('secret'));
  }
  assert.equal(sameOrigin({ host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173' }), true);
  assert.equal(sameOrigin({ host: '127.0.0.1:4173' }), true);
});

test('leitet an 127.0.0.1 weiter und hängt den Token nur serverseitig an', async () => {
  let options = null;
  const request = (opts, onResponse) => {
    options = opts;
    const upstream = new PassThrough();
    upstream.on('finish', () => {
      const answer = new PassThrough();
      Object.assign(answer, { statusCode: 200, headers: { 'content-type': 'application/json' } });
      onResponse(answer);
      answer.end('{"ok":true}');
    });
    return Object.assign(upstream, { destroy() {}, on: upstream.on.bind(upstream) });
  };
  const middleware = createStacBridgeMiddleware({
    env: { GEV_STAC_BRIDGE_PORT: '4290', GEV_STAC_BRIDGE_TOKEN: 'secret' },
    request,
  });
  const res = fakeResponse();
  const body = res.body();
  const req = fakeRequest({
    method: 'POST',
    url: '/api/load',
    headers: { 'x-gev-request': '1', 'content-type': 'application/json', 'content-length': '2', origin: 'http://127.0.0.1:4173' },
  });
  middleware(req, res);
  req.end('{}');
  assert.equal(await body, '{"ok":true}');
  assert.equal(options.host, '127.0.0.1');
  assert.equal(options.port, 4290);
  assert.equal(options.path, '/api/load');
  assert.equal(options.headers['x-gev-bridge-token'], 'secret');
  assert.equal(options.headers.host, '127.0.0.1:4290');
});
