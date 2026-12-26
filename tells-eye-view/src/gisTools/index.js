import * as Cesium from 'cesium';
import { rememberAssetExtent, setExtentZoom } from '../ui/zoomToLayer.js';
import { viewExtent } from '../geoprocessing/assets.js';
import { sharedSpecialFlightIndex } from '../layers/swissSpecialFlights/flightIndex.js';
import { openLayerGroup } from '../ui/layerPanel/groupState.js';
import { ANALYSIS_LAYER_ID } from './analysisLayer.js';
import { DSM_DIFF_LAYER_ID } from '../geoprocessing/dsmDiffLayer.js';
import { createCogCache, onImportsChange } from './rasterSources.js';
import { createContoursTool, createPointSeriesTool, createZonalTool } from './rasterTools.js';
import { createPointCloudDsmTool, createPointCloudStatsTool } from './pointCloudTools.js';
import { createPointCloudSectionTool } from './pointCloudSection.js';
import { createStacSearchTool } from './stacSearchTool.js';
import { createTerrainTool } from './terrainTools.js';
import { createVpcTool } from './vpcTool.js';
import { IMPORTED_LAYERS_ID } from '../import/importedLayers.js';
import { initExportDialog, requestExport } from '../export/exportDialog.js';
import { createFileSaver } from '../export/fileSaver.js';
import { readCopcBox } from '../layers/swissSpecialFlights/pointCloudLayer.js';
import { drawnAreas, lv95BoxToWgs84ForAreas } from './rasterSources.js';
import { ringBbox } from './zonal.js';

/**
 * @file Die Werkzeuge nach RustGIS (Ribbon ▸ Suche ▸ STAC-Suche, Raster-
 * Funktionen, Punktwolken-Funktionen; Bereich "Werkzeuge"): gemeinsamer
 * Rahmen. Jedes Werkzeug beschreibt sein Panel (ToolFormPanel.vue) im
 * Display-Store (`gisTools[id]`) und antwortet auf `openGisTool`,
 * `closeGisTool`, `gisToolField` und `gisToolAction`. Das Gebiet ist der
 * Kartenausschnitt (Globus oder 2D-Karte); Ergebnisse gehen in den Layer
 * "Analyse-Ergebnisse" unter "Temporäre Layer".
 * @module gisTools
 */

export const GIS_TOOL_IDS = Object.freeze([
  'stac-search',
  'contours',
  'hillshade',
  'slope-aspect',
  'zonal-stats',
  'point-series',
  'pc-dsm',
  'pc-stats',
  'pc-section',
  'vpc',
]);

/**
 * @param {object} options
 * @param {object} options.viewer Cesium-Viewer
 * @param {object} options.dataManager
 * @param {object} [options.annotations] Whiteboard (gezeichnete Flächen)
 * @param {object} [options.map2d] 2D-Karte (Ausschnitt, Hinzoomen)
 * @param {(id: string, view: object|null) => void} options.publish
 * @param {(actions: object) => () => void} options.connect
 * @param {(text: string) => void} [options.toast]
 */
