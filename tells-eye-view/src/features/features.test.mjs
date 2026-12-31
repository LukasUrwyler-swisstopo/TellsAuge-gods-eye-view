// Feature-Hub, Symbologie, Selektion und Ansichts-Verlauf (ohne Cesium-Szene).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFeatureHub, DRAWINGS_ID } from './featureHub.js';
import { initFeatureEditor } from './editController.js';
import { byAttribute, byLocation } from './selection.js';
import { classesOf, cleanStyle, resolveStyle } from './style.js';
import { styleFromControl, vectorItems } from './symbologyItems.js';
import { createHistory, sameView } from '../ui/viewHistory.js';

const square = (lon, lat, size = 0.01) => ({ type: 'Polygon', coordinates: [[[lon, lat], [lon + size, lat], [lon + size, lat + size], [lon, lat + size], [lon, lat]]] });
const point = (lon, lat) => ({ type: 'Point', coordinates: [lon, lat] });
const feature = (id, geometry, properties = {}) => ({ id, name: id, geometry, properties });

test('Hub: Layer, Selektion und Rückgängig über alte Listen', () => {
  const hub = createFeatureHub();
  const events = [];
  hub.subscribe((event) => events.push(event.what));
  const layer = hub.createLayer({ name: 'Test', features: [feature('a', square(7, 46)), feature('b', point(7.005, 46.005))] });
  hub.select([[layer.id, 'a'], [layer.id, 'b']]);
  hub.select([[layer.id, 'a']], 'toggle');
  assert.deepEqual(hub.selectedIds(layer.id), ['b']);
  const before = hub.featuresOf(layer.id);
  hub.replaceFeatures(layer.id, before.slice(0, 1));
  assert.equal(hub.selectionCount(), 0, 'entfernte Features sind nicht mehr selektiert');
  hub.replaceFeatures(layer.id, before);
  assert.equal(hub.featuresOf(layer.id).length, 2);
  assert.ok(events.includes('data') && events.includes('selection'));
  // Polygone stehen den Raster-Werkzeugen zur Wahl.
  assert.deepEqual(hub.polygonMarks().map((mark) => mark.name), ['Test · a']);
  hub.setFeatureLayersOn(false);
  assert.equal(hub.polygonMarks().length, 0);
});

test('Hub: Stil für den Layer und für die Auswahl; Klassierung geht eigenen Farben vor', () => {
  const hub = createFeatureHub();
  const layer = hub.createLayer({ features: [feature('a', square(7, 46), { art: 'x' }), feature('b', square(7.1, 46), { art: 'y' })] });
  hub.setStyle(layer.id, { fillColor: '#ff0000' }, ['a']);
  const colors = () => hub.drawn().find((entry) => entry.layer.id === layer.id).items.map((item) => item.style.fillColor);
  assert.equal(colors()[0], '#ff0000');
  assert.notEqual(colors()[1], '#ff0000');
  hub.setStyle(layer.id, { mode: 'categories' });
  hub.setStyle(layer.id, { field: 'art' });
  const classes = hub.classes(layer.id);
  assert.deepEqual(classes.map((entry) => [entry.label, entry.count]), [['x', 1], ['y', 1]]);
  assert.deepEqual(colors(), classes.map((entry) => entry.color));
});

test('Hub: eine lokale Datei wird erst mit der ersten Änderung übernommen und nach Verwerfen freigegeben', () => {
  const hub = createFeatureHub();
  const replaced = [];
  hub.syncFiles({ list: () => [{ id: 'f1', name: 'Datei', visible: true, color: '#00ff00' }], vector: () => [feature('a', point(7, 46))], setReplaced: (id, on) => replaced.push([id, on]) });
  assert.equal(hub.drawn().some((entry) => entry.layer.id === 'f1'), false);
  assert.equal(hub.featuresOf('f1').length, 1);
  hub.replaceFeatures('f1', []);
  assert.deepEqual(replaced, [['f1', true]]);
  hub.release('f1');
  assert.deepEqual(replaced.at(-1), ['f1', false]);
  assert.equal(hub.featuresOf('f1').length, 1);
});

