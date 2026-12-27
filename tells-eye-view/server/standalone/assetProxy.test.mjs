import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { ASSET_HOSTS, createAssetProxy } from './assetProxy.js';

function call({ url, method = 'GET', headers = {}, answer = { statusCode: 206, headers: { 'content-range': 'bytes 0-1/9', 'set-cookie': 'x=1' } } }) {
  const seen = [];
  const request = (options, onAnswer) => {
    seen.push(options);
    const upstream = new PassThrough();
    upstream.setTimeout = () => {};
    const body = Object.assign(new PassThrough(), answer);
    queueMicrotask(() => {
      onAnswer(body);
      body.end('II');
    });
    return upstream;
  };
  const res = new PassThrough();
  res.headers = {};
  res.setHeader = (name, value) => (res.headers[name.toLowerCase()] = value);
  const chunks = [];
  res.on('data', (chunk) => chunks.push(chunk));
  return new Promise((resolve) => {
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString(), seen }));
    createAssetProxy({ request })({ url, method, headers: { host: '127.0.0.1:4173', ...headers } }, res);
  });
}

test('reicht Teilabrufe an den genannten Server weiter, ohne Cookies und Herkunft', async () => {
  const result = await call({ url: '/sdc/rest/a.tif', headers: { range: 'bytes=0-1', cookie: 'geheim=1', origin: 'http://127.0.0.1:4173' } });
  assert.equal(result.status, 206);
  assert.equal(result.body, 'II');
  assert.equal(result.headers['content-range'], 'bytes 0-1/9');
  assert.equal(result.headers['set-cookie'], undefined);
  assert.deepEqual(result.seen[0].headers, { host: ASSET_HOSTS.sdc, accept: '*/*', range: 'bytes=0-1' });
  assert.equal(result.seen[0].path, '/rest/a.tif');
});

test('lehnt fremde Server, andere Methoden und fremde Webseiten ab', async () => {
  for (const [options, status] of [
    [{ url: '/evil/a.tif' }, 404],
    [{ url: '/constructor/a.tif' }, 404],
    [{ url: '/https://evil.example/a.tif' }, 404],
    [{ url: '/sdc/a.tif', method: 'POST' }, 405],
    [{ url: '/sdc/a.tif', headers: { origin: 'https://evil.example' } }, 403],
  ]) {
    const result = await call(options);
    assert.equal(result.status, status, options.url);
    assert.equal(result.seen.length, 0);
  }
});

test('eine Weiterleitung (Anmeldeseite) wird nicht verfolgt', async () => {
  const result = await call({ url: '/sdc/privat.tif', answer: { statusCode: 302, headers: { location: 'https://login.example' } } });
  assert.equal(result.status, 404);
  assert.equal(result.seen.length, 1);
});
