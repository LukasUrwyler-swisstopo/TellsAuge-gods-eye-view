import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DARK_CANVAS_TONE,
  SWISS_STACK_ID,
  createBasemapControl,
} from './basemapControl.js';

const RAD = Math.PI / 180;
const BERN = { longitude: 7.45 * RAD, latitude: 46.95 * RAD, height: 20_000 };
const PARIS = { longitude: 2.35 * RAD, latitude: 48.86 * RAD, height: 20_000 };

/** Imagery-Sammlung als Attrappe (was die Steuerung davon braucht). */
function fakeCollection() {
  const layers = [];
  const listeners = new Set();
  return {
    layers,
    get length() {
      return layers.length;
    },
    contains: (layer) => layers.includes(layer),
    add(layer, index = layers.length) {
      layers.splice(index, 0, layer);
      for (const listener of listeners) listener(layer, index);
    },
    remove(layer) {
      const at = layers.indexOf(layer);
      if (at >= 0) layers.splice(at, 1);
      return at >= 0;
    },
    layerAdded: {
      addEventListener(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };
}

const newLayer = () => ({ saturation: 1, brightness: 1, contrast: 1, gamma: 1 });

/** Kartensteuerung als Attrappe: Google 3D ohne, die anderen mit Globus. */
function fakeController(viewer, initial = 'photoreal') {
  const listeners = new Set();
  const calls = [];
  let active = initial;
  let base = null;
  const labels = {
    photoreal: 'Google 3D',
    swisstopo: 'swisstopo 3D',
    'esri-imagery': 'Esri Satellite',
    osm: 'OSM',
    'swisstopo-lk-color': 'swisstopo Landeskarte',
    'bing-aerial': 'Bing Aerial',
    'bing-labels': 'Bing Labels',
  };
  const apply = () => {
    viewer.scene.globe.show = active !== 'photoreal';
    if (base) viewer.imageryLayers.remove(base);
    base = null;
    if (active !== 'photoreal') {
      base = newLayer();
      viewer.imageryLayers.add(base, 0);
    }
  };
  apply();
  return {
    calls,
    getActiveId: () => active,
    getBaseImageryLayer: () => base,
    isStackAvailable: (id) => id !== 'bing-aerial' && id in labels,
    getStacks: () =>
      Object.entries(labels).map(([id, label]) => ({
        id,
        label,
        available: id !== 'bing-aerial',
        unavailableReason: id === 'bing-aerial' ? 'needs ion' : null,
      })),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async setStack(id) {
      calls.push(id);
      active = id;
      apply();
      for (const listener of listeners) listener({ activeId: active });
    },
  };
}

function setup({ position = PARIS, initial = 'photoreal', alps } = {}) {
  const viewer = {
    camera: { positionCartographic: position },
    imageryLayers: fakeCollection(),
    scene: { globe: { show: false }, requestRender() {} },
  };
  const tileset = { customShader: undefined, isDestroyed: () => false };
  const controller = fakeController(viewer, initial);
  const control = createBasemapControl({
    viewer,
    tileset,
    controller,
    createOrthoLayer: newLayer,
    createShader: () => ({ kind: 'dark-canvas' }),
    poll: 10,
    // Alpen im Bild: von aussen gesteuert, ohne Kamera-Projektion.
    ...(alps ? { alps: () => alps.visible, alpsStablePolls: 1 } : {}),
  });
  const tick = async (next) => {
    if (next) viewer.camera.positionCartographic = next;
    await new Promise((resolve) => setTimeout(resolve, 40));
  };
  const option = (id) => control.getState().options.find((entry) => entry.id === id);
  return { viewer, tileset, controller, control, tick, option };
}

test('Vorgabe ist Google 3D; swisstopo 3D ist ausserhalb der Schweiz nicht wählbar', async () => {
  const { control, controller, option, tick } = setup();
  try {
    await tick();
    assert.equal(controller.getActiveId(), 'photoreal');
    assert.equal(option('photoreal').selected, true);
    assert.equal(option(SWISS_STACK_ID).available, false);
    assert.equal(await control.select(SWISS_STACK_ID), false);
    assert.deepEqual(controller.calls, []);
    // Bing wird nicht angeboten, auch verfügbar nicht (Bing Labels).
    assert.equal(option('bing-aerial'), undefined);
    assert.equal(option('bing-labels'), undefined);
    assert.deepEqual(control.getState().options.map((entry) => entry.id), ['photoreal', SWISS_STACK_ID, 'swisstopo-lk-color', 'esri-imagery', 'osm']);
    assert.equal(option(SWISS_STACK_ID).meta.startsWith('swissALTI3D + SWISSIMAGE'), true);
    assert.match(option('esri-imagery').meta, /Esri World Imagery/);
    assert.match(option('osm').meta, /OpenStreetMap/);
  } finally {
    control.destroy();
  }
});

test('in der Schweiz sind beide wählbar; swisstopo 3D bringt SWISSIMAGE als Grundlage mit', async () => {
  const { control, controller, viewer, option, tick } = setup({ position: BERN });
  try {
    await tick();
    assert.equal(controller.getActiveId(), 'photoreal'); // nichts von selbst
    assert.equal(option(SWISS_STACK_ID).available, true);
    assert.equal(await control.select(SWISS_STACK_ID), true);
    assert.equal(controller.getActiveId(), SWISS_STACK_ID);
    // Grundebene der Kartensteuerung zuunterst, das Orthofoto direkt darüber.
    assert.equal(viewer.imageryLayers.length, 2);
    assert.equal(viewer.imageryLayers.layers[0], controller.getBaseImageryLayer());
    assert.equal(control.diagnostics().ortho, true);
    assert.equal(await control.select('photoreal'), true);
    assert.equal(viewer.imageryLayers.length, 0);
    assert.equal(control.diagnostics().swissPreferred, false);
  } finally {
    control.destroy();
  }
});

test('beim Verlassen der Schweiz kehrt die vorherige Basemap zurück, beim Wiederkommen swisstopo 3D', async () => {
  const { control, controller, tick } = setup({ position: BERN });
  try {
    await tick();
    await control.select(SWISS_STACK_ID);
    await tick(PARIS);
    assert.equal(controller.getActiveId(), 'photoreal');
    assert.equal(control.diagnostics().swissPreferred, true);
    await tick(BERN);
    assert.equal(controller.getActiveId(), SWISS_STACK_ID);
  } finally {
    control.destroy();
  }
});

test('ein Start in der Schweiz bleibt bei Google 3D', async () => {
  const { control, controller, tick } = setup({ position: BERN });
  try {
    await tick();
    await tick(PARIS);
    await tick(BERN);
    assert.equal(controller.getActiveId(), 'photoreal');
    assert.equal(control.diagnostics().swissPreferred, false);
  } finally {
    control.destroy();
  }
});

test('selectDefault: Google 3D, auch nach swisstopo 3D in der Schweiz', async () => {
  const { control, controller, tick } = setup({ position: BERN });
  try {
    await tick();
    await control.select(SWISS_STACK_ID);
    assert.equal(await control.selectDefault(), true);
    assert.equal(controller.getActiveId(), 'photoreal');
    // Kein Zurückspringen auf swisstopo 3D beim Wiederkommen.
    await tick(PARIS);
    await tick(BERN);
    assert.equal(controller.getActiveId(), 'photoreal');
  } finally {
    control.destroy();
  }
});

test('selectDefault: Alpen im Bild (Startansicht Aletschgletscher) – sofort swisstopo 3D, als Alpen-Regel', async () => {
  const alps = { visible: true };
  const { control, controller, tick } = setup({ position: BERN, alps });
  try {
    await control.select('photoreal');
    assert.equal(await control.selectDefault(), true);
    assert.equal(controller.getActiveId(), SWISS_STACK_ID);
    assert.equal(control.diagnostics().alpsAuto, true);
    // Verlassen die Alpen das Bild, kehrt Google 3D zurück.
    alps.visible = false;
    await tick();
    assert.equal(controller.getActiveId(), 'photoreal');
  } finally {
    control.destroy();
  }
});

test('selectDefault: Start schon auf swisstopo 3D in den Alpen – kein Umweg über Google 3D', async () => {
  const alps = { visible: true };
  const { control, controller } = setup({ position: BERN, initial: SWISS_STACK_ID, alps });
  try {
    assert.equal(await control.selectDefault(), true);
    assert.equal(controller.getActiveId(), SWISS_STACK_ID);
    assert.deepEqual(controller.calls, [], 'kein Kartenwechsel');
  } finally {
    control.destroy();
  }
});

test('Google 3D nachgereicht: Dark Canvas gilt auch auf dem späten Kachelsatz', async () => {
  const { control, viewer, controller } = setup({ position: BERN, initial: SWISS_STACK_ID });
  try {
    control.setDarkCanvas(true);
    const late = { customShader: undefined, isDestroyed: () => false };
    control.attachTileset(late);
    assert.deepEqual(late.customShader, { kind: 'dark-canvas' });
    control.setDarkCanvas(false);
    assert.equal(late.customShader, undefined);
    assert.equal(controller.getActiveId(), SWISS_STACK_ID);
    assert.ok(viewer);
  } finally {
    control.destroy();
  }
});

test('swisstopo 3D gilt nie ausserhalb der Schweiz, auch wenn es von anderswo gewählt wird', async () => {
  const { control, controller, tick } = setup();
  try {
    await tick();
    await controller.setStack(SWISS_STACK_ID); // z.B. per Sprachbefehl
    await tick();
    assert.equal(controller.getActiveId(), 'photoreal');
  } finally {
    control.destroy();
  }
});

test('Dark Canvas: Grundebenen grau und dunkel, Google 3D per Shader – und wieder zurück', async () => {
  const { control, controller, tileset, viewer, tick } = setup({
    position: BERN,
  });
  try {
    await tick();
    control.setDarkCanvas(true);
    assert.deepEqual(tileset.customShader, { kind: 'dark-canvas' });
    // Auch die Grundebenen einer danach gewählten Globus-Basemap sind grau.
    await control.select(SWISS_STACK_ID);
    assert.equal(viewer.imageryLayers.length, 2);
    for (const layer of viewer.imageryLayers.layers) {
      assert.equal(layer.saturation, DARK_CANVAS_TONE.saturation);
      assert.equal(layer.brightness, DARK_CANVAS_TONE.brightness);
    }
    control.setDarkCanvas(false);
    assert.equal(tileset.customShader, undefined);
    for (const layer of viewer.imageryLayers.layers) {
      assert.equal(layer.saturation, 1);
      assert.equal(layer.brightness, 1);
    }
    assert.equal(controller.getActiveId(), SWISS_STACK_ID);
  } finally {
    control.destroy();
  }
});

test('Dark Canvas startet immer aus', async () => {
  const { control, tileset, tick } = setup();
  try {
    await tick();
    assert.equal(control.diagnostics().darkCanvas, false);
    assert.equal(tileset.customShader, undefined);
  } finally {
    control.destroy();
  }
});

test('Dark Canvas der Punktwolken geht mit ihnen aus, eines von Hand nicht', async () => {
  const { control, tileset, tick } = setup();
  try {
    await tick();
    // Automatisch an und wieder aus.
    control.requestAutoDarkCanvas();
    assert.deepEqual(tileset.customShader, { kind: 'dark-canvas' });
    assert.equal(control.getState().darkCanvasAuto, true);
    control.releaseAutoDarkCanvas();
    assert.equal(control.diagnostics().darkCanvas, false);
    assert.equal(tileset.customShader, undefined);
    // Von Hand an: weder Anfrage noch Freigabe ändern etwas.
    control.setDarkCanvas(true);
    control.requestAutoDarkCanvas();
    control.releaseAutoDarkCanvas();
    assert.equal(control.diagnostics().darkCanvas, true);
    assert.equal(control.getState().darkCanvasAuto, false);
    control.setDarkCanvas(false);
    // Automatisch an, dann von Hand bestätigt: bleibt nach der Freigabe an.
    control.requestAutoDarkCanvas();
    control.setDarkCanvas(true);
    control.releaseAutoDarkCanvas();
    assert.equal(control.diagnostics().darkCanvas, true);
  } finally {
    control.destroy();
  }
});

test('Anforderung (Swipe): swisstopo 3D automatisch, danach zurück auf Google 3D', async () => {
  const { control, controller, tick } = setup({ position: BERN });
  try {
    await tick();
    control.requestAutoSwiss();
    await tick();
    assert.equal(controller.getActiveId(), SWISS_STACK_ID);
    assert.equal(control.diagnostics().swissAuto, true);
    control.releaseAutoSwiss();
    await tick();
    assert.equal(controller.getActiveId(), 'photoreal');
    assert.equal(control.diagnostics().swissPreferred, false);
  } finally {
    control.destroy();
  }
});

test('Anforderung (Swipe) ausserhalb der Schweiz: swisstopo 3D greift beim Einfliegen', async () => {
  const { control, controller, tick } = setup({ position: PARIS });
  try {
    await tick();
    control.requestAutoSwiss();
    await tick();
    assert.equal(controller.getActiveId(), 'photoreal');
    await tick(BERN);
    assert.equal(controller.getActiveId(), SWISS_STACK_ID);
    control.releaseAutoSwiss();
    await tick();
    assert.equal(controller.getActiveId(), 'photoreal');
  } finally {
    control.destroy();
  }
});

test('eine Basemap von Hand übersteht das Ausschalten der swisstopo-Layer', async () => {
  const { control, controller, tick } = setup({ position: BERN });
  try {
    await tick();
    control.requestAutoSwiss();
    await tick();
    await control.select('esri-imagery');
    control.releaseAutoSwiss();
    await tick();
    assert.equal(controller.getActiveId(), 'esri-imagery');
    // swisstopo 3D von Hand: weder Anfrage noch Freigabe ändern etwas.
    await control.select(SWISS_STACK_ID);
    control.requestAutoSwiss();
    control.releaseAutoSwiss();
    await tick();
    assert.equal(controller.getActiveId(), SWISS_STACK_ID);
    assert.equal(control.diagnostics().swissAuto, false);
  } finally {
    control.destroy();
  }
});

test('Freigabe während des Wechsels: zurück auf Google 3D, sobald er fertig ist', async () => {
  const { control, controller, tick } = setup({ position: BERN });
  try {
    await tick();
    control.requestAutoSwiss(); // Wechsel läuft
    control.releaseAutoSwiss();
    await tick();
    await tick();
    assert.equal(controller.getActiveId(), 'photoreal');
  } finally {
    control.destroy();
  }
});

test('Alpen im Bild: swisstopo 3D automatisch, ohne Alpen zurück auf Google 3D', async () => {
  const alps = { visible: false };
  const { control, controller, option, tick } = setup({ position: BERN, alps });
  try {
    await tick();
    assert.equal(controller.getActiveId(), 'photoreal');
    alps.visible = true;
    await tick();
    assert.equal(controller.getActiveId(), SWISS_STACK_ID);
    assert.equal(control.diagnostics().alpsAuto, true);
    assert.match(option(SWISS_STACK_ID).meta, /automatic while the Alps are in view/);
    alps.visible = false;
    await tick();
    assert.equal(controller.getActiveId(), 'photoreal');
    assert.equal(control.diagnostics().swissPreferred, false);
  } finally {
    control.destroy();
  }
});

test('Alpen im Bild, Google 3D von Hand gewählt: bleibt, auch wenn die Alpen neu ins Bild kommen', async () => {
  const alps = { visible: true };
  const { control, controller, tick } = setup({ position: BERN, alps });
  try {
    await tick();
    assert.equal(controller.getActiveId(), SWISS_STACK_ID);
    await control.select('photoreal');
    await tick();
    await tick();
    assert.equal(controller.getActiveId(), 'photoreal', 'a choice by hand wins');
    alps.visible = false;
    await tick();
    alps.visible = true;
    await tick();
    assert.equal(controller.getActiveId(), 'photoreal', 'no automatic change after a choice');
    // Erst die Vorgabe-Ansicht setzt die Automatik wieder ein.
    await control.selectDefault();
    assert.equal(controller.getActiveId(), SWISS_STACK_ID);
  } finally {
    control.destroy();
  }
});

test('Alpen und swisstopo-Layer: zurück auf Google 3D erst, wenn beides vorbei ist', async () => {
  const alps = { visible: true };
  const { control, controller, tick } = setup({ position: BERN, alps });
  try {
    await tick();
    control.requestAutoSwiss();
    alps.visible = false;
    await tick();
    assert.equal(controller.getActiveId(), SWISS_STACK_ID, 'the layers still need it');
    control.releaseAutoSwiss();
    await tick();
    assert.equal(controller.getActiveId(), 'photoreal');
  } finally {
    control.destroy();
  }
});

test('Alpen ausserhalb der Schweiz-Zone zählen nicht', async () => {
  const alps = { visible: true };
  const { control, controller, tick } = setup({ position: PARIS, alps });
  try {
    await tick();
    await tick();
    assert.equal(controller.getActiveId(), 'photoreal');
  } finally {
    control.destroy();
  }
});

test('Landeskarte: ganze Erde → Google 3D (sonst weisser Globus), über der Schweiz wieder die Landeskarte', async () => {
  const LK = 'swisstopo-lk-color';
  const { control, controller, tick, option } = setup({ position: BERN });
  try {
    await tick();
    assert.equal(await control.select(LK), true);
    await tick({ ...BERN, height: 12_000_000 });
    assert.equal(controller.getActiveId(), 'photoreal');
    assert.equal(option(LK).available, false);
    await tick(BERN);
    assert.equal(controller.getActiveId(), LK);
    // Draussen von Hand gewählt: die Landeskarte kommt nicht zurück.
    await tick(PARIS);
    await control.select('osm');
    await tick(BERN);
    assert.equal(controller.getActiveId(), 'osm');
  } finally {
    control.destroy();
  }
});

test('Landeskarte von Hand bleibt, auch wenn Alpen ins Bild kommen', async () => {
  const alps = { visible: false };
  const { control, controller, tick } = setup({ position: BERN, alps });
  try {
    await tick();
    await control.select('swisstopo-lk-color');
    alps.visible = true;
    await tick();
    assert.equal(controller.getActiveId(), 'swisstopo-lk-color');
  } finally {
    control.destroy();
  }
});

test('gewählte Basemap: herauszoomen und wieder in die Schweiz – sie bleibt, auch beim Zoom auf einen Layer', async () => {
  for (const id of ['esri-imagery', 'osm', 'photoreal', SWISS_STACK_ID]) {
    const alps = { visible: true };
    const { control, controller, tick } = setup({ position: BERN, alps });
    try {
      await tick();
      await control.select(id);
      alps.visible = false;
      await tick({ ...BERN, height: 12_000_000 });
      alps.visible = true;
      await tick(BERN);
      await tick();
      assert.equal(controller.getActiveId(), id);
      control.preferSwiss();
      await tick();
      assert.equal(controller.getActiveId(), id);
    } finally {
      control.destroy();
    }
  }
});

test('gewählte Basemap und Swipe: Globuskarten bleiben, Google 3D kehrt danach zurück', async () => {
  const alps = { visible: true };
  const { control, controller, tick } = setup({ position: BERN, alps });
  try {
    await tick();
    await control.select('esri-imagery');
    control.requestAutoSwiss('swipe');
    await tick();
    assert.equal(controller.getActiveId(), 'esri-imagery');
    control.releaseAutoSwiss('swipe');
    await control.select('photoreal');
    control.requestAutoSwiss('swipe');
    await tick();
    assert.equal(controller.getActiveId(), SWISS_STACK_ID, 'Swipe braucht den Globus');
    control.releaseAutoSwiss('swipe');
    await tick();
    assert.equal(controller.getActiveId(), 'photoreal');
  } finally {
    control.destroy();
  }
});
