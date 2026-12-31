// STAC-Suche: gezeichneter Perimeter (nur intern, KML), zuerst nach Format gefiltert.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPerimeter, createPerimeterPainter, itemTouches } from './stacPerimeter.js';
import { FORMATS, formatsOf } from './stacApi.js';
import { createStacSearchTool } from './stacSearchTool.js';

// Dreieck: die Ecke oben rechts seiner Bounding Box gehört nicht dazu.
const TRIANGLE = [[7, 46], [8, 46], [7, 47]];
const box = (id, w, s, e, n) => ({ id, bbox: [w, s, e, n], geometry: { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] } });

test('Perimeter: geschnitten, ganz darin, umschliessend – nicht nur die Bounding Box', () => {
  const area = createPerimeter(TRIANGLE);
  assert.deepEqual(area.bbox, [7, 46, 8, 47]);
  assert.match(area.kml, /<kml[\s\S]*<Polygon>[\s\S]*7\.0+,46\.0+/);
  assert.equal(itemTouches(area, box('darin', 7.1, 46.1, 7.2, 46.2)), true);
  assert.equal(itemTouches(area, box('schneidet', 6.9, 46.4, 7.1, 46.5)), true);
  assert.equal(itemTouches(area, box('umschliesst', 0, 40, 20, 50)), true);
  assert.equal(itemTouches(area, box('ecke', 7.8, 46.8, 7.9, 46.9)), false);
  assert.equal(itemTouches(area, { bbox: [7.1, 46.1, 0, 7.2, 46.2, 900] }), true, 'nur 3D-Rechteck');
  assert.equal(itemTouches(area, {}), false);
  assert.equal(createPerimeter([[7, 46], [8, 46], [8, 46]]), null);
});

test('Thema gibt die Datenformate vor', () => {
  assert.deepEqual(formatsOf('all'), Object.keys(FORMATS));
  assert.deepEqual(formatsOf('heights'), ['cog']);
  assert.deepEqual(formatsOf('ortho'), ['cog']);
  assert.deepEqual(formatsOf('pointcloud'), ['copc']);
  assert.ok(!formatsOf('eo').includes('copc'));
  let view = null;
  const tool = createStacSearchTool({ fetchImpl: () => new Promise(() => {}), publish: (_, next) => (view = next) });
  const format = () => view.fields.find((entry) => entry.id === 'format');
  tool.open();
  try {
    tool.field('theme', 'pointcloud');
    assert.deepEqual([format().value, format().options.map(({ value }) => value)], ['copc', ['copc']]);
    tool.field('theme', 'all');
    assert.equal(format().value, 'all', 'vom Thema gesetzt: geht wieder weg');
    tool.field('format', 'copc');
    tool.field('theme', 'eo');
    assert.equal(format().value, 'all', 'unmögliches Format fällt weg');
    tool.field('format', 'cog');
    tool.field('theme', 'all');
    assert.equal(format().value, 'cog', 'selbst gewählt: bleibt');
  } finally {
    tool.close();
  }
});

