import * as Cesium from 'cesium';
import { readableUrl } from './publicCopies.js';
import { rememberAssetExtent, setExtentZoom, setFlatMapState } from '../ui/zoomToLayer.js';
import { viewExtent } from '../geoprocessing/assets.js';
import { sharedSpecialFlightIndex } from '../layers/swissSpecialFlights/flightIndex.js';
import { openLayerGroup } from '../ui/layerPanel/groupState.js';
import { ANALYSIS_LAYER_ID } from './analysisLayer.js';
import { FEATURE_LAYERS_ID } from '../features/featureLayersLayer.js';
import { DSM_DIFF_LAYER_ID } from '../geoprocessing/dsmDiffLayer.js';
import { PERIMETER_COLOR } from './stacPerimeter.js';
import { createCogCache, onImportsChange } from './rasterSources.js';
import { createContoursTool, createPointSeriesTool, createZonalTool } from './rasterTools.js';
import { createPointCloudDsmTool, createPointCloudStatsTool } from './pointCloudTools.js';
import { createPointCloudSectionTool } from './pointCloudSection.js';
import { BATCH_TOOLS, createBatch } from './batch.js';
import { createStacSearchTool } from './stacSearchTool.js';
import { createTerrainTool } from './terrainTools.js';
import { createSplatTool } from './splatTool.js';
import { createBrepTool } from './brepTool.js';
import { createWireTool } from './wireTool.js';
import { createTinTool } from './tinTool.js';
import { createRasterTinTool } from './rasterTinTool.js';
import { createEditTinTool } from './editTinTool.js';
import { createVpcTool } from './vpcTool.js';
import { createFloodTool } from '../simulation/floodTool.js';
import { createSlideTool } from '../simulation/slideTool.js';
import { createDataCubeTool } from '../dataCube/cubeTool.js';
import { createChangeAreasTool, createCoregisterTool, createMassBalanceTool, createVolumeErrorTool } from '../change/changeTools.js';
import { createQualityTool } from '../change/qualityTool.js';
import { createEventTool } from '../change/eventTool.js';
import { createM3c2Tool } from '../change/m3c2Tool.js';
import { createBufferTool, createClipTool, createDissolveTool, createOverlayTool } from '../features/vectorTools.js';
import { createRecipes } from '../workflow/recipeTool.js';
import { createWatchTool } from '../workflow/watchTool.js';
import { createGroundTool } from './groundTool.js';
import { createFlowTool, createRasterCalcTool, createViewshedTool } from './surfaceTools.js';
import { GIS_TOOL_IDS } from './toolIds.js';
import { IMPORTED_LAYERS_ID } from '../import/importedLayers.js';
import { initExportDialog, requestExport } from '../export/exportDialog.js';
import { createFileSaver } from '../export/fileSaver.js';
import { readCopcBox } from '../layers/swissSpecialFlights/pointCloudLayer.js';
import { drawnAreas, lv95BoxToWgs84ForAreas } from './rasterSources.js';
import { ringBbox } from './zonal.js';
import { t, translateKnown } from '../i18n/index.js';
import { pointerOwner } from '../data/inputOwnership.js';
import { pointerOwnerName } from '../data/pointerOwnerNames.js';
import { startSketch } from '../geoprocessing/sketch.js';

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

/** Nach einer Kartenbewegung so lange warten, bis die Listen neu gelesen werden. */
const MOVE_MS = 400;

