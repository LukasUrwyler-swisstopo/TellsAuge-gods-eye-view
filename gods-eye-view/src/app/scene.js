import { createApplicationOperations } from './operations.js';
import * as Cesium from 'cesium';
import {
  createApplicationViewer,
  installFreeLookHeightLimit,
  installTrackpadPinchZoom,
} from '../app/viewer.js';
import { registerDataCredits } from '../data/dataCredits.js';
import { configureCreditKeyboardAccess } from '../creditKeyboard.js';
import { MapStackController } from '../mapStackController.js';
import { loadPhotorealisticTileset } from '../mapStartup.js';
import { initLogoGaze } from '../logoGaze.js';
import {
  uninstallRenderGovernor,
  governorRequestRender,
} from '../renderGovernor.js';
import { describeError } from './errors.js';
import { worldClock, worldTimeFor } from '../time/worldClock.js';
import { followWorldTime } from '../time/viewerClock.js';
import { onLocaleChange, t } from '../i18n/index.js';
import {
  flyToStartCamera,
  startupCameraPose,
  startupHasSharedView,
} from '../camera.js';
import { showLoaderTileCount } from './loaderTileCount.js';
import { poseInAlps } from '../maps/alpsZone.js';
import { inSwissAutoZone } from '../maps/swissTerrainModel.js';
import { SWISS_STACK_ID } from '../maps/basemapControl.js';
import { pageWasReloaded } from '../sharelink.js';
import { holdStartupBaseImagery } from './startupBaseImagery.js';

/**
 * Nennt ein geöffneter Link (kein Neuladen) im Hash eine andere Karte als
 * swisstopo 3D (`map=`)? Dann gilt sie, auch in den Alpen.
 */
