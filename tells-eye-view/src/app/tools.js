import { watch } from 'vue';
import { SceneDirector } from '../scenes/director.js';
import { initAnnotations } from '../annotations/index.js';
import { initDrawTool } from '../annotations/drawTool.js';
import { DRAWINGS_LAYER_ID } from '../annotations/drawingsLayer.js';
import { initMapProbeTools } from '../probe/mapProbeTools.js';
import { initDrawExport } from '../export/drawExport.js';
import { initCoordinateEntry } from '../coordinates/coordinateEntry.js';
import { initCursorReadout } from '../coordinates/cursorReadout.js';
import { initMap2d } from '../map2d/map2dView.js';
import { createClipAreas } from '../gisTools/clipAreas.js';
import { initPerimeterName } from '../gisTools/perimeterName.js';
import { initGisTools } from '../gisTools/index.js';
import { toolName } from '../ui/ribbonNames.js';
import { dsmDiffForm } from '../ui/toolForms.js';
import { createSourcePainter } from '../simulation/floodView.js';
import { initActiveLayerSettings } from '../settings/activeLayerSettings.js';
import { drawOrder } from '../ui/layerPanel.js';
import { resortAllRankedImagery, setDrawRankProvider } from '../data/swissImageryOrder.js';
import { initPaneArrangement } from '../ui/paneArrangement.js';
import { initRightPaneSync } from '../ui/rightPaneSync.js';
import { initMapLayout } from '../print/mapLayout.js';
import {
  claimPointer,
  isPointerFree,
  releasePointer,
} from '../data/inputOwnership.js';
import { initGeoFileImport } from '../ui/geoFileImport.js';
import { IMPORTED_LAYERS_ID } from '../import/importedLayers.js';
import { initProjectionPrompt } from '../import/projectionPrompt.js';
import { initOnlineImport, localImportRoute } from '../import/onlineImport.js';
import { initAppSettings } from '../settings/settingsController.js';
import { openLayerGroup } from '../ui/layerPanel/groupState.js';
import { initDsmDiffTool } from '../geoprocessing/dsmDiffTool.js';
import { initProfileTool } from '../geoprocessing/profileTool.js';
import { initMeasureTool } from '../geoprocessing/measureTool.js';
import { initAssetExport } from '../geoprocessing/assetExport.js';
import { initProjectTools } from '../project/projectTools.js';
import { initSwipeTool } from '../geoprocessing/swipeTool.js';
import { initAssetPick } from '../geoprocessing/assetPick.js';
import { clearSpecialFlightCaches } from '../layers/swissSpecialFlights/rasterLayer.js';
import { sharedSpecialFlightIndex } from '../layers/swissSpecialFlights/flightIndex.js';
import { initStacMonitor } from '../stacMonitor/stacMonitorTool.js';
import { initMapViewers } from './mapViewers.js';
import { loaderIntro } from './loaderIntro.js';
import { playProjectionChange } from './introProjection.js';
import { waitForStacItems } from './loaderStacCount.js';
import { sampleView } from './introSample.js';
import { startupHasSharedView } from '../camera.js';
import { createFeatureHub } from '../features/featureHub.js';
import { createGlobeRenderer } from '../features/globeRenderer.js';
import { createPerimeterPainter } from '../gisTools/stacPerimeter.js';
import { createMapOverlay } from '../features/overlay.js';
import { createFlashPainter } from '../features/flashPainter.js';
import { createPointFlashPainter } from '../features/pointFlashPainter.js';
import { openMapArea } from '../features/openMapArea.js';
import { createLabelPainter, createSelectionPainter } from '../features/painters.js';
import { initFeatureEditor } from '../features/editController.js';
import { requestExport } from '../export/exportDialog.js';
import { initContentsController } from '../features/contentsController.js';
import { initAttributeTables } from '../features/attributeController.js';
import { FEATURE_LAYERS_ID, padBox } from '../features/featureLayersLayer.js';
import { ANALYSIS_LAYER_ID } from '../gisTools/analysisLayer.js';
import { zoomToExtent } from '../ui/zoomToLayer.js';
import { viewExtent } from '../geoprocessing/assets.js';
import { builtinDescriptor } from '../ui/layerPanel/builtinDescriptor.js';
import { initViewHistory } from '../ui/viewHistory.js';
import { initAssetsInView } from '../time/assetsInView.js';
import { worldClock } from '../time/worldClock.js';
import { useWorldTimeStore } from '../ui/stores/worldTime.js';
import { setVectorsAbove } from '../layers/swissSpecialFlights/pointCloudLayer.js';
import { waitForStartView } from './startViewReady.js';
import { t } from '../i18n/index.js';
import { useWorkspaceStore } from '../ui/stores/workspace.js';
import { useDisplayStore } from '../ui/stores/display.js';
import { applicationPinia } from '../ui/vueRuntime.js';
import { initImageryBoxTool } from '../ui/imageryBoxTool.js';
import { createRecentImageryPanel } from '../ui/recentImagery.js';
import { initGevVoiceCommands } from '../voice/gevRealtime.js';
import { installViews, isEmbeddedInline } from './embed.js';
import {
  installScopeMask,
  destroyScopeMask,
  isScopeMaskEnabled,
} from '../scopeMask.js';
import { KEYHOLE_OUTER_RADIUS } from '../celestialRing.js';
import { installGlobeInViewRecovery } from './viewer.js';
import { installLayerReleaseTrim } from '../sceneCommandRelease.js';
import {
  installRenderGovernor,
  getRenderGovernorDiagnostics,
  governorRequestRender,
  holdContinuousRender,
  releaseContinuousRender,
} from '../renderGovernor.js';