export { GIS_TOOL_IDS };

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
  featureHub = null,
  map2d = null,
  publish,
  publishExport = () => {},
  publishBatch = () => {},
  startDrawing = () => {},
  importFiles = null,
  toolLabel = (id) => id,
  flashBox = null,
  flashPoint = null,
  showPerimeter = null,
  showFloodMarks = null,
  connect,
  toast = () => {},
  index = sharedSpecialFlightIndex(),
  fetchImpl: baseFetch = (...args) => globalThis.fetch(...args),
}) {
  const imports = () => dataManager?.layers?.get(IMPORTED_LAYERS_ID)?.module ?? null;
  // Lesen wie die Importe: lokale Dateien (File.slice) und signierte Adressen.
  const fetchImpl = (url, init) => (imports()?.fetch ? imports().fetch(url, init) : baseFetch(readableUrl(url), init));
  /** Laufendes Zeichnen einer Fläche für ein Werkzeug (Such-Perimeter), oder null. */
  let areaSketch = null;
  const ctx = {
    viewer,
    dataManager,
    annotations,
    /** Vektor-Layer des Contents Pane und ihre Auswahl (features/featureHub.js), oder null. */
    hub: featureHub,
    get map2d() {
      return map2d;
    },
    index,
    fetchImpl,
    toast,
    // Knopf "Stapelverarbeitung" in den Werkzeugen, die ihn unterstützen.
    publish: (id, view) => publish(id, view?.open && BATCH_TOOLS.includes(id) ? { ...view, batch: true } : view),
    getCog: createCogCache(fetchImpl),
    /** Der Layer "Importierte Layer" (Quellen der Werkzeuge), oder null. */
    get imports() {
      return imports();
    },
    /** Ein Ergebnis exportieren: immer über das Pop-up "Export-Eigenschaften". */
    requestExport,
    /** Name eines Werkzeugs, wie ihn das Ribbon zeigt. */
    toolLabel,
    /** Vektordateien wie über Daten ▸ Import laden (ui/geoFileImport.js). */
    importFiles,
    /** Ein Rechteck in der Karte kurz aufleuchten lassen (features/flashPainter.js). */
    flashBox,
    /** Einen Ort blinken lassen, bis null kommt (features/pointFlashPainter.js). */
    flashPoint,
    /** Den Umriss des Such-Perimeters zeigen bzw. (null) wegnehmen. */
    showPerimeter,
    /** Quellen und Durchlässe der Hochwassersimulation zeigen (simulation/floodView.js). */
    showFloodMarks,
    /**
     * Eine Fläche (`mode`: auch 'line' oder 'point') für ein Werkzeug zeichnen; ablegen lässt sie danach
     * clipAreas.js (`store`). In der 2D-Karte zeichnet diese selbst und meldet sich über
     * `sketchLonLat`; Enter und Esc gelten in beiden.
     * @returns {null|{cancel: Function}}
     */
    sketchArea({ mode = 'polygon', onDone, onCancel }) {
      const end = (run) => {
        areaSketch = null;
        run();
      };
      const sketch = startSketch({
        viewer,
        owner: 'stac-search',
        mode,
        color: PERIMETER_COLOR,
        onDone: (points) => end(() => onDone(points.map(({ lon, lat }) => [lon, lat]))),
        onCancel: () => end(onCancel),
      });
      if (!sketch) {
        toast(t('{owner} is using the pointer — close it first.', { owner: translateKnown(pointerOwnerName(pointerOwner())) }));
        return null;
      }
      areaSketch = { sketch, onDone };
      return { cancel: () => sketch.cancel() };
    },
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
      if (Number.isFinite(result.opacity) && result.opacity < 1) module.updateResult(id, { opacity: result.opacity });
      void dataManager.setEnabled(ANALYSIS_LAYER_ID, true, { origin: 'user' }).catch((error) => console.warn('[GIS] layer not enabled:', error));
      if (result.visible === false) module.updateResult(id, { visible: false });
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
    /** Berechnete Features als neuen Vektor-Layer ablegen (features/featureHub.js). */
    addFeatureLayer({ name, geometry, features, style = {}, fields = [] }) {
      if (!featureHub) return null;
      const layer = featureHub.createLayer({ name, geometry, style, fields, features: features.map((feature) => ({ id: featureHub.newFeatureId(), ...feature })) });
      if (dataManager?.layers?.has(FEATURE_LAYERS_ID)) void dataManager.setEnabled(FEATURE_LAYERS_ID, true, { origin: 'user' }).catch((error) => console.warn('[GIS] layer not enabled:', error));
      openLayerGroup('group:Temporary layers');
      return layer.id;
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
  setFlatMapState(() => Boolean(map2d?.active));
  /** Werkzeug-Id → Erzeuger; die Stapelverarbeitung baut damit je Zeile eine eigene Instanz. */
  const factories = {
    'stac-search': createStacSearchTool,
    contours: createContoursTool,
    hillshade: (own) => createTerrainTool(own, 'hillshade'),
    'slope-aspect': (own) => createTerrainTool(own, 'slope-aspect'),
    'zonal-stats': createZonalTool,
    'point-series': createPointSeriesTool,
    'pc-dsm': createPointCloudDsmTool,
    'pc-stats': createPointCloudStatsTool,
    'pc-section': createPointCloudSectionTool,
    'pc-splat': createSplatTool,
    'pc-wire': createWireTool,
    'pc-brep': createBrepTool,
    'pc-tin': createTinTool,
    'raster-tin': createRasterTinTool,
    'edit-tin': createEditTinTool,
    vpc: createVpcTool,
    'flood-sim': createFloodTool,
    'rockslide-sim': createSlideTool,
    'data-cube': createDataCubeTool,
    'raster-calc': createRasterCalcTool,
    viewshed: createViewshedTool,
    flow: createFlowTool,
    'pc-ground': createGroundTool,
    'dsm-quality': createQualityTool,
    coregister: createCoregisterTool,
    'volume-error': createVolumeErrorTool,
    'change-areas': createChangeAreasTool,
    m3c2: createM3c2Tool,
    'mass-balance': createMassBalanceTool,
    'event-report': createEventTool,
    buffer: createBufferTool,
    clip: createClipTool,
    overlay: createOverlayTool,
    dissolve: createDissolveTool,
  };
  // Rezepte lesen bei den sichtbaren Werkzeugen mit und wiederholen mit eigenen Instanzen.
  const recipes = createRecipes(ctx, { factories });
  const tools = GIS_TOOL_IDS.map((id) => (id === 'recipe' ? recipes.tool : id === 'flight-watch' ? createWatchTool(ctx) : factories[id](recipes.contextFor(id))));
  const batch = createBatch({ ctx, factories, publish: publishBatch });
  const byId = new Map(tools.map((tool) => [tool.id, tool]));
  const exportDialog = initExportDialog({
    publish: publishExport,
    saver: createFileSaver({ id: 'gev-export-properties' }),
    viewArea: () => ctx.area(),
    areas: () => drawnAreas(annotations?.list?.() || []).map((area) => ({ id: area.id, name: area.name, bbox: lv95BoxToWgs84ForAreas(ringBbox(area.ring)) })),
    readCopcBox,
    toast,
    isSelected: (layerId, featureId) => Boolean(featureHub?.isSelected?.(layerId, featureId)),
    selectedIds: (layerId) => featureHub?.selectedIds?.(layerId) ?? [],
    fetchImpl: baseFetch,
  });
  const disconnect = connect({
    openGisTool: (id) => byId.get(id)?.open(),
    closeGisTool: (id) => byId.get(id)?.close(),
    gisToolField: (id, field, value) => byId.get(id)?.field(field, value),
    gisToolAction: (id, action, payload) => recipes.around(id, action, () => byId.get(id)?.action(action, payload)),
    openBatch: (id, fields) => batch.open(id, fields),
    batchCell: (row, id, value) => batch.cell(row, id, value),
    batchShared: (id, value) => batch.shared(id, value),
    batchAction: (id, payload) => batch.action(id, payload),
    exportField: (id, value) => exportDialog.field(id, value),
    exportAction: (id) => exportDialog.action(id),
  });
  // Neue oder gelöschte Zeichnungen: die Flächen-Auswahl der offenen Werkzeuge.
  const offBoard =
    annotations?.onChange?.(() => {
      for (const tool of tools) if (tool.isOpen) tool.present?.();
    }) || (() => {});
  // Geänderte Vektor-Layer: Werkzeuge, die sie zur Wahl stellen.
  let stale = false;
  const offHub = featureHub?.subscribe?.(() => {
    if (stale) return;
    stale = true;
    queueMicrotask(() => {
      stale = false;
      for (const tool of tools) if (tool.isOpen && tool.usesLayers) tool.present();
    });
  });
  for (const tool of tools) tool.present();
  // Karte bewegt: die Listen offener Werkzeuge folgen der neuen Bildmitte.
  let moved = null;
  // Landesweite Höhenmodelle strecken ihre Farben über den Ausschnitt.
  const mosaics = [...(dataManager?.layers?.values?.() ?? [])].map(({ module }) => module).filter((module) => module?.setViewSource);
  for (const module of mosaics) module.setViewSource(() => ctx.area());
  const onMove = () => {
    for (const module of mosaics) module.viewMoved();
    clearTimeout(moved);
    moved = setTimeout(() => {
      for (const tool of tools) if (tool.isOpen && tool.id !== 'stac-search') void tool.refresh?.();
    }, MOVE_MS);
  };
  const offCamera = viewer?.camera?.moveEnd?.addEventListener?.(onMove);
  const off2d = map2d?.onMoveEnd?.(onMove);
  // Ein neuer Import steht in offenen Werkzeugen sofort zur Wahl.
  const offImports = onImportsChange(imports(), () => {
    for (const tool of tools) if (tool.isOpen && tool.id !== 'stac-search') void tool.refresh?.();
  });

  return {
    tools: byId,
    recipes,
    /** Die Asset-Liste eines offenen Werkzeugs für den aktuellen Ausschnitt neu lesen. */
    refresh: (id) => byId.get(id)?.refresh?.(),
    /** 2D-Karte: Klick für die Hochwassersimulation (Quelle setzen) bzw. die Punkt-Zeitreihe. */
    pickAt: (lonLat) => byId.get(byId.get('flood-sim')?.picking ? 'flood-sim' : 'point-series')?.pickAt?.(lonLat),
    /** Eine Fläche nur für ein Werkzeug zeichnen (clipAreas.js). */
    sketchArea: (options) => ctx.sketchArea(options),
    /** 2D-Karte: die dort fertig gezeichnete Fläche ([Länge, Breite] in Grad). */
    sketchLonLat(coordinates) {
      const own = areaSketch;
      if (!own) return;
      // Zuerst übergeben: das Beenden des Globus-Zeichnens ist dann kein Abbruch mehr.
      own.sketch.dispose();
      areaSketch = null;
      own.onDone(coordinates);
    },
    destroy() {
      disconnect?.();
      offBoard();
      offHub?.();
      clearTimeout(moved);
      offCamera?.();
      off2d?.();
      offImports();
      for (const module of mosaics) module.setViewSource(null);
      batch.close();
      exportDialog.destroy();
      for (const tool of tools) {
        if (tool.isOpen) tool.close();
        tool.destroy?.();
      }
    },
  };
}
