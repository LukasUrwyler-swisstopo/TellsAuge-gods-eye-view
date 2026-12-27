// 2D-Karte: Statuszeile in der Projektion der Karte, Weltumriss zum
// Abschneiden und Auflösung aus dem Massstab des Globus.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { get as getProjection } from 'ol/proj.js';
import {
  SWISS_RESOLUTIONS,
  autoProjectionId,
  cursorText2d,
  resolutionFor,
  swissShare,
  worldOutline,
} from './map2dView.js';
import { DARK_CANVAS_TONE } from '../maps/basemapControl.js';
import { ensureProjection, resolveProjection, transformerFor } from './projections.js';

test('Statuszeile: zuerst die Projektion der Karte (kurz), dann WGS 84', () => {
  const lv95 = resolveProjection('lv95');
  const view = cursorText2d(lv95, [2645747.4, 1146067.3], [8.03419, 46.46438]);
  assert.equal(view.system, 'CH1903+ / LV95 · EPSG:2056');
  assert.deepEqual(view.parts, ["E 2'645'747.4", "N 1'146'067.3"]);
  assert.equal(view.groups.length, 2);
  assert.equal(view.groups[1].system, 'WGS 84 · EPSG:4326');
  const moll = cursorText2d(resolveProjection('mollweide'), [640574.9, 5498351.7], [8.06, 46.46]);
  assert.equal(moll.system, 'Mollweide · ESRI:54009', 'without the parenthetical');
  assert.match(moll.parts[0], /^X 640'574.9 m$/);
  // Geografische Koordinatensysteme in Grad; die Plattkarte nur einmal WGS 84.
  assert.equal(cursorText2d({ code: 'EPSG:4258', label: 'ETRS89' }, [8, 46], [8, 46], 'degrees').parts.length, 2);
  assert.equal(cursorText2d(resolveProjection('plate-carree'), [8, 46], [8, 46], 'degrees').groups.length, 1);
});

test('Automatik: LV95, wenn die Schweiz das Fenster grösstenteils füllt, sonst Web Mercator (mit Puffer)', () => {
  // Ein Fenster ganz in der Schweiz (Aletsch), eines halb, eines über Europa.
  const window = (west, south, east, north) => (fx, fy) => [west + (east - west) * fx, north - (north - south) * fy];
  assert.equal(swissShare(window(7.9, 46.3, 8.2, 46.6)), 1);
  assert.equal(swissShare(() => null), 0, 'sky counts as outside');
  const europe = swissShare(window(-10, 35, 30, 60));
  assert.ok(europe < 0.1, `${europe}`);
  // Beim Einschalten ab 50 %.
  assert.equal(autoProjectionId(1, null), 'lv95');
  assert.equal(autoProjectionId(0.5, null), 'lv95');
  assert.equal(autoProjectionId(0.49, null), 'web-mercator');
  // Aus LV95 erst unter 35 %, aus Web Mercator erst ab 60 %.
  assert.equal(autoProjectionId(0.4, 'lv95'), 'lv95');
  assert.equal(autoProjectionId(0.34, 'lv95'), 'web-mercator');
  assert.equal(autoProjectionId(0.55, 'web-mercator'), 'web-mercator');
  assert.equal(autoProjectionId(0.6, 'web-mercator'), 'lv95');
});

test('Weltumriss: geschlossen um die Karte, bis ±84° (knapp vor dem Rand der Kacheln)', () => {
  const spec = resolveProjection('mollweide');
  const { forward } = transformerFor(spec);
  const ring = worldOutline(forward, spec.area);
  assert.ok(ring.length > 300);
  const xs = ring.map(([x]) => x);
  const ys = ring.map(([, y]) => y);
  // Mollweide: Halbachsen 2√2·R und √2·R; bei ±85° etwas darunter.
  assert.ok(Math.abs(Math.max(...xs) - 18040095.7) < 1);
  assert.ok(Math.max(...ys) < 9020047.85 && Math.max(...ys) > 8.5e6);
  assert.ok(ring.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y)));
});

test('Auflösung: aus Metern pro Pixel, auch in Grad (Plattkarte)', () => {
  const lv95 = ensureProjection(resolveProjection('lv95'));
  const res = resolutionFor(lv95, 10, [2645000, 1146000]);
  assert.ok(Math.abs(res - 10) < 0.05, `LV95 is nearly true to scale: ${res}`);
  const plate = getProjection('EPSG:4326');
  const degrees = resolutionFor(plate, 111.32, [8, 0]);
  assert.ok(Math.abs(degrees - 0.001) < 0.00002, `${degrees}`);
  // Das swisstopo-Raster: 29 Stufen von 4000 m bis 0.1 m.
  assert.equal(SWISS_RESOLUTIONS.length, 29);
  assert.equal(SWISS_RESOLUTIONS[0], 4000);
  assert.equal(SWISS_RESOLUTIONS.at(-1), 0.1);
});

test('die Anwendung hängt die 2D-Karte an Navigieren und hält den Globus dabei an', () => {
  const tools = readFileSync(new URL('../app/tools.js', import.meta.url), 'utf8');
  assert.match(tools, /const map2d = initMap2d\(\{/);
  assert.match(tools, /viewer\.useDefaultRenderLoop = !hidden && !map2d\?\.active;/);
  const globe = readFileSync(new URL('../ui/views/panels/GlobeActions.vue', import.meta.url), 'utf8');
  assert.match(globe, /<ProjectionControl \/>/);
  const style = readFileSync(new URL('../../style.css', import.meta.url), 'utf8');
  assert.match(style, /@import '\.\/src\/ui\/styles\/map2d\.css';/);
});

test('Dark Canvas der 2D-Karte dunkelt gleich stark ab wie der Globus', () => {
  const css = readFileSync(new URL('../ui/styles/map2d.css', import.meta.url), 'utf8');
  const filter = /is-dark-canvas \.map2d-ground \{\s*filter: ([^;]+);/.exec(css)?.[1];
  assert.equal(filter, `grayscale(${1 - DARK_CANVAS_TONE.saturation}) brightness(${DARK_CANVAS_TONE.brightness}) contrast(${DARK_CANVAS_TONE.contrast})`);
});
