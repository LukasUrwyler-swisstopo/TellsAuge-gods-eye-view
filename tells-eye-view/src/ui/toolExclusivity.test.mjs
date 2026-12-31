import test from 'node:test';
import assert from 'node:assert/strict';
import { EXCLUSIVE_TOOLS, activateTool, activeTools } from './toolExclusivity.js';

/** Ein Display-Store-Ersatz: act() schaltet die Zustände wie die Controller. */
function fakeDisplay(initial = {}) {
  const calls = [];
  const display = {
    probe: { active: null },
    measure: null,
    profileTool: null,
    dsmDiff: null,
    swipe: null,
    draw: { active: false },
    assetExport: null,
    coordinateEntry: null,
    ...initial,
    act(name, arg) {
      calls.push(arg === undefined ? name : `${name}:${arg}`);
      if (name === 'toggleProbe') display.probe = { active: display.probe?.active === arg ? null : arg };
      if (name === 'closeMeasure') display.measure = null;
      if (name === 'openProfileTool') display.profileTool = { dialog: { open: true } };
      if (name === 'closeProfileTool') display.profileTool = null;
      if (name === 'toggleDraw') display.draw = { active: !display.draw?.active };
      if (name === 'closeAssetExport') display.assetExport = null;
    },
  };
  return { display, calls };
}

const fakeWorkspace = (active = null) => ({
  active,
  activate(id) {
    this.active = id;
  },
});

test('Höhenprofil wählen: Data-Info, Messen und Zeichnen werden abgewählt, die Karte kommt nach vorne', () => {
  const { display, calls } = fakeDisplay({ probe: { active: 'data-info' }, measure: { open: true }, draw: { active: true } });
  const workspace = fakeWorkspace('stac-monitor');
  activateTool('profile', () => display.act('openProfileTool'), { display, workspace });
  assert.deepEqual(activeTools(display, workspace), ['profile']);
  assert.deepEqual(calls, ['toggleProbe:data-info', 'closeMeasure', 'toggleDraw', 'openProfileTool']);
  assert.equal(workspace.active, null, 'map tools need the map (tab "Normal")');
});

test('STAC-Monitor wählen: Kartenwerkzeuge werden abgewählt, das Register bleibt vorne', () => {
  const { display } = fakeDisplay({ assetExport: { open: true } });
  const workspace = fakeWorkspace(null);
  activateTool('stac-monitor', () => workspace.activate('stac-monitor'), { display, workspace });
  assert.deepEqual(activeTools(display, workspace), ['stac-monitor']);
});

test('jedes Ribbon-Werkzeug ist erfasst', () => {
  assert.deepEqual(
    EXCLUSIVE_TOOLS.map((tool) => tool.id).sort(),
    [
      'asset-pick',
      'buffer',
      'change-areas',
      'clip',
      'contours',
      'coordinate-entry',
      'coordinates',
      'coregister',
      'data-cube',
      'data-info',
      'dissolve',
      'draw',
      'dsm-diff',
      'dsm-quality',
      'edit-tin',
      'event-report',
      'export',
      'feature-tool',
      'flight-watch',
      'flood-sim',
      'flow',
      'hillshade',
      'm3c2',
      'map-layout',
      'mass-balance',
      'measure',
      'overlay',
      'pc-brep',
      'pc-dsm',
      'pc-ground',
      'pc-section',
      'pc-splat',
      'pc-stats',
      'pc-tin',
      'pc-wire',
      'point-series',
      'profile',
      'raster-calc',
      'raster-tin',
      'recipe',
      'rockslide-sim',
      'slope-aspect',
      'stac-monitor',
      'stac-search',
      'swipe',
      'viewshed',
      'volume-error',
      'vpc',
      'zonal-stats',
    ],
  );
});
