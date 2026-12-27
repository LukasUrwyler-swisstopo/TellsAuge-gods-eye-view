import test from 'node:test';
import assert from 'node:assert/strict';
import { startWithStartView, startupHasSharedView } from './camera.js';

const own = 'http://127.0.0.1:4173/#v=2&lat=46.47&lon=8.04&alt=26486&heading=0&pitch=-90&roll=0&hud=arcgis';
function page(href) {
  const location = { get href() { return href; }, get hash() { return new URL(href).hash; }, get pathname() { return new URL(href).pathname; } };
  return { location, history: { replaceState: (_s, _t, next) => { href = next; } } };
}

test('Neuladen: Das Intro beginnt wieder in der schrägen Startansicht, die Anzeige bleibt', () => {
  const { location, history } = page(own);
  assert.equal(startupHasSharedView(location), true);
  assert.equal(startWithStartView({ location, history, navigationType: 'reload' }), true);
  assert.equal(startupHasSharedView(location), false);
  assert.match(location.hash, /pitch=-30/);
  assert.match(location.hash, /hud=arcgis/);
});

test('Ein neu geöffneter Link behält seine Kamera', () => {
  const { location, history } = page(own);
  assert.equal(startWithStartView({ location, history, navigationType: 'navigate' }), false);
  assert.equal(location.href, own);
});