test('Hub: Zeichnungen des Whiteboards sind Features', () => {
  const marks = [{ id: 'm1', type: 'pin', manual: true, anchor: { lon: 7, lat: 46 }, color: 'primary', name: 'P' }];
  const hub = createFeatureHub();
  hub.attachBoard({ list: () => marks, onChange: () => () => {} });
  assert.deepEqual(hub.featuresOf(DRAWINGS_ID).map((f) => [f.id, f.geometry.type]), [['m1', 'Point']]);
});

/** Editor ohne Szene: Aktionen und veröffentlichte Ansicht. */
function editor(hub) {
  const out = { view: null, actions: null };
  const surface = { setZoomOnDoubleClick() {} };
  const overlay = { refresh() {}, surface: () => surface, addPainter: () => () => {}, onChange: () => () => {}, onSurface: () => () => {} };
  initFeatureEditor({ viewer: { container: null, scene: {} }, hub, overlay, documentRef: { addEventListener() {}, body: null }, publish: (view) => (out.view = view), connect: (actions) => ((out.actions = actions), () => {}) });
  return out;
}

test('Start Editing abwählen: ohne Änderung sofort zu, sonst speichern oder verwerfen', () => {
  const hub = createFeatureHub();
  const layer = hub.createLayer({ name: 'Test', features: [feature('a', square(7, 46))] });
  const other = hub.createLayer({ name: 'Zwei', features: [feature('b', square(8, 46))] });
  const edit = editor(hub);
  const change = () => {
    hub.select([[layer.id, 'a']]);
    edit.actions.deleteFeatures();
  };
  edit.actions.startFeatureEdit(layer.id);
  edit.actions.endFeatureEdit();
  assert.equal(edit.view.session, null);
  assert.equal(edit.view.ending, null, 'nichts geändert: keine Frage');
  // Weiter editieren, dann verwerfen: der alte Stand ist zurück.
  edit.actions.startFeatureEdit(layer.id);
  change();
  assert.equal(hub.featuresOf(layer.id).length, 0);
  edit.actions.endFeatureEdit();
  assert.deepEqual(edit.view.ending, { name: 'Test', fresh: false });
  edit.actions.answerFeatureEditEnd('cancel');
  assert.equal(edit.view.ending, null);
  assert.equal(edit.view.session.layerId, layer.id);
  edit.actions.endFeatureEdit();
  edit.actions.answerFeatureEditEnd('discard');
  assert.equal(edit.view.session, null);
  assert.equal(hub.featuresOf(layer.id).length, 1);
  // Zu einem anderen Layer: zuerst die Frage, dann der Wechsel.
  edit.actions.startFeatureEdit(layer.id);
  change();
  edit.actions.startFeatureEdit(other.id);
  assert.equal(edit.view.session.layerId, layer.id);
  edit.actions.answerFeatureEditEnd('save');
  assert.equal(edit.view.session.layerId, other.id);
  assert.equal(hub.featuresOf(layer.id).length, 0);
});

test('Stil: ungültige Werte fallen weg, abgestufte Klassen decken alle Werte', () => {
  assert.deepEqual(cleanStyle({ strokeWidth: 99, fillColor: 'red', fremd: 1, label: 'true' }), { strokeWidth: 20, label: true });
  assert.deepEqual(styleFromControl('opacity', 25), { opacity: 0.75 });
  const list = [1, 2, 3, 4, 10].map((v) => feature(`f${v}`, point(7, 46), { v }));
  const style = { mode: 'graduated', field: 'v', ramp: 'viridis', method: 'equal', classes: 3, invert: false };
  const classes = classesOf(style, list);
  assert.equal(classes.reduce((sum, entry) => sum + entry.count, 0), 5);
  assert.equal(resolveStyle(style, classes, list[4]).pointColor, classes.at(-1).color);
});

