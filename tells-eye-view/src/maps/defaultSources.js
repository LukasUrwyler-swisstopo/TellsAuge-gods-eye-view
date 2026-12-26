import { MAP_STACKS } from './catalog.js';
import { photorealUnavailableReason } from './availability.js';
import { keySetupRequirementEnvVars } from '../keySetupCore.mjs';
import { t } from '../i18n/index.js';
import {
  createOsmImagery,
  createEsriImagery,
  createIonImagery,
  createXyzImagery,
  ESRI_ATTRIBUTION_HTML,
} from './imagery.js';
import { createWorldTerrain, createKeylessTerrain } from './terrain.js';
import { createSwissTerrain, SWISS_TERRAIN_CREDIT_HTML } from './swissTerrain.js';

/**
 * Select sources and setup guidance without putting provider branches in the controller.
 * `googlePending`: Google 3D lädt noch im Hintergrund (Start auf swisstopo 3D,
 * app/scene.js) und wird mit `provideTileset` nachgereicht; bis dahin ist es
 * nicht wählbar und sagt das.
 */
export function createDefaultMapSources({
  googleTileset = null,
  googlePending = false,
  cesiumToken = '',
  googleApiKey = '',
} = {}) {
  const ionToken = String(cesiumToken || '').trim();
  const hasIon = Boolean(ionToken);
  const hasGoogle = Boolean(String(googleApiKey || '').trim());
  const terrain = {
    id: hasIon ? 'world' : 'keyless',
    create: hasIon
      ? (request) => createWorldTerrain(ionToken, request)
      : createKeylessTerrain,
  };
  // swisstopo-Gelände in der Schweiz, das Weltgelände der App überall sonst.
  const swissTerrain = {
    id: 'swisstopo',
    create: (request) =>
      createSwissTerrain({ ...request, createWorld: terrain.create }),
  };
  return {
    defaultId: googleTileset ? 'photoreal' : 'esri-imagery',
    unknownId: 'photoreal',
    recoveryId: googleTileset || googlePending ? 'photoreal' : null,
    state: { hasCesiumIonToken: hasIon },
    sources: MAP_STACKS.map((descriptor) => {
      const common = {
        descriptor,
        available: !descriptor.requiresIon || hasIon,
        // Read when shown, so it follows the locale.
        unavailableReason: descriptor.requiresIon
          ? () =>
              t('Needs {envVars} — add it in Provider Settings', {
                envVars: keySetupRequirementEnvVars('cesium-ion'),
              })
          : null,
      };
      if (descriptor.kind === 'photoreal') {
        const source = {
          ...common,
          available: Boolean(googleTileset),
          pending: Boolean(googlePending) && !googleTileset,
          tileset: googleTileset,
        };
        source.unavailableReason = () =>
          source.pending
            ? t('Google 3D is loading in the background …')
            : photorealUnavailableReason(hasIon || hasGoogle);
        return source;
      }
      const imagery =
        descriptor.kind === 'ion'
          ? () => createIonImagery(descriptor.style, ionToken)
          : descriptor.kind === 'xyz'
            ? () => createXyzImagery(descriptor)
            : descriptor.id === 'osm'
              ? createOsmImagery
              : createEsriImagery;
      if (descriptor.kind === 'swisstopo')
        return {
          ...common,
          imagery: createEsriImagery,
          terrain: swissTerrain,
          credit: `${ESRI_ATTRIBUTION_HTML} · ${SWISS_TERRAIN_CREDIT_HTML}`,
          constructionFallback: {
            id: 'osm',
            message: 'Esri Satellite is unavailable; using OSM',
          },
        };
      return {
        ...common,
        imagery,
        terrain,
        ...(descriptor.kind === 'xyz' ? { credit: descriptor.credit } : {}),
        ...(descriptor.id === 'esri-imagery'
          ? {
              credit: ESRI_ATTRIBUTION_HTML,
              constructionFallback: {
                id: 'osm',
                message: 'Esri Satellite is unavailable; using OSM',
              },
              tileFailureFallback: {
                id: 'osm',
                threshold: 2,
                message: 'Esri Satellite tile requests failed; using OSM',
              },
            }
          : {}),
      };
    }),
  };
}