/** Attach scene tools, rendering listeners and the application debug handle. */
export function createApplicationTools({
  scene,
  controls,
  data,
  loadingScreen,
  placeSearch,
  voice = {},
  startChrome,
  onSceneDirector,
  sceneDataPacks,
  drawMarkActions = [],
  signal,
  defer,
}) {
  const { viewer, tileset, mapStackController, operations } = scene;
  const { styleManager, weatherEffects, cockpitCloudEffects } = controls;
  const { dataManager } = data;
  const sceneDirector = new SceneDirector(viewer, styleManager, dataManager, {
    dataPacks: sceneDataPacks,
    isMapStackAvailable: (id) =>
      mapStackController?.isStackAvailable(id) === true,
  });
  dataManager.layers
    .get('bhote-koshi-2026')
    ?.module.attachSceneController(sceneDirector);
  defer(() => sceneDirector.destroy());
  defer(
    installGlobeInViewRecovery(viewer, {
      // The scope mask hides everything outside its keyhole.
      keyholeRadius: () => (isScopeMaskEnabled() ? KEYHOLE_OUTER_RADIUS : 0),
      // An authored scene frames its own shots, holds included.
      paused: () => sceneDirector.running,
    }),
  );
  onSceneDirector?.(sceneDirector);
  const annotations = initAnnotations({
    viewer,
    tileset,
    placeSearch,
    resolver: operations.annotationResolver,
    // Von Hand Gezeichnetes stellt features/globeRenderer.js dar (Symbology).
    drawManual: false,
  });
  // Alle Vektor-Layer (Zeichnungen, Feature-Layer, lokale Dateien,
  // Höhenlinien) für Symbology, Selection und Edit Features (features/).
  const featureHub = createFeatureHub();
  featureHub.attachBoard(annotations);
  defer(() => featureHub.destroy());
  const globeFeatures = createGlobeRenderer({ viewer, hub: featureHub });
  defer(() => globeFeatures.destroy());
  defer(() => {
    if (window.__gevAnnotations === annotations) delete window.__gevAnnotations;
    annotations.destroy();
  });
  const displayStore = useDisplayStore(applicationPinia());
  // The Display panel's controls answer through the store; returns the
  // disconnect.
  const connectDisplay = (actions) => {
    const token = displayStore.connect(actions);
    return () => displayStore.detach(token);
  };
  // UTILITIES ▸ Draw: the same whiteboard, drawn by hand. It claims the pointer
  // while a session is open, so its teardown belongs to the application
  // lifetime rather than to whoever last pressed the button. A row's fly-to
  // goes through the shell's navigation policy, as Import's does.
  // `drawMarkActions` are an application's own buttons on a drawn area's or
  // line's row (annotations/drawMarks.js); the standalone shell adds none.
  const drawTool = initDrawTool({
    viewer,
    annotations,
    navigation: styleManager,
    publish: (view) => displayStore.publishDraw(view),
    connect: connectDisplay,
    markActions: drawMarkActions,
  });
  defer(() => drawTool?.destroy());
  // Zeichnungen auch im Contents Pane unter "Temporäre Layer" (Layer
  // "Zeichnungen", annotations/drawingsLayer.js): er spiegelt das Whiteboard;
  // eine neue Form schaltet ihn ein und klappt die Gruppe auf, wie DSM-DIFF.
  const drawingsLayer =
    dataManager.layers.get(DRAWINGS_LAYER_ID)?.module ?? null;
  if (drawingsLayer?.attachBoard) {
    defer(drawingsLayer.attachBoard(annotations));
    let drawnCount = drawingsLayer.list().length;
    const offDrawings = annotations.onChange?.(() => {
      const count = drawingsLayer.list().length;
      if (
        count > drawnCount &&
        !dataManager.layers.get(DRAWINGS_LAYER_ID)?.enabled
      ) {
        void dataManager
          .setEnabled(DRAWINGS_LAYER_ID, true, { origin: 'user' })
          .catch((error) => console.warn('[Draw] layer not enabled:', error));
        openLayerGroup('group:Temporary layers');
      }
      drawnCount = count;
    });
    if (typeof offDrawings === 'function') defer(offDrawings);
  }
  // "Feature-Layer" im Contents Pane: ein neuer Layer schaltet ihn ein.
  const enableLayer = (id, group) => {
    if (dataManager.layers.get(id)?.enabled) return;
    void dataManager.setEnabled(id, true, { origin: 'user' }).catch((error) => console.warn('[Features] layer not enabled:', id, error));
    openLayerGroup(group);
  };
  const ownFeatureLayers = dataManager.layers.get(FEATURE_LAYERS_ID)?.module ?? null;
  if (ownFeatureLayers?.attachHub) defer(ownFeatureLayers.attachHub(featureHub));
  const analysisLayer = dataManager.layers.get(ANALYSIS_LAYER_ID)?.module ?? null;
  if (analysisLayer?.lineResults) featureHub.attachResults(analysisLayer);
  // WERKZEUGE ▸ Zeichnen ▸ Exportieren: Gezeichnetes als KML / Shapefile.
  const drawExport = initDrawExport({
    annotations,
    publish: (view) => displayStore.publishDrawExport(view),
    connect: connectDisplay,
    toast: (text) => styleManager?._showToast?.(text),
  });
  defer(() => drawExport?.destroy());
  // ABFRAGE ▸ Koordinaten: WGS84 / LV95 / LV03 eingeben und hinfliegen.
  const coordinateEntry = initCoordinateEntry({
    viewer,
    navigation: styleManager,
    ground: operations.surface?.groundFloor,
    markFlatMap: (point) => map2d?.mark(point),
    publish: (view) => displayStore.publishCoordinateEntry(view),
    connect: connectDisplay,
  });
  defer(() => coordinateEntry?.destroy());
  // Statusleiste: Koordinaten des Mauszeigers (WGS 84 bzw. LV95 + LN02).
  const cursorReadout = initCursorReadout({
    viewer,
    basemap: data.basemap,
    publish: (view) => displayStore.publishCursor(view),
  });
  defer(() => cursorReadout?.destroy());
  // Navigieren ▸ Projektion: 2D-Karte in LV95 (Vorgabe in der Schweiz) oder
  // einer anderen Projektion über dem Globus; der Globus ruht so lange.
  // Darstellungsreihenfolge des Contents Pane: die Rasterebenen richten sich
  // danach (oben in der Liste = darüber gezeichnet); eine Verschiebung
  // ordnet die Ebenen des Globus neu.
  setDrawRankProvider((layerId) => drawOrder.rankOf(layerId));
  resortAllRankedImagery();
  defer(
    drawOrder.subscribe(() => {
      resortAllRankedImagery();
      viewer.scene.requestRender();
    }),
  );
  // Zeichnungen, KML, Feature-Layer und Höhenlinien liegen auf einer
  // Punktwolke, wenn sie im Contents Pane weiter oben stehen, sonst darunter.
  setVectorsAbove((cloudId) => {
    const own = drawOrder.rankOf(cloudId) ?? drawOrder.rankOf(IMPORTED_LAYERS_ID) ?? 0;
    return [DRAWINGS_LAYER_ID, FEATURE_LAYERS_ID, ANALYSIS_LAYER_ID, IMPORTED_LAYERS_ID].some((id) => dataManager.layers.get(id)?.enabled && (drawOrder.rankOf(id) ?? 0) >= own);
  });
  defer(() => setVectorsAbove(null));
  defer(() => setDrawRankProvider(null));
  const map2d = initMap2d({
    viewer,
    dataManager,
    drawOrder,
    annotations,
    features: featureHub,
    basemap: data.basemap,
    publish: (view) => displayStore.publishGeo('mapProjection', view),
    publishCursor: (view) => displayStore.publishCursor(view),
    connect: connectDisplay,
  });
  defer(() => map2d?.destroy());
  // Ribbon ▸ Ansicht: vorherige/nächste Ansicht, letztes Asset, Schweiz.
  const viewHistory = initViewHistory({
    viewer,
    map2d,
    publish: (view) => displayStore.publishGeo('viewHistory', view),
    connect: connectDisplay,
    toast: (text) => styleManager?._showToast?.(text),
  });
  defer(() => viewHistory.destroy());
  // Zeitachse: gelbe Markierungen für die Assets im Kartenausschnitt.
  const assetsInView = initAssetsInView({ viewer, map2d, clock: worldClock, publish: (marks) => useWorldTimeStore(applicationPinia()).setAssets(marks) });
  const offAssetMap = watch(() => displayStore.mapProjection?.active, () => assetsInView.refresh());
  defer(() => {
    offAssetMap();
    assetsInView.destroy();
  });
  // Panes: eigene Breite und Anordnung der Register.
  const paneArrangement = initPaneArrangement({
    setPanelCollapsed: (...args) => styleManager.setPanelCollapsed(...args),
  });
  defer(() => paneArrangement.destroy());
  // Rechte Register folgen der Layerauswahl (Layout ArcGIS Pro).
  const rightPaneSync = initRightPaneSync({
    setPanelCollapsed: (...args) => styleManager.setPanelCollapsed(...args),
  });
  defer(() => rightPaneSync?.destroy());
  // Ribbon ▸ Karte erstellen: druckbares Kartenlayout aus dem aktuellen
  // Ausschnitt, als Register "Karte - TITEL".
  const mapLayout = initMapLayout({
    viewer,
    basemap: data.basemap,
    publish: (view) => displayStore.publishMapLayout(view),
    connect: connectDisplay,
  });
  defer(() => mapLayout?.destroy());
  // ANALYSE ▸ Data-Info und Koordinaten: Abfragen per Klick in die Karte; sie
  // nehmen den Zeiger wie Zeichnen und zeigen ihr Ergebnis in einem Pop-up.
  const probeTools = initMapProbeTools({
    viewer,
    dataManager,
    mapStack: mapStackController,
    publish: (view) => displayStore.publishProbe(view),
    connect: connectDisplay,
    toast: (text) => styleManager?._showToast?.(text),
  });
  defer(() => probeTools?.destroy());
  // GEOVERARBEITUNG: Messen, Höhenprofil, DSM-Differenz, Swipe; ANALYSE ▸
  // Exportieren; STAC-Monitor als eigenes Register. Jedes Werkzeug meldet
  // seinen Zustand in einen eigenen Slot des Display-Stores.
  const toast = (text) => styleManager?._showToast?.(text);
  // Ebenen mit kurzen Meldungen (z. B. DOP-8BIT: NRG bei 3-Band-DOP).
  for (const entry of dataManager.layers.values()) entry.module?.setNotifier?.(toast);
  defer(() => {
    for (const entry of dataManager.layers.values()) entry.module?.setNotifier?.(null);
  });
  const geoPublisher = (slot) => (view) => displayStore.publishGeo(slot, view);
  // Auch Polygone aus Feature-Layern und lokalen Dateien; Gezeichnetes zuletzt.
  const featureAreas = {
    ...annotations,
    list: () => [...featureHub.polygonMarks(), ...annotations.list()],
    lines: () => featureHub.lineMarks(),
    onChange(listener) {
      const offs = [annotations.onChange?.(listener), featureHub.subscribe(({ what }) => what === 'data' && listener())];
      return () => offs.forEach((off) => typeof off === 'function' && off());
    },
  };
  // Zuschneiden in den rechnenden Werkzeugen: dieselben Polygone; ein neuer Perimeter wird eine Zeichnung.
  const perimeterName = initPerimeterName({ publish: geoPublisher('perimeterName'), connect: connectDisplay });
  defer(() => perimeterName.destroy());
  const SKETCH_TYPES = { line: 'LineString', point: 'Point' };
  const clipAreas = createClipAreas({
    base: featureAreas,
    board: annotations,
    newId: featureHub.newFeatureId,
    askName: perimeterName.ask,
    sketchArea: (options) => gisTools.sketchArea(options),
    showPerimeter: (area) => perimeterPainter?.show(area),
    onSketch: (active, mode) => displayStore.publishGeo('clipSketch', active ? { type: SKETCH_TYPES[mode] ?? 'Polygon' } : null),
    toast,
  });
  const geoTools = [
    initMeasureTool({
      viewer,
      publish: geoPublisher('measure'),
      connect: connectDisplay,
      toast,
    }),
    initProfileTool({
      viewer,
      dataManager,
      publish: geoPublisher('profileTool'),
      connect: connectDisplay,
      toast,
    }),
    initDsmDiffTool({
      viewer,
      dataManager,
      map2d,
      annotations: clipAreas,
      publish: geoPublisher('dsmDiff'),
      onResult: ({ view, ...result }) => gisTools.recipes.recordDiff({ ...result, fields: dsmDiffForm(view).fields }),
      connect: connectDisplay,
    }),
    initSwipeTool({
      viewer,
      basemap: data.basemap,
      dataManager,
      map2d,
      hub: featureHub,
      publish: geoPublisher('swipe'),
      connect: connectDisplay,
    }),
    initAssetExport({
      viewer,
      dataManager,
      map2d,
      annotations: featureAreas,
      hub: featureHub,
      publish: geoPublisher('assetExport'),
      connect: connectDisplay,
    }),
    initStacMonitor({
      viewer,
      dataManager,
      darkCanvas: data.zoomDarkCanvas,
      publish: geoPublisher('stacMonitor'),
      connect: connectDisplay,
      toast,
    }),
  ];
  defer(() => {
    for (const tool of geoTools) tool?.destroy?.();
  });
  // Werkzeuge in der 2D-Karte: Zeichnen, Messen, Data-Info und Info-XYZ
  // nehmen dort ihre Punkte aus OpenLayers (map2d/map2dView.js `setTool`)
  // und rechnen wie im Globus weiter.
  const measureTool = geoTools[0];
  // Ribbon ▸ STAC-Suche, Raster- und Punktwolken-Funktionen (nach RustGIS):
  // Panels im Bereich "Werkzeuge", Ergebnisse unter "Temporäre Layer".
  let flashPainter = null;
  let pointFlashPainter = null;
  let perimeterPainter = null;
  let floodPainter = null;
  const gisTools = initGisTools({
    viewer,
    dataManager,
    annotations: clipAreas,
    featureHub,
    map2d,
    publish: (id, view) => displayStore.publishGisTool(id, view),
    publishExport: (view) => displayStore.publishGeo('exportDialog', view),
    publishBatch: (view) => displayStore.publishGeo('batch', view),
    connect: connectDisplay,
    toast,
    // STAC-Suche: Shapefile, GeoJSON und KML wie lokale Dateien.
    importFiles: (files) => localFiles?.importFiles(files),
    toolLabel: toolName,
    showPerimeter: (area) => perimeterPainter?.show(area),
    showFloodMarks: (marks) => floodPainter?.show(marks),
    flashBox: (box, options) => (box ? flashPainter?.show(box, options) : flashPainter?.cancel()),
    flashPoint: (point) => pointFlashPainter?.show(point),
    // Werkzeuge (z.B. Zonenstatistik) können eine Fläche zeichnen lassen.
    startDrawing: (shape) => {
      // Die Asset-Wahl per Klick gibt den Zeiger frei.
      displayStore.act('stopAssetPick');
      drawTool.setShape(shape);
      if (!drawTool.active) drawTool.setActive(true);
    },
  });
  defer(() => gisTools.destroy());
  // Über den Asset-Dropdowns: das Asset durch Klick in die Karte wählen.
  const assetPick = initAssetPick({
    viewer,
    dataManager,
    display: displayStore,
    index: sharedSpecialFlightIndex(),
    layerOrder: () => drawOrder.flat(),
    refresh: (tool) => gisTools.refresh(tool),
    is2d: () => Boolean(map2d?.active),
    publish: (view) => displayStore.publishGeo('assetPick', view),
    connect: connectDisplay,
    toast,
  });
  defer(() => assetPick.destroy());
  // Beschriftung, Selektion und Editieren über Globus und 2D-Karte.
  const overlay = createMapOverlay({ viewer, map2d });
  defer(() => overlay.destroy());
  // STAC-Suche: die Bounding Box des Items unter dem Zeiger, eisblau.
  flashPainter = createFlashPainter({ refresh: () => overlay.refresh() });
  overlay.addPainter(flashPainter);
  // STAC-Suche: Umriss des gezeichneten Such-Perimeters (kein Layer).
  perimeterPainter = createPerimeterPainter({ refresh: () => overlay.refresh() });
  overlay.addPainter(perimeterPainter);
  // Hochwassersimulation: Wasserquellen und Durchlässe.
  floodPainter = createSourcePainter({ refresh: () => overlay.refresh() });
  overlay.addPainter(floodPainter);
  // Messstation unter dem Zeiger im Dropdown.
  pointFlashPainter = createPointFlashPainter({ refresh: () => overlay.refresh(), openArea: (size) => openMapArea(viewer.container, size) });
  overlay.addPainter(pointFlashPainter);
  let localFiles = null;
  const featureEditor = initFeatureEditor({
    viewer,
    hub: featureHub,
    overlay,
    publish: (view) => displayStore.publishGeo('features', view),
    connect: connectDisplay,
    toast,
    ensureVisible: (layer) => {
      if (layer.kind === 'drawings') enableLayer(DRAWINGS_LAYER_ID, 'group:Temporary layers');
      else if (layer.kind === 'feature') {
        enableLayer(FEATURE_LAYERS_ID, 'group:Temporary layers');
        if (!layer.on) featureHub.setLayerVisible(layer.id, true);
      } else if (layer.kind === 'import') {
        enableLayer(IMPORTED_LAYERS_ID, 'group:Imported layers');
        if (!layer.visible) localFiles?.setVisible(layer.id, true);
      }
    },
    zoomTo: (box) => zoomToExtent(padBox(box)),
  });
  defer(() => featureEditor.destroy());
  // KML-draw und eine Editier-Sitzung lösen einander ab (Vorgabe von Lukas);
  // das Bearbeitete bleibt erhalten.
  defer(watch(() => Boolean(displayStore.draw?.active), (on) => on && featureEditor.session && displayStore.act('stopFeatureEdit', true)));
  defer(watch(() => Boolean(displayStore.features?.session), (on) => on && displayStore.draw?.active && displayStore.act('toggleDraw')));
  // Ribbon ▸ Attributtabelle: je Layer ein Register, Formulare in "Werkzeuge".
  const workspaceStore = useWorkspaceStore(applicationPinia());
  const attributeTables = initAttributeTables({
    hub: featureHub,
    editor: featureEditor,
    workspace: workspaceStore,
    publish: (view) => displayStore.publishGeo('attributes', view),
    connect: connectDisplay,
    requestExport,
  });
  defer(() => attributeTables.destroy());
  defer(watch(() => workspaceStore.active, () => attributeTables.tabChanged()));
  // Contents Pane: Register, Symbole und Menü der rechten Maustaste.
  const importedModule = () => dataManager.layers.get(IMPORTED_LAYERS_ID)?.module;
  /** Angaben für "Layer-Eigenschaften": das Ergebnis bzw. der Import selbst, sonst der Steckbrief des Layers. */
  function describeSource({ layerId, subId }) {
    const module = dataManager.layers.get(layerId)?.module;
    if (subId) return module?.factsOf?.(subId) ?? null;
    return builtinDescriptor(layerId, module);
  }
  const contentsPane = initContentsController({
    hub: featureHub,
    publish: (view) => displayStore.publishGeo('contents', view),
    connect: connectDisplay,
    choose: (id) => {
      attributeTables.setLayer(id);
      featureEditor.setLayer(id);
    },
    ensureVisible: () => enableLayer(FEATURE_LAYERS_ID, 'group:Temporary layers'),
    copyImport: (id) => importedModule()?.copyEntry?.(id) ?? null,
    describeSource,
    session: () => featureEditor.session,
    stopEdit: () => displayStore.act('stopFeatureEdit', true),
    toast,
  });
  defer(() => contentsPane.destroy());
  const offLabels = overlay.addPainter(createLabelPainter(featureHub));
  const offSelection = overlay.addPainter(createSelectionPainter(featureHub, { hidden: () => featureEditor.editedKey() }));
  const offOverlay = featureHub.subscribe(() => overlay.refresh());
  const offSurface = watch(() => displayStore.mapProjection?.active ?? displayStore.mapProjection?.id, () => featureEditor.surfaceChanged());
  defer(() => {
    offLabels();
    offSelection();
    offOverlay();
    offSurface();
  });
  // Register "Symbology": Darstellung aller eingeschalteten Layer.
  const activeLayerSettings = initActiveLayerSettings({
    viewer,
    dataManager,
    hub: featureHub,
    publish: (view) => displayStore.publishGeo('activeLayers', view),
    connect: connectDisplay,
  });
  defer(() => activeLayerSettings.destroy());
  // Ribbon ▸ Viewer ▸ Basemap: die Galerie folgt der Basemap-Wahl.
  if (data.basemap) {
    const publishGallery = (state) => displayStore.publishGeo('basemapGallery', state || data.basemap.getState?.() || null);
    const offGallery = data.basemap.subscribe?.(publishGallery) || (() => {});
    const offGalleryAct = connectDisplay({ selectBasemap: (id) => void data.basemap.select(id) });
    publishGallery();
    defer(() => {
      offGallery();
      offGalleryAct?.();
    });
  }
  if (map2d) {
    const DRAW_TYPES = { area: 'Polygon', route: 'LineString', pin: 'Point' };
    const stopMapTools = watch(
      // Einzelne Quellen: sonst begänne mit jeder Meldung eines Werkzeugs das Zeichnen neu.
      [
        () => displayStore.draw?.active,
        () => displayStore.draw?.shape,
        () => displayStore.measure?.open,
        () => displayStore.measure?.mode,
        () => displayStore.probe?.active,
        () => displayStore.gisTools?.['point-series']?.picking || displayStore.gisTools?.['flood-sim']?.picking,
        () => Boolean(displayStore.assetPick),
        () => displayStore.clipSketch?.type ?? (displayStore.gisTools?.['stac-search']?.sketching ? 'Polygon' : null),
      ],
      ([drawActive, drawShape, measureOpen, measureMode, probeActive, seriesPicking, assetPicking, areaSketching]) => {
        if (assetPicking)
          map2d.setTool({ kind: 'probe', onClick: (lonLat, anchor) => assetPick.pickLonLat(lonLat, anchor) });
        else if (seriesPicking)
          map2d.setTool({ kind: 'probe', onClick: (lonLat) => gisTools.pickAt(lonLat) });
        else if (areaSketching)
          map2d.setTool({ kind: 'perimeter', type: areaSketching, onDone: (coordinates) => gisTools.sketchLonLat(coordinates) });
        else if (drawActive)
          map2d.setTool({
            kind: 'draw',
            type: DRAW_TYPES[drawShape] || 'Polygon',
            onDone: (coordinates) => {
              for (const [lon, lat] of coordinates) drawTool?.addVertex(lon, lat, 0);
              void drawTool?.finish();
            },
          });
        else if (measureOpen)
          map2d.setTool({
            kind: 'measure',
            type: measureMode === 'polygon' ? 'Polygon' : 'LineString',
            onDone: (coordinates) => measureTool?.measureLonLat?.(coordinates),
          });
        else if (probeActive)
          map2d.setTool({ kind: 'probe', onClick: (lonLat, anchor) => probeTools?.probeAt?.(lonLat, anchor) });
        else map2d.setTool(null);
      },
      { immediate: true },
    );
    defer(stopMapTools);
  }
  // Ribbon ▸ Register ▸ Map-Viewer hinzufügen: weitere Kartenregister mit
  // eigener Kamera und Layer-Auswahl (app/mapViewers.js).
  const mapViewers = initMapViewers({
    viewer,
    dataManager,
    publish: geoPublisher('mapViewers'),
    connect: connectDisplay,
    onActivate: () => workspaceStore.activate(null),
  });
  defer(() => mapViewers?.destroy());
  // UTILITIES ▸ Import: the person's own GeoJSON/KML/KMZ/GPX files, each its
  // own data source. They live for the page session, so the application
  // lifetime removes them and the drop listeners on the viewer container.
  // Die lokalen Dateien stehen auch im Contents Pane unter "Importierte
  // Layer" (import/importedLayers.js); eine neue Datei schaltet ihn ein.
  const showToast = (text) => styleManager?._showToast?.(text);
  const geoFileImport = initGeoFileImport({
    viewer,
    navigation: styleManager,
    ground: operations.surface?.groundFloor,
    subscribeMapSource: (listener) => mapStackController?.subscribe?.(listener),
    publish: (view) => displayStore.publishGeoImport(view),
    connect: connectDisplay,
    // Lokale COG (.tif) und COPC (.laz) gehen an "Importierte Layer".
    route: localImportRoute({ dataManager, toast: showToast }),
    // Grosse Shapefiles und GeoPackages: nur, was im Kartenausschnitt liegt.
    viewBox: () => (map2d?.active ? map2d.viewExtent?.()?.wgs84 : viewExtent(viewer)?.wgs84) ?? null,
  });
  defer(() => geoFileImport?.destroy());
  // Lokale Vektordateien auch für Symbology, Selection und Edit Features.
  localFiles = geoFileImport;
  if (geoFileImport) {
    const files = { ...geoFileImport, list: () => geoFileImport.list().map((row) => ({ ...row, color: geoFileImport.colorOf(row.id) })) };
    defer(watch(() => displayStore.geoImport, () => featureHub.syncFiles(files), { immediate: true, flush: 'sync' }));
  }
  // Spiegel der lokalen Dateien: liest dieselbe Ansicht aus dem Store, die
  // auch das Import-Fenster zeigt (synchron, damit keine Meldung verloren geht).
  const importedLayers = dataManager.layers.get(IMPORTED_LAYERS_ID)?.module ?? null;
  if (importedLayers) {
    let localFileCount = 0;
    // Die Features (samt Bearbeitung) führt der Feature-Hub.
    const localFileApi = Object.assign(Object.create(geoFileImport ?? null), { describeExport: (id) => featureHub.exportDescriptor(id) });
    const stopMirror = watch(
      () => displayStore.geoImport,
      (view) => {
        const rows = view?.rows ?? [];
        importedLayers.setLocalFiles(rows, localFileApi);
        if (rows.length > localFileCount && !dataManager.layers.get(IMPORTED_LAYERS_ID)?.enabled) {
          void dataManager.setEnabled(IMPORTED_LAYERS_ID, true, { origin: 'user' }).catch(() => {});
          openLayerGroup('group:Imported layers');
        }
        localFileCount = rows.length;
      },
      { immediate: true, flush: 'sync' },
    );
    defer(stopMirror);
  }
  // DATEN ▸ Import ▸ Online: COG oder COPC über eine Adresse (Href).
  const onlineImport = initOnlineImport({
    dataManager,
    publish: (view) => displayStore.publishGeo('onlineImport', view),
    connect: connectDisplay,
    toast: showToast,
  });
  defer(() => onlineImport?.destroy());
  // Daten in einem anderen Koordinatensystem: Projektion der Karte wechseln?
  if (map2d && importedLayers) {
    const projectionPrompt = initProjectionPrompt({ map2d, imports: importedLayers, viewer, publish: geoPublisher('projectionPrompt'), connect: connectDisplay, toast: showToast });
    defer(() => projectionPrompt.destroy());
  }
  // Register "Einstellungen": Karte, Koordinaten, Daten (settings/).
  const appSettings = initAppSettings({
    viewer,
    publish: (view) => displayStore.publishGeo('appSettings', view),
    connect: connectDisplay,
    subscribeMapSource: (listener) => mapStackController?.subscribe?.(listener),
    toast: showToast,
    clearCaches: () => clearSpecialFlightCaches() + [...dataManager.layers.values()].reduce((sum, { module }) => sum + (module?.clearCache?.() ?? 0), 0),
  });
  defer(() => appSettings?.destroy());
  // Ribbon ▸ Projekt: alles in eine Datei speichern bzw. daraus herstellen.
  const projectTools = initProjectTools({
    app: {
      viewer,
      dataManager,
      shell: styleManager,
      settings: appSettings.store,
      basemap: data.basemap,
      map2d,
      mapViewers,
      clock: worldClock,
      drawOrder,
      hub: featureHub,
      annotations,
      files: geoFileImport,
      profiles: geoTools[1],
      recipes: gisTools.recipes,
      fetchImpl: (...args) => globalThis.fetch(...args),
    },
    display: displayStore,
    workspace: workspaceStore,
    publish: geoPublisher('project'),
    connect: connectDisplay,
    toast: showToast,
  });
  defer(() => projectTools.destroy());
  // DATA ▸ Recent Imagery: the box tool claims the pointer like Draw and the
  // panel lives on the right rail, so both belong to the application
  // lifetime. The tileset lets the layer drape while the globe is hidden.
  const recentImagery = dataManager.layers.get('recent-imagery')?.module;
  if (recentImagery) {
    recentImagery.attachTileset(tileset);
    const imageryBoxTool = initImageryBoxTool({
      viewer,
      onBox: (box) => recentImagery.setBox(box),
      onCancel: (reason, message, box) => {
        if (message) recentImagery.reportBoxRefusal(message, box);
      },
      onActive: (active) => recentImagery.setToolActive(active),
      // The tool takes Escape in a capture listener, so the panel's order
      // (clear a preview before cancelling the tool) is applied here.
      onEscape: () => recentImagery.clearPreview(),
    });
    // The readout mounts in its rail body through the layer panel, like the
    // weather readout.
    data.presentation.attachRecentImagery((container) =>
      createRecentImageryPanel({
        container,
        viewer,
        layer: recentImagery,
        tool: imageryBoxTool,
      }),
    );
    // The live gate's handle (scripts/qa-recent-imagery.mjs).
    const recentImageryHandle = { layer: recentImagery, tool: imageryBoxTool };
    window.__gevRecentImagery = recentImageryHandle;
    defer(() => {
      if (window.__gevRecentImagery === recentImageryHandle)
        delete window.__gevRecentImagery;
      data.presentation.attachRecentImagery(null);
      imageryBoxTool?.destroy();
    });
  }
  if (startChrome) {
    // Ladeanzeige (Tell-ASCII-Art) bis das Intro durch und die Startansicht
    // geladen ist – mit der gewählten Detailstufe und Auflösung, ohne grobes
    // Zwischenmodell. Gewartet wird auf die gezeigte Quelle: Google 3D oder,
    // wie am Aletschgletscher, den Globus von swisstopo 3D. Die Zahl der
    // ladenden Kacheln steht in der Zeile darunter (app/loaderTileCount.js).
    // Erst wenn sie ganz ausgeblendet ist, erscheint die Esri-Grundebene unter
    // SWISSIMAGE (app/startupBaseImagery.js): mitten im Ausblenden lud und
    // zeichnete der Globus sonst alle Esri-Kacheln auf einmal (gemessen in
    // Swiftshader: über 30 s blockiert).
    const loaderStatus = loadingScreen?.querySelector?.('.loader-status');
    const intro = loaderIntro();
    const sharedView = startupHasSharedView();
    defer(
      startChrome({
        loadingScreen,
        styleManager,
        dataManager,
        signal,
        // Das Intro endet als ASCII-Bild der Startansicht, in der Karte unter den Panes.
        land: (loaded) =>
          intro.land({
            loaded,
            sample: (...args) => sampleView(viewer, ...args),
            host: viewer.container,
            // Bilder je Sekunde des verdeckten Globus während des Flugs; null = wie immer.
            pace: (rate) => {
              if (!viewer.isDestroyed()) viewer.targetFrameRate = rate ?? undefined;
            },
          }),
        waitForView: () => {
          if (loaderStatus) loaderStatus.textContent = t('Loading the display data …');
          const shown = mapStackController
            ? mapStackController.getImageryHostTileset()
            : tileset;
          return waitForStartView({ viewer, tileset: shown, signal });
        },
        onHidden: (loaded) => {
          // Die Zeichen gehen in die echte Karte über; danach von selbst in die
          // LV95-Karte (nicht bei einem geteilten Blick).
          void (async () => {
            await loaded;
            // Auch die STAC-Items sollen am Schluss da sein; lange gewartet wird nicht.
            if (intro.enabled) await waitForStacItems({ signal });
            if (signal.aborted) return;
            const revealed = intro.reveal();
            if (scene.releaseBaseImagery?.())
              // Im Ruhemodus rendert Cesium nur auf Anforderung: weiter rendern,
              // bis Esri für den Blick geladen ist (höchstens eine Minute).
              void waitForStartView({ viewer, signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]) });
            await revealed;
            if (!intro.enabled || sharedView || !map2d || signal.aborted) return;
            await playProjectionChange({ viewer, map2d, signal });
          })().catch((error) => console.warn('[Start] projection change:', error));
        },
      }),
    );
  } else scene.releaseBaseImagery?.();
  // Google 3D aus dem Hintergrund (Start auf swisstopo 3D, app/scene.js):
  // dieselben Anschlüsse wie ein Google 3D beim Start.
  void scene.lateTileset?.then((late) => {
    if (!late || signal.aborted) return;
    try {
      // Wie initAnnotations: Markierungen können auf Google 3D aufsetzen.
      late.enableCollision = true;
    } catch {
      /* older tileset */
    }
    recentImagery?.attachTileset(late);
    if (window.__godsEyeView?.viewer === viewer) window.__godsEyeView.tileset = late;
  });
  // Idle render governor: flips the scene into requestRenderMode whenever
  // nothing animates per frame. Installed AFTER every module above has had
  // its chance to register pre-install holds. (perf wave 2)
  installRenderGovernor(viewer);
  // Cesium keeps a turned-off layer's draw commands (and so all its entities)
  // alive in reused per-pass arrays; trim them after each disable.
  defer(
    installLayerReleaseTrim({
      scene: viewer.scene,
      dataManager,
      requestRender: governorRequestRender,
    }),
  );

  // Install the explicit scope mask used by the DISPLAY controls.
  installScopeMask(viewer);
  defer(() => destroyScopeMask());

  // The follow camera recomputes the tracked target's dead-reckon position
  // every frame — tracking anything is a per-frame animation. (perf wave 2)
  const removeTrackingListener = viewer.trackedEntityChanged.addEventListener(
    () => {
      if (viewer.trackedEntity) holdContinuousRender('tracked-entity');
      else releaseContinuousRender('tracked-entity');
    },
  );

  // Hidden-state suspension (perf wave 2): when the window/tab is hidden,
  // stop the default render loop outright — a hidden canvas repaints for
  // nobody, and browser rAF throttling still lets throttled frames burn
  // GPU. Holder/data state is untouched, so return is seamless: restore
  // the loop, refresh the one DOM surface we gated, render a frame.
  const syncVisibilitySuspension = () => {
    // A panel's host may report it hidden while it is on screen; the panel
    // keeps drawing itself (see keepPanelRendering in embed.js).
    const hidden = document.hidden && !isEmbeddedInline();
    // Die 2D-Karte deckt den Globus zu: er bleibt dann angehalten.
    viewer.useDefaultRenderLoop = !hidden && !map2d?.active;
    cockpitCloudEffects?.setSuspended?.(hidden);
    if (!hidden) {
      data.presentation.flushVisible();
      governorRequestRender('visibility-restore');
    }
  };
  document.addEventListener('visibilitychange', syncVisibilitySuspension);
  defer(() =>
    document.removeEventListener('visibilitychange', syncVisibilitySuspension),
  );
  defer(() => {
    removeTrackingListener();
    releaseContinuousRender('tracked-entity');
  });
  // Apply the CURRENT state too — bootstrap can complete while the tab is
  // already hidden, and waiting for the next transition would leave the
  // loop burning behind a hidden tab. (perf wave 2 fix)
  syncVisibilitySuspension();

  window.__godsEyeView = {
    viewer,
    styleManager,
    tileset,
    dataManager,
    basemap: data.basemap,
    probeTools,
    sceneDirector,
    mapStackController,
    annotations,
    weatherEffects,
    cockpitCloudEffects,
    getRenderGovernorDiagnostics,
    surfaceServices: operations.surface,
    requestRender: governorRequestRender,
  };
  const debug = window.__godsEyeView;
  defer(() => {
    if (window.__godsEyeView === debug) delete window.__godsEyeView;
  });
  const voiceCommands = initGevVoiceCommands({
    ...voice,
    floorServices: operations.surface.groundFloor,
    annotationResolver: operations.annotationResolver,
    searchNavigation: operations.searchAndFlyTo,
    signal,
    placeSearch,
    viewer,
    styleManager,
    dataManager,
    sceneDirector,
    annotations,
  });
  defer(() => {
    voiceCommands.stop({ removeUi: true });
    if (window.__gevVoiceCommands === voiceCommands)
      delete window.__gevVoiceCommands;
  });
  debug.voiceCommands = voiceCommands;
  defer(
    installViews({
      shell: styleManager,
      viewer,
      dataManager,
      run: (name, args) => voiceCommands.runner(name, args, { signal }),
      signal,
    }),
  );
  // An application's own tool takes the pointer as Draw does, and its own
  // click handlers yield while a tool holds it, as the layers' do
  // (data/inputOwnership.js).
  return {
    sceneDirector,
    annotations,
    voiceCommands,
    pointer: {
      claim: claimPointer,
      release: releasePointer,
      isFree: isPointerFree,
    },
  };
}
