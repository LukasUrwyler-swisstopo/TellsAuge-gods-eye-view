import { defineStore } from 'pinia';
import { markRaw, shallowRef } from 'vue';
import { createOwners } from './owners.js';

/**
 * The Display panel as its view renders it. VisualSettings presents its
 * groups (`_presentDisplay()`), AircraftDisplay the 3D aircraft group, the
 * draw tool its controls and the file import its list, and each publishes
 * here. The controls' changes reach their owners (DisplayBindings, the draw
 * tool and the file import) through act(). VisualSettings also
 * publishes the active style, which the dock and the scene chrome show, and
 * the map source controls publish their chip row beside it.
 */
export const useDisplayStore = defineStore('gev-display', () => {
  /** The presented panel; null until VisualSettings first renders. */
  const view = shallowRef(null);

  /** @param {object} next A fresh presentation; every publish re-renders. */
  function publish(next) {
    view.value = markRaw(next);
  }

  /** The 3D aircraft group; null until AircraftDisplay first renders. */
  const models3d = shallowRef(null);

  /** @param {object} next A fresh presentation of the 3D aircraft group. */
  function publishModels3d(next) {
    models3d.value = markRaw(next);
  }

  /** The Draw controls; null until the draw tool first renders. */
  const draw = shallowRef(null);

  /** @param {object} next A fresh presentation of the Draw controls. */
  function publishDraw(next) {
    draw.value = markRaw(next);
  }

  /** The imported files and hint; null until the file import renders. */
  const geoImport = shallowRef(null);

  /** @param {object} next A fresh presentation of the imported files. */
  function publishGeoImport(next) {
    geoImport.value = markRaw(next);
  }

  /**
   * Die Abfrage-Werkzeuge (probe/mapProbeTools.js): `{active, popup, layers}`;
   * null, bis sie sich das erste Mal zeigen.
   */
  const probe = shallowRef(null);

  /** @param {object} next A fresh presentation of the probe tools. */
  function publishProbe(next) {
    probe.value = markRaw(next);
  }

  // Geoverarbeitung (geoprocessing/*Tool.js): je Werkzeug sein Zustand,
  // oder null, solange es zu ist.
  const dsmDiff = shallowRef(null);
  const profileTool = shallowRef(null);
  const measure = shallowRef(null);
  const assetExport = shallowRef(null);
  const swipe = shallowRef(null);
  /** Asset durch Klick in die Karte wählen (geoprocessing/assetPick.js): { target, busy, message }, oder null. */
  const assetPick = shallowRef(null);
  /** Ein Clip-Perimeter wird gezeichnet (gisTools/clipAreas.js), oder null. */
  const clipSketch = shallowRef(null);
  const stacMonitor = shallowRef(null);
  /** Register Map-Viewer 1, 2 … (app/mapViewers.js). */
  const mapViewers = shallowRef(null);
  /** Daten ▸ Import ▸ Online: der Dialog für die Adresse (import/onlineImport.js). */
  const onlineImport = shallowRef(null);
  /** Register "Einstellungen" (settings/settingsController.js). */
  const appSettings = shallowRef(null);
  /** Navigieren ▸ Projektion: Globus oder 2D-Karte (map2d/map2dView.js). */
  const mapProjection = shallowRef(null);
  /** Pop-up "Export-Eigenschaften" (export/exportDialog.js), oder null. */
  const exportDialog = shallowRef(null);
  /** Pop-up "Stapelverarbeitung" (gisTools/batch.js), oder null. */
  const batch = shallowRef(null);
  /** Register "Symbology": Darstellung der aktiven Layer (settings/activeLayerSettings.js). */
  const activeLayers = shallowRef(null);
  /** Ribbon ▸ Selection und Edit Features (features/editController.js). */
  const features = shallowRef(null);
  /** Ribbon ▸ Ansicht (ui/viewHistory.js): { canBack, canForward, hasAsset }. */
  const viewHistory = shallowRef(null);
  /** Ribbon ▸ Projekt (project/projectTools.js): { busy, name }. */
  const project = shallowRef(null);
  /** Pop-up "Projektion wechseln?" nach einem Import (import/projectionPrompt.js). */
  const projectionPrompt = shallowRef(null);
  /** Pop-up für den Namen eines gezeichneten Perimeters (gisTools/perimeterName.js). */
  const perimeterName = shallowRef(null);
  /** Attributtabellen (features/attributeController.js): { tables, panes }. */
  const attributes = shallowRef(null);
  /** Vektor-Layer für das Contents Pane (features/contentsController.js): { layers, properties }. */
  const contents = shallowRef(null);
  /** Ribbon ▸ Viewer ▸ Basemap: die Galerie (maps/basemapControl.js). */
  const basemapGallery = shallowRef(null);
  /**
   * Raster-/Punktwolken-Funktionen und STAC-Suche (gisTools/): je Werkzeug-Id
   * die Beschreibung seines Panels (ToolFormPanel.vue).
   */
  const gisTools = shallowRef({});
  /** @param {string} id @param {object|null} next */
  function publishGisTool(id, next) {
    gisTools.value = { ...gisTools.value, [id]: next && markRaw(next) };
  }
  /** @param {string} slot @param {object|null} next */
  function publishGeo(slot, next) {
    const target = { dsmDiff, profileTool, measure, assetExport, swipe, assetPick, clipSketch, stacMonitor, mapViewers, onlineImport, appSettings, mapProjection, exportDialog, activeLayers, features, viewHistory, attributes, contents, basemapGallery, project, projectionPrompt, perimeterName, batch }[slot];
    if (target) target.value = next && markRaw(next);
  }

  /** Der Export-Dialog für Gezeichnetes (export/drawExport.js), oder null. */
  const drawExport = shallowRef(null);

  /** @param {object|null} next A fresh presentation of the export dialog. */
  function publishDrawExport(next) {
    drawExport.value = next && markRaw(next);
  }

  /** Abfrage ▸ Koordinaten (coordinates/coordinateEntry.js), oder null. */
  const coordinateEntry = shallowRef(null);

  /** @param {object|null} next A fresh presentation of the coordinate dialog. */
  function publishCoordinateEntry(next) {
    coordinateEntry.value = next && markRaw(next);
  }

  /** Karte erstellen: Dialog und erstellte Karten (print/mapLayout.js). */
  const mapLayout = shallowRef(null);

  /** @param {object|null} next A fresh presentation of the map layout dialog. */
  function publishMapLayout(next) {
    mapLayout.value = next && markRaw(next);
  }

  /** Koordinaten des Mauszeigers (coordinates/cursorReadout.js), oder null. */
  const cursor = shallowRef(null);

  /** @param {{system: string, parts: string[]}|null} next */
  function publishCursor(next) {
    cursor.value = next && markRaw(next);
  }

  /** The active visual style; null until VisualSettings first presents it. */
  const style = shallowRef(null);

  /** @param {{name: string, label: string}} next The active style and its label. */
  function publishStyle(next) {
    style.value = markRaw(next);
  }

  /** The map source chips and status; null until the controls first render. */
  const mapSource = shallowRef(null);

  /** @param {object} next A fresh presentation of the map source row. */
  function publishMapSource(next) {
    mapSource.value = next && markRaw(next);
  }

  /** The map source controls whose `select(id)` a chip calls. */
  const mapSourceControls = shallowRef(null);

  /** @param {?object} controls The map source controls, or null to disconnect. */
  function connectMapSource(controls) {
    mapSourceControls.value = controls && markRaw(controls);
  }

  // DisplayBindings answers the Display controls and the dock's style
  // buttons, the draw tool and the file import their own.
  const { connect, detach, act } = createOwners();

  /**
   * The active style's parameter rows, `{style, rows}`; null while the style
   * has none. Each row's change calls act('setStyleParameter', name, value).
   */
  const parameters = shallowRef(null);

  /** @param {?{style: string, rows: object[]}} next */
  function publishParameters(next) {
    parameters.value = next && markRaw(next);
  }

  /**
   * The Cockpit's Display popover slots while Cockpit shows the Display
   * controls, `{hud, detection, parameters, models3d}` (elements); null while
   * they stay in the Display panel. The panel teleports its groups there.
   */
  const cockpitPortal = shallowRef(null);

  /** @param {?object} next The slots, or null to bring the groups home. */
  function publishCockpitPortal(next) {
    cockpitPortal.value = next && markRaw(next);
  }

  /** The phone shell's tab bar; null until the shell first presents it. */
  const phoneShell = shallowRef(null);

  /** @param {?{enabled: boolean, sheet: string|null, tabs: object[]}} next The phone shell's tabs, whether it is on and its open sheet. */
  function publishPhoneShell(next) {
    phoneShell.value = next && markRaw(next);
  }

  return {
    view,
    publish,
    models3d,
    publishModels3d,
    draw,
    publishDraw,
    geoImport,
    publishGeoImport,
    probe,
    publishProbe,
    drawExport,
    publishDrawExport,
    dsmDiff,
    profileTool,
    measure,
    assetExport,
    swipe,
    assetPick,
    clipSketch,
    stacMonitor,
    mapViewers,
    onlineImport,
    appSettings,
    mapProjection,
    gisTools,
    publishGisTool,
    exportDialog,
    batch,
    activeLayers,
    features,
    viewHistory,
    project,
    projectionPrompt,
    perimeterName,
    attributes,
    contents,
    basemapGallery,
    publishGeo,
    coordinateEntry,
    publishCoordinateEntry,
    cursor,
    publishCursor,
    mapLayout,
    publishMapLayout,
    style,
    publishStyle,
    parameters,
    publishParameters,
    cockpitPortal,
    publishCockpitPortal,
    phoneShell,
    publishPhoneShell,
    mapSource,
    publishMapSource,
    mapSourceControls,
    connectMapSource,
    connect,
    detach,
    act,
  };
});