export function initGisTools({
  viewer,
  dataManager,
  annotations = null,
  map2d = null,
  publish,
  publishExport = () => {},
  startDrawing = () => {},
  importFiles = null,
  connect,
  toast = () => {},
  index = sharedSpecialFlightIndex(),
  fetchImpl: baseFetch = (...args) => globalThis.fetch(...args),
}) {
  const imports = () => dataManager?.layers?.get(IMPORTED_LAYERS_ID)?.module ?? null;
  // Lesen wie die Importe: lokale Dateien (File.slice) und signierte Adressen.
  const fetchImpl = (url, init) => (imports()?.fetch ? imports().fetch(url, init) : baseFetch(url, init));
  const ctx = {
    viewer,
    dataManager,
    annotations,
    get map2d() {
      return map2d;
    },
    index,
    fetchImpl,
    toast,
    publish,
    getCog: createCogCache(fetchImpl),
    /** Der Layer "Importierte Layer" (Quellen der Werkzeuge), oder null. */
    get imports() {
      return imports();
    },
    /** Ein Ergebnis exportieren: immer über das Pop-up "Export-Eigenschaften". */
    requestExport,
    /** Vektordateien wie über Daten ▸ Import laden (ui/geoFileImport.js). */
    importFiles,
    /** Das Werkzeug Zeichnen mit einer Form starten ('area', 'line', 'pin'). */
    startDrawing,
    /** Der Kartenausschnitt in WGS84 und LV95 (Globus oder 2D-Karte). */
    area() {
      if (map2d?.active) return map2d.viewExtent?.() ?? null;
      return viewExtent(viewer);
    },
    /** Ein Ergebnis in "Analyse-Ergebnisse" legen, den Layer einschalten und die Gruppe öffnen. */
    addAnalysisResult(result) {
      const module = dataManager?.layers?.get(ANALYSIS_LAYER_ID)?.module;
      if (!module) return null;
      const id = module.addResult(result);
      void dataManager.setEnabled(ANALYSIS_LAYER_ID, true, { origin: 'user' }).catch((error) => console.warn('[GIS] layer not enabled:', error));
      openLayerGroup('group:Temporary layers');
      return id;
    },
    /** Ein DSM-DIFF (Zonenstatistik) in den Layer "DSM-DIFF" legen und einschalten. */
    addDsmDiff(result, options) {
      const module = dataManager?.layers?.get(DSM_DIFF_LAYER_ID)?.module;
      if (!module) return null;
      const id = module.addResult(result, options);
      void dataManager.setEnabled(DSM_DIFF_LAYER_ID, true, { origin: 'user' }).catch((error) => console.warn('[GIS] layer not enabled:', error));
      openLayerGroup('group:Temporary layers');
      return id;
    },
    /** Zu einem Rechteck [W, S, O, N] (Grad) zoomen. */
    flyToBbox([west, south, east, north]) {
      rememberAssetExtent([west, south, east, north]);
      if (map2d?.active) {
        map2d.fitWgs84?.([west, south, east, north]);
        return;
      }
      const padX = Math.max(0.001, (east - west) * 0.15);
      const padY = Math.max(0.001, (north - south) * 0.15);
      viewer?.camera?.flyTo({ destination: Cesium.Rectangle.fromDegrees(west - padX, south - padY, east + padX, north + padY), duration: 1.2 });
    },
  };
  // Zoom auf Layer im Contents Pane fliegt wie die Werkzeuge (ui/zoomToLayer.js).
  setExtentZoom((box) => ctx.flyToBbox(box));
  const tools = [
    createStacSearchTool(ctx),
    createContoursTool(ctx),
    createTerrainTool(ctx, 'hillshade'),
    createTerrainTool(ctx, 'slope-aspect'),
    createZonalTool(ctx),
    createPointSeriesTool(ctx),
    createPointCloudDsmTool(ctx),
    createPointCloudStatsTool(ctx),
    createPointCloudSectionTool(ctx),
    createVpcTool(ctx),
  ];
  const byId = new Map(tools.map((tool) => [tool.id, tool]));
  const exportDialog = initExportDialog({
    publish: publishExport,
    saver: createFileSaver({ id: 'gev-export-properties' }),
    viewArea: () => ctx.area(),
    areas: () => drawnAreas(annotations?.list?.() || []).map((area) => ({ id: area.id, name: area.name, bbox: lv95BoxToWgs84ForAreas(ringBbox(area.ring)) })),
    readCopcBox,
    toast,
    fetchImpl: baseFetch,
  });
  const disconnect = connect({
    openGisTool: (id) => byId.get(id)?.open(),
    closeGisTool: (id) => byId.get(id)?.close(),
    gisToolField: (id, field, value) => byId.get(id)?.field(field, value),
    gisToolAction: (id, action, payload) => byId.get(id)?.action(action, payload),
    exportField: (id, value) => exportDialog.field(id, value),
    exportAction: (id) => exportDialog.action(id),
  });
  // Neue oder gelöschte Zeichnungen: die Flächen-Auswahl der offenen Werkzeuge.
  const offBoard =
    annotations?.onChange?.(() => {
      for (const tool of tools) if (tool.isOpen) tool.present?.();
    }) || (() => {});
  for (const tool of tools) tool.present();
  // Ein neuer Import steht in offenen Werkzeugen sofort zur Wahl.
  const offImports = onImportsChange(imports(), () => {
    for (const tool of tools) if (tool.isOpen && tool.id !== 'stac-search') void tool.refresh?.();
  });

  return {
    tools: byId,
    /** Die Asset-Liste eines offenen Werkzeugs für den aktuellen Ausschnitt neu lesen. */
    refresh: (id) => byId.get(id)?.refresh?.(),
    /** 2D-Karte: Klick für die Punkt-Zeitreihe. */
    pickAt: (lonLat) => byId.get('point-series')?.pickAt?.(lonLat),
    destroy() {
      disconnect?.();
      offBoard();
      offImports();
      exportDialog.destroy();
      for (const tool of tools) {
        if (tool.isOpen) tool.close();
        tool.destroy?.();
      }
    },
  };
}