test('Selektion nach Lagebezug und Attribut', () => {
  const area = feature('area', square(7, 46));
  const inside = feature('in', point(7.005, 46.005), { h: 1200, ort: 'Bern' });
  const near = feature('near', point(7.0105, 46.005), { h: 800, ort: 'Thun' });
  const far = feature('far', point(7.2, 46.2), { h: null });
  const all = [inside, near, far];
  const ids = (list) => list.map((entry) => entry.id);
  assert.deepEqual(ids(byLocation(all, [area], 'intersects')), ['in']);
  assert.deepEqual(ids(byLocation(all, [area], 'within')), ['in']);
  assert.deepEqual(ids(byLocation([area], all, 'contains')), ['area']);
  assert.deepEqual(ids(byLocation(all, [area], 'distance', { distance: 50 })), ['in', 'near']);
  assert.deepEqual(ids(byAttribute(all, 'h', '>=', "1'200")), ['in']);
  assert.deepEqual(ids(byAttribute(all, 'ort', '=', 'thun')), ['near']);
  assert.deepEqual(ids(byAttribute(all, 'h', 'empty', '')), ['far']);
});

test('Symbology beschreibt je Geometrie die passenden Regler', () => {
  const hub = createFeatureHub();
  const layer = hub.createLayer({ features: [feature('a', square(7, 46)), feature('b', point(7, 46))] });
  const params = (scopes = new Map()) => vectorItems(hub, scopes, [])[0].controls.map((control) => control.param).filter(Boolean);
  for (const param of ['mode', 'fillColor', 'fillOpacity', 'strokeWidth', 'pointShape', 'opacity', 'label', '@reset']) assert.ok(params().includes(param), param);
  assert.ok(!params().includes('labelSize'));
  hub.setStyle(layer.id, { label: true });
  assert.ok(params().includes('labelSize'));
  hub.select([[layer.id, 'b']]);
  const only = params(new Map([[layer.id, 'selection']]));
  assert.ok(only.includes('pointColor') && !only.includes('fillColor') && !only.includes('mode'));
});

test('Symbology: "Kein Umriss" blendet Farbe, Breite und Transparenz des Umrisses aus', () => {
  const hub = createFeatureHub();
  const layer = hub.createLayer({ features: [feature('a', square(7, 46))] });
  const controls = () => vectorItems(hub, new Map(), [])[0].controls;
  const dash = controls().find((control) => control.param === 'strokeDash');
  assert.ok(dash.options.some((option) => option.value === 'none'));
  assert.ok(controls().some((control) => control.param === 'strokeWidth'));
  hub.setStyle(layer.id, { strokeDash: 'none' });
  const params = controls().map((control) => control.param);
  assert.ok(params.includes('strokeDash') && params.includes('fillColor'));
  for (const param of ['strokeColor', 'strokeWidth', 'strokeOpacity']) assert.ok(!params.includes(param), param);
});

test('Ansichts-Verlauf: zurück, vorwärts, ein neuer Halt kappt den Rest', () => {
  const view = (x, y = 46) => ({ mode: '2d', extent: [x, y, x + 1, y + 1] });
  const history = createHistory({ same: sameView });
  assert.equal(history.back(), null);
  history.push(view(7));
  assert.equal(history.push(view(7.001)), false, 'kaum bewegt');
  history.push(view(8));
  history.push(view(9));
  assert.deepEqual(history.back(), view(8));
  assert.deepEqual(history.back(), view(7));
  assert.equal(history.canBack, false);
  assert.deepEqual(history.forward(), view(8));
  history.push(view(6));
  assert.equal(history.canForward, false);
});

test('Neuer Layer mit Feature-Klasse: Name, Klasse, sofort gestaltbar', () => {
  const hub = createFeatureHub();
  const layer = hub.createLayer({ geometry: 'line' });
  assert.equal(layer.name, 'Line layer 1');
  assert.equal(hub.geometryOf(layer.id), 'line');
  const params = vectorItems(hub, new Map(), [])[0].controls.map((control) => control.param);
  assert.ok(params.includes('strokeColor') && !params.includes('fillColor') && !params.includes('pointColor'));
  const mixed = hub.createLayer({ features: [feature('a', square(7, 46)), feature('b', point(7, 46))] });
  assert.equal(hub.geometryOf(mixed.id), null);
});
