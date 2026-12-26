import { LayerLifecycle } from '../data/lifecycle.js';
import { LayerPresentation } from './layerPresentation.js';
import { createCyberSonarScene } from '../cyberSonarScene.js';
import { panelAwareVisibility } from './embed.js';
import { createBasemapControl } from '../maps/basemapControl.js';
import { createZoomDarkCanvas } from './basemapAutomation.js';
/** Register the application layer catalog before allowing state restoration. */
export function createApplicationData({
  scene: { viewer, tileset, lateTileset = null, mapStackController },
  controls: { styleManager },
  catalog,
  allowQaRegistration,
  onData,
  defer,
}) {
  // Initialize data layer manager
  const dataManager = new LayerLifecycle(viewer, {
    allowQaRegistration,
    // A panel's host may report it hidden while it is on screen; its layers
    // keep polling (see keepPanelRendering in embed.js).
    visibilityTarget: panelAwareVisibility(document),
    getSourceAvailability: catalog?.getSourceAvailability,
  });
  defer(async () => {
    await dataManager.destroyAll();
    if (dataManager.layers.size)
      throw new Error(
        `Data layers could not be destroyed: ${[...dataManager.layers.keys()].join(', ')}`,
      );
  });
  // Basemap-Auswahl und Dark Canvas für das Contents Pane.
  const basemap = mapStackController
    ? createBasemapControl({
        viewer,
        tileset,
        controller: mapStackController,
        select: (id) =>
          typeof styleManager?.setMapStack === 'function'
            ? styleManager.setMapStack(id)
            : mapStackController.setStack(id),
      })
    : null;
  defer(() => basemap?.destroy());
  // Google 3D aus dem Hintergrund (Start auf swisstopo 3D): Dark Canvas auch dort.
  void lateTileset?.then((late) => late && basemap?.attachTileset(late));
  // Dark Canvas nur über "Zoom to Asset" im STAC-Register, nicht über das
  // Contents Pane (basemapAutomation.js).
  const zoomDarkCanvas = createZoomDarkCanvas({ dataManager, basemap });
  defer(() => zoomDarkCanvas.destroy());
  const presentation = new LayerPresentation(dataManager, {
    weatherClock: catalog?.weatherClock,
    basemap,
  });
  defer(() => presentation.destroy());
  onData?.(dataManager);
  if (!catalog?.layers || !catalog?.metadata)
    throw new TypeError('An application layer catalog is required');
  for (const layer of catalog.layers) dataManager.register(layer);
  for (const layer of catalog.layers) layer.attachDataManager?.(dataManager);
  for (const layer of catalog.layers)
    layer.attachMapStackController?.(mapStackController);
  // Restoration starts only after the caller's complete registry is sealed.
  dataManager.finalizeRegistrations(catalog.metadata);
  if (allowQaRegistration) {
    window.__gevQaRegisterLayer = (targetManager, layerModule) => {
      if (targetManager !== dataManager)
        throw new Error('QA layer manager mismatch');
      return dataManager.registerForQa(layerModule);
    };
    window.__gevQaUnregisterLayer = (targetManager, layerId) => {
      if (targetManager !== dataManager)
        throw new Error('QA layer manager mismatch');
      return dataManager.unregisterForQa(layerId);
    };
    const register = window.__gevQaRegisterLayer;
    const unregister = window.__gevQaUnregisterLayer;
    defer(() => {
      if (window.__gevQaRegisterLayer === register)
        delete window.__gevQaRegisterLayer;
      if (window.__gevQaUnregisterLayer === unregister)
        delete window.__gevQaUnregisterLayer;
    });
  }
  presentation.mount(document.getElementById('data-toggles'));
  styleManager.attachDataManager(dataManager);
  defer(createCyberSonarScene(viewer, dataManager));

  return { dataManager, catalog, presentation, basemap, zoomDarkCanvas };
}
