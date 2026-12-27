import test from 'node:test';
import assert from 'node:assert/strict';
import { installExternalWindows, isExternalPage } from './externalWindows.js';

const base = 'http://127.0.0.1:4173/';

test('Eigenes Fenster nur für fremde Seiten, nicht für Dateien und die App selbst', () => {
  assert.equal(isExternalPage('https://www.swisstopo.admin.ch/de', base), true);
  assert.equal(isExternalPage('https://data.geo.admin.ch/a/b.tif?x=1', base), false);
  assert.equal(isExternalPage('/help', base), false);
  assert.equal(isExternalPage('blob:http://127.0.0.1:4173/1', base), false);
  assert.equal(isExternalPage('mailto:a@b.ch', base), false);
});

test('Links und window.open bekommen ein Fenster; Ctrl+Klick und Downloads bleiben', () => {
  const calls = [];
  let click = null;
  const open = (...args) => calls.push(args);
  const win = { open, location: { href: base }, screen: { availWidth: 1000, availHeight: 500 }, document: { addEventListener: (_, run) => (click = run), removeEventListener: () => (click = null) } };
  const off = installExternalWindows(win);
  win.open('https://a.example/x', '_blank', 'noopener');
  assert.match(calls[0][2], /^popup,width=800,height=400,left=100,top=50,noopener$/);
  win.open('https://a.example/x.tif', '_blank', 'noopener');
  assert.equal(calls[1][2], 'noopener');
  const event = (href, extra = {}) => ({ button: 0, prevented: false, preventDefault() { this.prevented = true; }, target: { closest: () => ({ href, hasAttribute: () => false }) }, ...extra });
  const plain = event('https://b.example/');
  click(plain);
  assert.equal(plain.prevented, true);
  assert.match(calls[2][2], /^popup,.*noopener,noreferrer$/);
  const withCtrl = event('https://b.example/', { ctrlKey: true });
  click(withCtrl);
  assert.equal(withCtrl.prevented, false);
  assert.equal(calls.length, 3);
  off();
  assert.equal(win.open, open);
  assert.equal(click, null);
});