test('STAC-Suche im Perimeter: Format, dann Perimeter; Abbrechen und Aufheben', async (context) => {
  context.mock.method(console, 'info', () => {});
  context.mock.method(console, 'warn', () => {});
  const assets = { cog: { data: { type: 'image/tiff; application=geotiff; profile=cloud-optimized', href: 'https://open.example/a.tif' } }, copc: { data: { type: 'application/vnd.laszip+copc', href: 'https://open.example/a.copc.laz' } } };
  const item = (feature, kind) => ({ ...feature, type: 'Feature', properties: { datetime: '2023-01-01T00:00:00Z' }, assets: assets[kind] });
  const items = {
    // Punktwolken-Thema, aber nur Raster: darf bei COPC nicht erscheinen.
    'lidar-relief': [item(box('r', 7.1, 46.1, 7.2, 46.2), 'cog')],
    wolken: [item(box('ecke', 7.8, 46.8, 7.9, 46.9), 'copc'), item(box('innen', 7.1, 46.1, 7.2, 46.2), 'copc'), item(box('bild', 7.1, 46.1, 7.2, 46.2), 'cog')],
    'nur-ecke': [item(box('weg', 7.8, 46.8, 7.9, 46.9), 'copc')],
  };
  const json = (body) => ({ ok: true, status: 200, json: async () => structuredClone(body) });
  const fetchImpl = async (input) => {
    const url = new URL(input);
    if (url.host === 'open.example') return { ok: true, status: 206 };
    if (url.host !== 'stac.example') throw new TypeError('offline');
    if (url.pathname.endsWith('/collections')) return json({ collections: Object.keys(items).map((id) => ({ id, title: id, description: 'lidar point cloud', extent: { spatial: { bbox: [[6, 45, 9, 48]] } } })) });
    return json({ features: items[url.searchParams.get('collections')] });
  };
  let view = null;
  let sketch = null;
  const shown = [];
  const marks = [];
  const tool = createStacSearchTool({
    annotations: {
      list: () => marks,
      store: async (ring) => {
        marks.push({ id: 'p1', manual: true, type: 'area', name: 'Suche', ring: [...ring, ring[0]] });
        return 'p1';
      },
    },
    fetchImpl,
    area: () => ({ wgs84: [7, 46, 8, 47] }),
    publish: (_, next) => (view = next),
    showPerimeter: (area) => shown.push(area),
    sketchArea: (callbacks) => {
      sketch = callbacks;
      return { cancel: callbacks.onCancel };
    },
  });
  const until = async (ready) => {
    for (let i = 0; i < 100 && !ready(); i += 1) await new Promise((done) => setTimeout(done, 50));
    assert.ok(ready(), 'Zeit abgelaufen');
  };
  const field = (id) => view.fields.find((entry) => entry.id === id);
  const ids = () => field('collection').options.map((entry) => entry.value.split('|')[1]).sort();
  tool.open();
  try {
    assert.equal(field('provider').options[1].value, '@draw');
    tool.field('customUrl', 'https://stac.example/v1');
    tool.action('loadCustom');
    await until(() => ids().length === 3);
    // Ohne Perimeter: die Formate werden an den Items abgelesen.
    tool.field('format', 'copc');
    await until(() => ids().join() === 'nur-ecke,wolken');

    tool.field('provider', '@draw');
    assert.ok(view.sketching?.hint);
    tool.action('cancelSketch');
    assert.equal(view.sketching, null);
    assert.equal(field('provider').value, 'all');
    assert.equal(tool.perimeterKml, null);

    tool.field('provider', '@draw');
    sketch.onDone(TRIANGLE);
    await until(() => field('provider').value === '@area');
    assert.equal(view.sketching, null);
    assert.equal(field('provider').value, '@area');
    assert.match(tool.perimeterKml, /<Polygon>/);
    await until(() => ids().join() === 'wolken');
    tool.action('search');
    await until(() => !view.busy);
    assert.deepEqual(view.list.items.map((entry) => entry.id), ['innen']);

    tool.field('format', 'all');
    await until(() => ids().join() === 'lidar-relief,wolken');
    // Die Zeichnung im Contents Pane umgeformt: die Suche folgt; gelöscht: ohne Perimeter.
    const kml = tool.perimeterKml;
    marks[0] = { ...marks[0], ring: [[7.75, 46.75], [7.95, 46.75], [7.95, 46.95], [7.75, 46.95], [7.75, 46.75]] };
    tool.present();
    assert.notEqual(tool.perimeterKml, kml);
    await until(() => ids().join() === 'nur-ecke,wolken');
    marks.length = 0;
    tool.present();
    tool.field('provider', 'all');
    assert.equal(tool.perimeterKml, null);
    assert.equal(shown.at(-1), null);
    await until(() => ids().length === 3);
  } finally {
    tool.close();
  }
});

test('Umriss: ein gewähltes Polygon leuchtet kurz auf, der Such-Perimeter bleibt', () => {
  let run = null;
  let stopped = 0;
  const painter = createPerimeterPainter({ refresh() {}, later: (next) => ((run = next), 1), stop: () => (stopped += 1) });
  painter.show({ ring: TRIANGLE, brief: true });
  assert.equal(painter.active(), true);
  run();
  assert.equal(painter.active(), false);
  run = null;
  painter.show({ ring: TRIANGLE });
  assert.equal(run, null, 'ohne Ende');
  assert.equal(painter.active(), true);
  assert.equal(stopped, 2, 'die Uhr davor ist angehalten');
});