function linksOtherMap(location = globalThis.location) {
  if (pageWasReloaded()) return false;
  const params = new URLSearchParams(String(location?.hash || '').replace(/^#/, ''));
  const map = params.get('map');
  return Boolean(map) && map !== SWISS_STACK_ID;
}

/** Construct the application globe using the caller's local configuration. */
export async function createApplicationScene({
  requestServices,
  googleApiKey,
  googleTokens = null,
  cesiumToken,
  credits,
  MapController = MapStackController,
  mapOptions = {},
  loaderStatus,
  signal,
  defer,
}) {
  const operations = createApplicationOperations({
    requests: requestServices,
    signal,
  });
  defer(initLogoGaze());
  const previousKey = window.__GOOGLE_MAPS_API_KEY__;
  if (googleApiKey) {
    window.__GOOGLE_MAPS_API_KEY__ = googleApiKey;
    defer(() => {
      if (window.__GOOGLE_MAPS_API_KEY__ !== googleApiKey) return;
      if (previousKey === undefined) delete window.__GOOGLE_MAPS_API_KEY__;
      else window.__GOOGLE_MAPS_API_KEY__ = previousKey;
    });
  }
  loaderStatus.textContent = t('Configuring viewer...');
  // Provider attribution stays visible, including clean-view and recording.
  const creditContainer = document.createElement('div');
  creditContainer.id = 'cesium-credits';
  document.body.appendChild(creditContainer);
  defer(() => creditContainer.remove());
  const viewer = createApplicationViewer({
    container: 'cesiumContainer',
    creditContainer,
  });
  defer(() => {
    uninstallRenderGovernor(viewer);
    if (!viewer.isDestroyed()) viewer.destroy();
  });
  defer(installTrackpadPinchZoom(viewer));
  defer(
    followWorldTime(viewer, worldTimeFor('sky'), {
      subscribe: worldClock.subscribe,
      requestRender: () => governorRequestRender('world-time'),
    }),
  );
  defer(installFreeLookHeightLimit(viewer));
  registerDataCredits(viewer, credits);
  configureCreditKeyboardAccess(document);
  defer(onLocaleChange(() => configureCreditKeyboardAccess(document)));
  // Ohne Share-Link steht die Kamera schon jetzt auf der Startansicht
  // (Aletschgletscher): die Kacheln laden ab der ersten Anfrage für diesen
  // Blick statt für die ganze Erde.
  if (!startupHasSharedView()) flyToStartCamera(viewer);
  // Startet die Kamera über den Alpen (die Startansicht, oder ein Link bzw.
  // ein Neuladen dorthin), beginnt die Sitzung mit swisstopo 3D, wie es die
  // Alpen-Regel (maps/basemapControl.js) wählt. Der Start wartet dann nicht
  // auf Google 3D – auch nicht auf eine Drosselung (HTTP 429) –, es lädt im
  // Hintergrund und wird nachgereicht (`lateTileset`).
  const pose = startupCameraPose();
  const swissStart =
    poseInAlps(pose) &&
    inSwissAutoZone(pose.lon, pose.lat, pose.alt, false) &&
    !linksOtherMap();
  const hasGoogleRoute = Boolean(googleApiKey || googleTokens || cesiumToken);
  const loadGoogle = (onRetry) =>
    loadPhotorealisticTileset(Cesium, {
      googleApiKey,
      googleTokens,
      cesiumToken,
      signal,
      onRetry,
    });
  // Google 3D gedrosselt (HTTP 429, Minutenkontingent): warten und erneut
  // versuchen, statt die ganze Sitzung auf Esri Satellite zu bleiben.
  const logRetry = ({ attempt, delayMs, error }) =>
    console.info(
      `[Init] Google 3D Tiles rate-limited (${describeError(error)}); retry ${attempt} in ${delayMs} ms.`,
    );
  const lateLoad = swissStart && hasGoogleRoute ? loadGoogle(logRetry) : null;
  // Den nachgereichten Kachelsatz besitzt die Szene; er kann auch erst nach
  // dem Abbau eintreffen.
  let lateOwned = null;
  let disposed = false;
  defer(() => {
    disposed = true;
    if (lateOwned && !lateOwned.isDestroyed()) {
      if (!viewer.scene.primitives.remove(lateOwned)) lateOwned.destroy();
    }
  });
  let photoreal = { tileset: null, route: null, errors: [] };
  if (!swissStart) {
    loaderStatus.textContent = hasGoogleRoute
      ? t('Loading Google 3D Tiles...')
      : t('Loading the keyless globe...');
    photoreal = await loadGoogle((info) => {
      logRetry(info);
      loaderStatus.textContent = t(
        'Google 3D Tiles busy (HTTP 429). Retrying in {seconds} s...',
        { seconds: Math.round(info.delayMs / 1000) },
      );
    });
  }
  const tileset = photoreal.tileset;
  // A provider can finish after cancellation; retain ownership of its result.
  defer(() => {
    if (tileset && !tileset.isDestroyed()) {
      if (!viewer.scene.primitives.remove(tileset)) tileset.destroy();
    }
  });
  signal.throwIfAborted();
  if (tileset) {
    viewer.scene.primitives.add(tileset);
    // NOTE: Cesium World Terrain intentionally disabled — conflicts with Google 3D Tiles at high zoom.
    // Google Photorealistic 3D Tiles provide their own terrain/elevation.
    viewer.scene.globe.show = false;
    console.info(`[Init] Google 3D Tiles loaded via ${photoreal.route}.`);
  } else {
    if (photoreal.errors.length) {
      const tileError = photoreal.errors.at(-1);
      console.warn(
        '[Init] Google 3D Tiles unavailable, using the keyless globe:',
        tileError,
      );
      const tileErrorDetail = describeError(tileError);
      loaderStatus.textContent = t(
        'Google 3D Tiles unavailable ({detail}). Loading the keyless globe...',
        {
          detail: tileErrorDetail,
        },
      );
    }
    viewer.scene.globe.show = true;
  }
  // Titelfeld der Ladeanzeige: wie viele Kacheln gerade laden (schon im Intro).
  defer(
    showLoaderTileCount({
      element: loaderStatus?.parentElement?.querySelector?.('.loader-count-tiles'),
      source: tileset || viewer.scene.globe,
      name: tileset ? 'Google 3D' : swissStart ? 'swisstopo 3D' : t('Terrain'),
    }),
  );

  loaderStatus.textContent = t('Initializing systems...');

  // Start auf swisstopo 3D: die Esri-Grundebene bleibt aus, bis die
  // Startansicht geladen ist (`releaseBaseImagery`, app/tools.js).
  const baseHold = swissStart
    ? holdStartupBaseImagery({
        requestRender: () => governorRequestRender('startup-imagery'),
      })
    : null;
  defer(() => baseHold?.release());
  const initialStack = swissStart
    ? SWISS_STACK_ID
    : tileset
      ? 'photoreal'
      : 'esri-imagery';
  const mapStackController = new MapController(viewer, {
    requestRender: governorRequestRender,
    ...mapOptions,
    ...(baseHold ? { createImageryLayer: baseHold.create } : {}),
    googleTileset: tileset,
    googlePending: Boolean(lateLoad),
    cesiumToken,
    initialStack,
    // Task 5 (height-datum fix): rebroadcast stack changes as a window
    // CustomEvent so data layers (CCTV per-regime ground resolution) can
    // react without coupling MapStackController to layer modules. Fires on
    // 'switching'/'ready'/'error'; listeners derive the surface regime from
    // live scene state, so intermediate emissions are harmless.
    onChange: (state) => {
      window.dispatchEvent(
        new CustomEvent('gev:map-stack-changed', { detail: state }),
      );
    },
    onError: (message) => console.warn('[MapStack]', message),
  });
  defer(() => mapStackController.destroy());
  await mapStackController.setStack(initialStack, { silent: true });

  // Google 3D aus dem Hintergrund: verborgen in die Szene, dann wählbar.
  const lateTileset = (lateLoad ?? Promise.resolve(null))
    .then((result) => {
      const late = result?.tileset ?? null;
      if (late && (disposed || signal.aborted || viewer.isDestroyed())) {
        late.destroy();
        return null;
      }
      if (!late) {
        if (result?.errors?.length)
          console.warn(
            '[Init] Google 3D Tiles unavailable:',
            result.errors.at(-1),
          );
        if (!disposed) mapStackController.provideTileset?.('photoreal', null);
        return null;
      }
      late.show = false;
      viewer.scene.primitives.add(late);
      lateOwned = late;
      mapStackController.provideTileset?.('photoreal', late);
      console.info(
        `[Init] Google 3D Tiles loaded in the background via ${result.route}.`,
      );
      return late;
    })
    .catch((error) => {
      console.warn('[Init] Google 3D Tiles not attached:', error);
      return null;
    });

  signal.throwIfAborted();
  return {
    viewer,
    tileset,
    lateTileset,
    releaseBaseImagery: () => baseHold?.release() ?? false,
    mapStackController,
    operations,
  };
}
