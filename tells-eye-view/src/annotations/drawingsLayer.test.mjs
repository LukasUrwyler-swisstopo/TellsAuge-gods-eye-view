// Layer "Zeichnungen": spiegelt die von Hand gezeichneten Formen des
// Whiteboards im Contents Pane unter "Temporäre Layer".
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DRAWINGS_LAYER_ID, createDrawingsLayer } from './drawingsLayer.js';

/** Ein Whiteboard-Double mit der Schnittstelle der annotationEngine. */
function fakeBoard(marks) {
  const listeners = new Set();
  const emit = () => listeners.forEach((listener) => listener());
  return {
    marks,
    list: () => marks.map((mark) => ({ ...mark })),
    setHidden(id, hidden) {
      const mark = marks.find((entry) => entry.id === id);
      if (!mark) return false;
      mark.hidden = hidden;
      emit();
      return true;
    },
    remove(id) {
      const index = marks.findIndex((entry) => entry.id === id);
      if (index < 0) return false;
      marks.splice(index, 1);
      emit();
      return true;
    },
    frame: (id) => id === 'a1',
    add(mark) {
      marks.push(mark);
      emit();
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    listeners,
  };
}

test('erst mit einer von Hand gezeichneten Form im Contents Pane, je Form eine Unterzeile', () => {
  const layer = createDrawingsLayer();
  assert.equal(layer.id, DRAWINGS_LAYER_ID);
  assert.equal(layer.showInTogglePanel, false, 'without a board');
  const board = fakeBoard([{ id: 'v1', type: 'area', manual: false, hidden: false }]);
  let repaints = 0;
  layer.setRowControlsListener(() => (repaints += 1));
  layer.attachBoard(board);
  assert.equal(layer.showInTogglePanel, false, 'voice marks are not drawings');
  assert.equal(layer.getRowControls(), null);

  board.add({ id: 'a1', type: 'area', manual: true, hidden: false, color: 'red', name: '' });
  board.add({ id: 'l1', type: 'route', manual: true, hidden: false, color: 'nope', name: 'Weg' });
  board.add({ id: 'p1', type: 'pin', manual: true, hidden: true, color: 'cyan', name: 'Gipfel' });
  assert.ok(repaints >= 3, 'every board change repaints the row');
  assert.equal(layer.showInTogglePanel, true);
  assert.equal(layer.getStats().count, 3);

  const { sublayers } = layer.getRowControls();
  // Jüngste zuoberst.
  assert.deepEqual(sublayers.map((sub) => sub.id), ['p1', 'l1', 'a1']);
  assert.deepEqual(sublayers.map((sub) => sub.name), ['Gipfel', 'Weg', 'Polygon']);
  assert.deepEqual(sublayers.map((sub) => sub.visible), [false, true, true]);
  assert.equal(sublayers[2].color, '#ff6b6b');
  assert.equal(sublayers[1].color, '#1f35d6', 'an unknown colour falls back to primary');
  assert.match(sublayers[1].title, /^Line · /);
  assert.equal(sublayers[0].slider, null);

  // Eigene Farbe (Perimeter eines Werkzeugs) vor der Farbe der Zeichnung.
  board.marks.find((mark) => mark.id === 'l1').symbol = { strokeColor: '#e6007e' };
  assert.equal(layer.getRowControls().sublayers[1].color, '#e6007e');

  // Auge und Papierkorb gehen ans Whiteboard.
  sublayers[1].onToggle();
  assert.equal(board.marks.find((mark) => mark.id === 'l1').hidden, true);
  sublayers[2].onRemove();
  assert.deepEqual(board.marks.map((mark) => mark.id), ['v1', 'l1', 'p1']);
  assert.equal(layer.flyTo('a1'), true);
});

test('der Layer-Schalter blendet alle Zeichnungen aus und nur die so versteckten wieder ein', () => {
  const layer = createDrawingsLayer();
  const board = fakeBoard([
    { id: 'a1', type: 'area', manual: true, hidden: false },
    { id: 'a2', type: 'area', manual: true, hidden: true },
    { id: 'v1', type: 'area', manual: false, hidden: false },
  ]);
  layer.attachBoard(board);
  layer.enable();
  layer.disable();
  const hidden = () => Object.fromEntries(board.marks.map((mark) => [mark.id, mark.hidden]));
  assert.deepEqual(hidden(), { a1: true, a2: true, v1: false }, 'voice marks stay');
  layer.enable();
  assert.deepEqual(hidden(), { a1: false, a2: true, v1: false }, 'a shape hidden by hand stays hidden');

  // Eine gelöschte Form kommt beim Einschalten nicht zurück.
  layer.disable();
  board.remove('a1');
  assert.equal(layer.diagnostics().hiddenByLayer, 0);
  layer.enable();
  assert.deepEqual(hidden(), { a2: true, v1: false });
});

test('Abhängen und destroy geben das Whiteboard frei', () => {
  const layer = createDrawingsLayer();
  const board = fakeBoard([{ id: 'a1', type: 'area', manual: true, hidden: false }]);
  const detach = layer.attachBoard(board);
  assert.equal(board.listeners.size, 1);
  detach();
  assert.equal(board.listeners.size, 0);
  assert.equal(layer.showInTogglePanel, false);
  layer.attachBoard(board);
  layer.destroy();
  assert.equal(board.listeners.size, 0);
  assert.equal(layer.diagnostics().attached, false);
});

test('die Anwendung hängt das Whiteboard an und schaltet den Layer bei einer neuen Form ein', () => {
  const tools = readFileSync(new URL('../app/tools.js', import.meta.url), 'utf8');
  assert.match(tools, /drawingsLayer\.attachBoard\(annotations\)/);
  assert.match(tools, /setEnabled\(DRAWINGS_LAYER_ID, true/);
  assert.match(tools, /openLayerGroup\('group:Temporary layers'\)/);
  const panel = readFileSync(new URL('../ui/layerPanel.js', import.meta.url), 'utf8');
  assert.match(panel, /ids: \['ch-dsm-diff', 'analysis-results', 'feature-layers', 'drawings'\]/);
});
