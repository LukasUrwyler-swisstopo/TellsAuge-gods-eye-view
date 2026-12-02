import { catalogControlServices } from './catalog.js';
import { StyleManager } from '../ui/composition.js';
import { flyToStartCamera } from '../camera.js';
import { showStartupLoadingHint } from './startupLoadingHint.js';
import { installZoomOutGuard } from './zoomOutGuard.js';
import { initCockpitCloudEffects } from '../cockpitCloudEffects.js';
import { t } from '../i18n/index.js';
import { STARTUP_VISUAL_DEFAULTS } from './startupDefaults.js';

/**
 * Construct the existing controls and camera presentation. `initialShareCode`
 * opens a share code (the `<code>` of `/share/<code>`) at start-up, for a host
 * whose address does not carry one. `localePicker: false` removes the language
 * picker, for a host that does not initialize Core's locale.
 */
export function createApplicationControls({
  scene: { viewer, tileset = null, mapStackController, operations },
  loaderStatus,
  Controls = StyleManager,
  services,
  catalog,
  placeSearch,
  defer,
  initialShareCode = null,
  localePicker = true,
}) {
  // Initialize the style manager (post-processing, HUD, locations, share links)
  const styleManager = new Controls(viewer, {
    services: {
      ...services,
      ...operations.surface.controlServices,
      searchAndFlyTo: operations.searchAndFlyTo,
      fetchRegionalBrief: (...args) =>
        operations.requests.regional.getBrief(...args),
      ...catalogControlServices(catalog),
    },
    requestServices: operations.requests,
    mapStackController,
    placeSearch,
    // A share code to open at start-up instead of the page's address.
    initialShareCode,
    localePicker,
  });
  defer(() => styleManager.orbitController.stop());
  defer(() => styleManager.hud.destroy());
  defer(() => styleManager.dispose());
  defer(
    installZoomOutGuard(viewer, {
      subscribeCameraHandoff: (listener) =>
        styleManager.subscribeCameraHandoff?.(listener),
    }),
  );
  // The previous multi-canvas weather compositor remains disabled. Cockpit
  // clouds use a separate, capped low-resolution GPU pass that never attaches
  // Cesium fog or post-process stages and is fully stopped in map mode.
  const weatherEffects = null;
  const cockpitCloudEffects = initCockpitCloudEffects(viewer, {
    weatherService: operations.requests.weather,
  });
  defer(() => cockpitCloudEffects?.destroy());

  // Ladehinweis unter dem Ribbon, bis die Kacheln der Startansicht geladen
  // sind (bleibt nach dem Ausblenden der Ladeanzeige stehen). Er folgt der
  // gezeigten Quelle: Google 3D oder der Globus (swisstopo 3D am
  // Aletschgletscher).
  const shownTileset = mapStackController
    ? mapStackController.getImageryHostTileset?.() ?? null
    : tileset;
  const swissShown = mapStackController?.getActiveId?.() === 'swisstopo';
  defer(
    showStartupLoadingHint({
      viewer,
      tileset: shownTileset,
      name: shownTileset ? 'Google 3D' : swissShown ? 'swisstopo 3D' : undefined,
      show: (label, options) => styleManager._showGlobalStatusNotice?.(label, options),
      clear: (label) => styleManager._clearGlobalStatusNotice?.(label),
    }),
  );

  // Ohne Share-Link: Startansicht (Aletschgletscher), ohne Anflug; die Szene
  // hat sie meist schon gesetzt (app/scene.js).
  if (!styleManager.hasShareState) {
    // Ohne Share-Link: lokale Startvorgaben (ArcGIS-Pro-Layout usw.).
    Promise.resolve()
      .then(() => styleManager.applyStartupDefaults(STARTUP_VISUAL_DEFAULTS))
      .catch((error) =>
        console.warn('[Startup] Startvorgaben nicht anwendbar:', error),
      );
    loaderStatus.textContent = t('Flying to the Aletsch Glacier...');
    defer(flyToStartCamera(viewer));
  } else {
    loaderStatus.textContent = t('Restoring shared view...');
  }

  return { styleManager, weatherEffects, cockpitCloudEffects };
}
