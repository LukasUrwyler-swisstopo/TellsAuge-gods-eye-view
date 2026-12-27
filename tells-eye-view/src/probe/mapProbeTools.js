import { LAS_CLASSES } from '../gisTools/pointCloudTools.js';
import { drawRankOf } from '../data/swissImageryOrder.js';
import * as Cesium from 'cesium';
import { onLocaleChange, t, translateKnown } from '../i18n/index.js';
import {
  claimPointer,
  pointerOwner,
  releasePointer,
} from '../data/inputOwnership.js';
import { pointerOwnerName } from '../data/pointerOwnerNames.js';
import { isPickedWorldPosition, isSurfacePick } from '../data/scenePick.js';
import { findPickOwner, resolvePickId } from '../data/pickRegistry.js';
import {
  cctvCredit,
  layerOfEntityId,
  layerSources,
  objectLinks,
  basemapSources,
  plainProperties,
  propertyRows,
} from './layerSources.js';
import { ln02ToEllipsoidalOffset } from '../data/lv95.js';
import { describeBasemap, googleTileFacts } from './basemapInfo.js';
import { findRecord, recordName, recordRows } from './recordRows.js';
import {
  coordinateSections,
  describePoint,
  formatDegrees,
  formatMetres,
} from './probeModel.js';

/**
 * @file Abfrage-Werkzeuge der Karte: "Koordinaten" und "Data-Info".
 *
 * Beide funktionieren gleich: Das Werkzeug nimmt den Zeiger (wie Zeichnen,
 * siehe `data/inputOwnership.js`), ein Klick in die Karte bestimmt den Punkt
 * und das Ergebnis erscheint in einem Pop-up. Esc oder ein zweiter Klick auf
 * den Knopf beendet das Werkzeug.
 *
 * - Koordinaten: Lage und Höhe des angeklickten Punkts in WGS 84 und, im
 *   Perimeter der Schweiz, in CH1903+ / LV95 mit LN02.
 * - Data-Info: beschreibt alle Objekte unter dem Klick (`describePick` des
 *   Layers, sonst sein Datensatz aus `getAnalystRecords`, sonst die
 *   Attribute des Entity), fragt jede eingeschaltete Ebene, die
 *   `describeAt(point)` anbietet, was sie an diesem Punkt zeigt (Quelle,
 *   Datenstand, Verweise), und beschreibt die Basemap an der Stelle
 *   (probe/basemapInfo.js). So lässt sich z.B. aus dem Jahresmosaik der
 *   Spezialbefliegungen die eine Befliegung herausgreifen, die unter dem
 *   Klick liegt. Liegen mehrere Objekte oder Assets unter dem Klick, sind
 *   alle Abschnitte zugeklappt; ein einzelner ist offen, ohne Treffer die
 *   Basemap.
 * @module probe/mapProbeTools
 */

export const PROBE_TOOLS = Object.freeze(['data-info', 'coordinates']);
const HEIGHT_SERVICE = 'https://api3.geo.admin.ch/rest/services/height';
const REFINE_TIMEOUT_MS = 6000;
/** Höchstzahl Treffer unter dem Klick (drillPick) und beschriebener Objekte. */
const MAX_PICKS = 16;
const MAX_OBJECTS = 12;
/** So viele Datensätze darf ein Layer für die Suche eines Objekts liefern. */
const RECORD_LIMIT = 1_000_000;
/**
 * Tiefer liegt nichts, was die Karte zeigt (Totes Meer −430 m). Ein Wert aus
 * dem Tiefenpuffer darunter ist ein Lesefehler, z.B. bei einem Klick
 * während die Kamera fliegt.
 */
const LOWEST_PLAUSIBLE_HEIGHT_M = -1000;
const plausible = (position) =>
  isPickedWorldPosition(position) &&
  Cesium.Cartographic.fromCartesian(position)?.height >= LOWEST_PLAUSIBLE_HEIGHT_M;


const withTimeout = (promise, ms) =>
  Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve(null), ms)),
  ]);

/**
 * @param {object} options
 * @param {object} options.viewer Cesium-Viewer.
 * @param {object} options.dataManager Layer-Verwaltung (`layers`, `isEnabled`).
 * @param {object} [options.mapStack] Kartensteuerung (aktive Basemap).
 * @param {(view: object) => void} options.publish Zustand für die Oberfläche.
 * @param {(actions: object) => () => void} options.connect Aktionen anmelden.
 * @param {(text: string) => void} [options.toast] Kurzer Hinweis am Bildschirm.
 */
export function initMapProbeTools({
  viewer,
  dataManager,
  mapStack = null,
  publish,
  connect,
  toast = () => {},
  fetchImpl = (...args) => globalThis.fetch(...args),
}) {
  let destroyed = false;
  /** Das aktive Werkzeug ('data-info' | 'coordinates') oder null. */
  let active = null;
  let lease = null;
  let handler = null;
  let savedSingleClick = null;
  let markers = null;
  /** Das gezeigte Pop-up, oder null. */
  let popup = null;
  /** Zählt Klicks: ein spätes Ergebnis eines früheren Klicks wird verworfen. */
  let generation = 0;

  const present = () => {
    if (destroyed) return;
    publish({ active, popup });
  };

  // ── Punkt unter dem Mauszeiger ───────────────────────────────────────────
  /**
   * Was der Klick trifft: die Darstellung am Mauszeiger (Tiefenpuffer) bzw.
   *  auf dem Globus der Schnitt mit dem Gelände. Punktwolken fragt
   *  `probeCoordinates` danach in ihren vollständigen Daten ab. `surface` sagt, ob dort die Basemap liegt
   *    (Gelände, Google-Kacheln) oder ein anderes Objekt (Flugzeug, Symbol).
   * @returns {{position: object, ray: object, surface?: boolean,
   *   estimated?: boolean}|null}
   */
  function locate(screen) {
    const { scene, camera } = viewer;
    let depthHit = null;
    if (scene.pickPositionSupported) {
      try {
        depthHit = scene.pickPosition(screen);
      } catch {
        depthHit = null;
      }
      if (!plausible(depthHit)) depthHit = null;
    }
    let terrainHit = null;
    const ray = camera.getPickRay(screen);
    if (scene.globe?.show === true && ray) {
      try {
        terrainHit = scene.globe.pick(ray, scene) || null;
      } catch {
        terrainHit = null;
      }
      if (!plausible(terrainHit)) terrainHit = null;
    }
    // Was die Darstellung zeigt: der Globus schreibt seine Tiefe nicht für
    // andere Objekte, darum entscheidet der kleinere Abstand.
    let shown = depthHit || terrainHit;
    if (depthHit && terrainHit) {
      const toDepth = Cesium.Cartesian3.distance(camera.positionWC, depthHit);
      const toTerrain = Cesium.Cartesian3.distance(camera.positionWC, terrainHit);
      shown = toDepth < toTerrain - 0.5 ? depthHit : terrainHit;
    }
    // Liegt am Mauszeiger die Basemap oder ein Objekt? (Die eigene Markierung
    // des letzten Klicks zählt nicht.)
    let surface = true;
    try {
      if (markers) markers.show = false;
      surface = isSurfacePick(scene.pick(screen));
    } catch {
      surface = true;
    } finally {
      if (markers) markers.show = true;
    }
    if (shown) return { position: shown, ray, surface };
    // Nichts Gerendertes getroffen (Kacheln noch nicht geladen): der Schnitt
    // mit dem Ellipsoid gibt die Lage, die Höhe liefert die Basemap.
    const fallback = camera.pickEllipsoid(screen) || null;
    return fallback
      ? { position: fallback, ray, surface: true, estimated: true }
      : null;
  }

  /**
   * Info-XYZ auf Punktwolken: in jeder eingeschalteten Punktwolken-Ebene den
   * Punkt aus den vollständigen Daten suchen, der dem Klickstrahl am nächsten
   * liegt; hinter dem Sichtbaren Liegendes zählt nicht.
   */
  async function queryPointClouds(hit) {
    const { scene, camera } = viewer;
    const fovy = camera.frustum?.fovy ?? camera.frustum?.fov;
    const height = scene.drawingBufferHeight || scene.canvas?.height;
    if (!hit.ray || !Number.isFinite(fovy) || !height) return null;
    const layers = [...dataManager.layers]
      .filter(
        ([id, entry]) =>
          typeof entry?.module?.queryNearestPoint === 'function' &&
          dataManager.isEnabled(id),
      )
      .map(([, entry]) => entry.module);
    if (!layers.length) return null;
    const bound = hit.estimated
      ? Infinity
      : Cesium.Cartesian3.distance(hit.ray.origin, hit.position);
    const maxDistance = Number.isFinite(bound)
      ? bound + Math.max(1, bound * 0.003)
      : Infinity;
    let best = null;
    for (const module of layers) {
      try {
        const found = await module.queryNearestPoint({
          ray: hit.ray,
          pixelAngle: fovy / height,
          maxDistance,
        });
        if (found && (!best || found.across < best.across)) best = found;
      } catch (error) {
        console.warn('[Probe] point cloud query failed:', error);
      }
    }
    return best;
  }

  /**
   * Den Klick auf die Basemap mit ihrer feinsten Stufe neu bestimmen: Was
   * gerade angezeigt wird, kann eine grobe, noch nicht verfeinerte Kachel
   * sein, deren Fläche Dutzende bis Hunderte Meter neben der wahren liegt.
   *  - Google 3D: Schnitt des Klickstrahls mit den feinsten Kacheln.
   *  - Globus: Höhe des Geländes in seiner feinsten Stufe an der Lage (der
   *    Schnitt mit dem Gelände liefert die Lage bereits genau genug).
   * @returns {Promise<object|null>} Lage (ECEF), oder null ohne Ergebnis.
   */
  async function refineSurface(hit) {
    const { scene } = viewer;
    try {
      if (scene.globe?.show === true) {
        const provider = viewer.terrainProvider;
        if (!provider?.availability) return null;
        const carto = Cesium.Cartographic.fromCartesian(hit.position);
        const sampled = await withTimeout(
          Cesium.sampleTerrainMostDetailed(provider, [
            new Cesium.Cartographic(carto.longitude, carto.latitude),
          ]),
          REFINE_TIMEOUT_MS,
        );
        const height = sampled?.[0]?.height;
        return Number.isFinite(height)
          ? Cesium.Cartesian3.fromRadians(carto.longitude, carto.latitude, height)
          : null;
      }
      if (typeof scene.pickFromRayMostDetailed !== 'function' || !hit.ray)
        return null;
      const result = await withTimeout(
        scene.pickFromRayMostDetailed(hit.ray, markers ? [markers] : []),
        REFINE_TIMEOUT_MS,
      );
      return plausible(result?.position) ? result.position : null;
    } catch {
      return null;
    }
  }

  /** swissALTI3D-Höhe (LN02) aus dem Höhendienst von swisstopo. */
  async function terrainService(east, north) {
    try {
      const response = await fetchImpl(
        `${HEIGHT_SERVICE}?easting=${east.toFixed(2)}&northing=${north.toFixed(2)}&sr=2056`,
        { signal: AbortSignal.timeout(REFINE_TIMEOUT_MS) },
      );
      if (!response.ok) return null;
      const height = Number((await response.json()).height);
      return Number.isFinite(height) ? height : null;
    } catch {
      return null;
    }
  }

  function basemapSource() {
    const id = mapStack?.getActiveId?.() || '';
    const label = mapStack?.getActiveStack?.()?.label || id;
    return { id, label, source: basemapSources(id).text || label };
  }

  function showMarker(position) {
    markers ||= viewer.scene.primitives.add(
      new Cesium.PointPrimitiveCollection(),
    );
    markers.removeAll();
    markers.add({
      position,
      pixelSize: 9,
      color: Cesium.Color.fromCssColorString('#ff8a1e'),
      outlineColor: Cesium.Color.WHITE,
      outlineWidth: 2,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    });
    viewer.scene.requestRender?.();
  }
  function clearMarker() {
    markers?.removeAll();
    viewer.scene?.requestRender?.();
  }

  function anchorOf(screen) {
    const rect = viewer.scene.canvas.getBoundingClientRect();
    return { x: rect.left + screen.x, y: rect.top + screen.y };
  }

  /**
   * Sektionen eingeschalteter Ebenen für Info-XYZ (`probeSection(point)`):
   * die Werte der Rasterzelle (DSM-Höhe, Grauwert der Schummerung, Bänder
   * eines Imports, Δh von DSM-DIFF …); sie stehen zuoberst im Pop-up.
   * Sofort verfügbare gleich, gelesene (Promise) sobald da (`onLate`).
   */
  let layerCache = { key: '', sections: [] };
  /** Abschnitte nach der Darstellungsreihenfolge: oberster Layer zuerst (stabil). */
  const byDrawOrder = (found) =>
    found
      .map((item, index) => ({ ...item, index, draw: drawRankOf(item.id) }))
      .sort((a, b) => (b.draw ?? -Infinity) - (a.draw ?? -Infinity) || a.index - b.index)
      .flatMap((item) => (Array.isArray(item.section) ? item.section : [item.section]))
      .filter(Boolean);
  function layerSections(swiss, onLate) {
    if (!swiss) return [];
    const key = `${swiss.east.toFixed(3)}|${swiss.north.toFixed(3)}`;
    if (layerCache.key === key) return layerCache.sections;
    const ready = [];
    const pending = [];
    for (const [id, entry] of dataManager?.layers || []) {
      const module = entry?.module;
      if (typeof module?.probeSection !== 'function' || !dataManager.isEnabled(id)) continue;
      try {
        const result = module.probeSection({ east: swiss.east, north: swiss.north });
        if (result && typeof result.then === 'function')
          pending.push(
            result
              .then((section) => ({ id, section }))
              .catch((error) => {
                console.warn(`[Probe:${id}] probeSection failed:`, error);
                return null;
              }),
          );
        else if (result) ready.push({ id, section: result });
      } catch (error) {
        console.warn(`[Probe:${id}] probeSection failed:`, error);
      }
    }
    layerCache = { key, sections: byDrawOrder(ready) };
    if (pending.length) {
      const token = generation;
      void Promise.all(pending).then((list) => {
        if (layerCache.key !== key || token !== generation || destroyed) return;
        layerCache = { key, sections: byDrawOrder([...ready, ...list.filter(Boolean)]) };
        onLate?.();
      });
    }
    return layerCache.sections;
  }

  /** Punkt aus einer Datei in LV95/LN02 (sonst ein Import in einem anderen System). */
  const isSwiss = (original) => (original?.epsg ?? 2056) === 2056;

  /** Der Punkt der Punktwolke mit seinen Attributen (Klasse, Intensität …). */
  function pointSection(original, attributes) {
    if (!original) return null;
    const swiss = isSwiss(original);
    const rows = [
      { label: 'E / N', value: `${formatMetres(original.east, 3)} / ${formatMetres(original.north, 3)}`, crs: `EPSG:${original.epsg ?? 2056}` },
      { label: 'Z', value: `${formatMetres(original.height, 3)}${swiss ? ' (LN02)' : original.heights ? ` (${original.heights})` : ''}`, crs: swiss ? 'EPSG:5728' : '' },
    ];
    if (attributes) {
      if (Number.isFinite(attributes.classification)) {
        const name = LAS_CLASSES[attributes.classification];
        rows.push({ label: t('Class'), value: `${attributes.classification} · ${name ? t(name) : t('other')}` });
      }
      if (Number.isFinite(attributes.intensity)) rows.push({ label: t('Intensity'), value: String(attributes.intensity) });
      if (Number.isFinite(attributes.returnNumber) && attributes.numberOfReturns)
        rows.push({ label: t('Return'), value: `${attributes.returnNumber} ${t('of')} ${attributes.numberOfReturns}` });
      if (Array.isArray(attributes.rgb)) rows.push({ label: 'RGB', value: attributes.rgb.join(' / ') });
    }
    return { title: t('Point of the point cloud'), accent: true, rows, copy: `${original.east.toFixed(3)} ${original.north.toFixed(3)} ${original.height.toFixed(3)}` };
  }

  const positionLine = (point) =>
    point.swiss
      ? `LV95 ${formatMetres(point.swiss.east, 1)} / ${formatMetres(point.swiss.north, 1)}`
      : `${formatDegrees(point.lon)} / ${formatDegrees(point.lat)}`;

  // ── Koordinaten ──────────────────────────────────────────────────────────
  async function probeCoordinates(hit, anchor, token) {
    let carto = Cesium.Cartographic.fromCartesian(hit.position);
    let lon = Cesium.Math.toDegrees(carto.longitude);
    let lat = Cesium.Math.toDegrees(carto.latitude);
    const basemap = basemapSource();
    // Name der Basemap-Oberfläche, wie sie in den Zeilen erscheint.
    const surfaceName =
      {
        photoreal: 'Google 3D',
        swisstopo: t('swisstopo terrain'),
      }[basemap.id] || t('World terrain');
    let lastBuild = null;
    // Gelesene Zellwerte kommen nach: das Pop-up mit denselben Angaben neu.
    const rebuild = () => {
      if (!lastBuild || token !== generation || destroyed) return;
      popup = build(...lastBuild);
      present();
    };
    const build = (height, view) => {
      lastBuild = [height, view];
      const point = describePoint({ lon, lat, height });
      // Punktwolke: E, N und Z so, wie sie in der Datei stehen.
      if (view.original && isSwiss(view.original) && point.swiss)
        point.swiss = {
          ...point.swiss,
          east: view.original.east,
          north: view.original.north,
          ln02: view.original.height,
          offset: ln02ToEllipsoidalOffset(
            view.original.east,
            view.original.north,
            view.original.height,
          ),
        };
      return {
        tool: 'coordinates',
        title: t('Info XYZ'),
        subtitle: positionLine(point),
        anchor,
        busy: view.busy === true,
        sections: [
          ...[pointSection(view.original, view.attributes)].filter(Boolean),
          ...layerSections(point.swiss, rebuild),
          ...coordinateSections(point, {
            t,
            target: view.target,
            targetHint: view.targetHint,
            heightSource: view.heightSource,
            terrainLn02: view.terrainLn02 ?? null,
            original: Boolean(view.original) && isSwiss(view.original),
          }),
        ],
      };
    };
    let first = describePoint({ lon, lat, height: carto.height });
    // Punktwolken: der nächste Punkt aus den vollständigen Daten der Datei.
    popup = build(carto.height, {
      busy: true,
      target: surfaceName,
      heightSource: t('Reading the point cloud near the click…'),
    });
    present();
    const point = await queryPointClouds(hit);
    if (token !== generation || destroyed) return;
    if (point) {
      showMarker(point.position);
      carto = Cesium.Cartographic.fromCartesian(point.position);
      lon = Cesium.Math.toDegrees(carto.longitude);
      lat = Cesium.Math.toDegrees(carto.latitude);
      const view = {
        target: 'PointCloud',
        targetHint: t('{group} · {flight} · {distance} m from the click ray', {
          group: point.group,
          flight: point.flightId,
          distance: point.across.toFixed(2),
        }),
        original: point.original,
        attributes: point.attributes,
        heightSource: t(
          'Point {index} of the point cloud {flight} (node {node}): the point nearest to the click in the complete, unthinned data of the file ({nodes} nodes read near the click ray). E, N and Z are the values stored in the file.',
          {
            index: point.index,
            flight: point.flightId,
            node: point.node,
            nodes: point.nodesRead,
          },
        ),
      };
      const terrainLn02 = isSwiss(point.original) ? await terrainService(point.original.east, point.original.north) : null;
      if (token !== generation || destroyed) return;
      popup = build(carto.height, { ...view, terrainLn02 });
      present();
      return;
    }

    const onSurface = hit.surface !== false;
    popup = build(carto.height, {
      busy: true,
      target: onSurface ? surfaceName : t('Object'),
      heightSource: basemap.source,
    });
    present();
    let view;
    if (onSurface) {
      // Die Basemap: Lage und Höhe aus ihrer feinsten Stufe.
      const refined = await refineSurface(hit);
      if (token !== generation || destroyed) return;
      if (refined) {
        carto = Cesium.Cartographic.fromCartesian(refined);
        lon = Cesium.Math.toDegrees(carto.longitude);
        lat = Cesium.Math.toDegrees(carto.latitude);
        first = describePoint({ lon, lat, height: carto.height });
        showMarker(refined);
      }
      view = {
        target: surfaceName,
        heightSource: refined
          ? t(
              'The click hit the basemap surface ({source}), determined in its finest level of detail. Its height in the 3D scene (ellipsoidal) is converted back to LN02.',
              { source: basemap.source },
            )
          : t(
              'Height from the rendered 3D scene (ellipsoidal), converted back to LN02; the finest level of detail was not available. Basemap: {source}.',
              { source: basemap.source },
            ),
      };
    } else {
      view = {
        target: t('Object'),
        targetHint: t('above or below the basemap'),
        heightSource: t(
          'The click hit an object above or below the basemap, not a point of a loaded point cloud. Its height comes from the rendered 3D scene (ellipsoidal) and is converted back to LN02. Basemap: {source}.',
          { source: basemap.source },
        ),
      };
    }
    // In der Schweiz das amtliche Gelände an dieser Lage.
    const terrainLn02 = first.swiss
      ? await terrainService(first.swiss.east, first.swiss.north)
      : null;
    if (token !== generation || destroyed) return;
    popup = build(carto.height, { ...view, terrainLn02 });
    present();
  }

  // ── Data-Info ────────────────────────────────────────────────────────────
  /** Name eines Layers, wie das Contents Pane ihn zeigt (übersetzt). */
  const layerName = (layerId) => {
    const name = dataManager.layers.get(layerId)?.module?.name;
    return name ? t(name) : layerId || t('Object');
  };

  /**
   * Quellen eines Layers als Abschnitts-Teile (Text + Links). Bringt das
   * Objekt eigene Datenlinks mit (z.B. die GBFS-Feeds seiner Stadt), fallen
   * die Links des ganzen Layers weg: sie gehören zu anderen Anbietern. Mit
   * `ownText` gilt das auch für den Quellentext (Objekt statt Sammelangabe).
   */
  function sourceParts(layerId, extra = null) {
    const { texts, links } = layerSources(layerId);
    const own = extra?.links || [];
    const ownOnly = Boolean(extra?.ownOnly && own.length);
    const layerTexts = ownOnly && extra?.ownText ? [] : texts;
    const allTexts = extra?.text ? [extra.text, ...layerTexts] : layerTexts;
    const seen = new Set();
    const allLinks = [...own, ...(ownOnly ? [] : links)].filter((link) => {
      if (seen.has(link.href)) return false;
      seen.add(link.href);
      return true;
    });
    return { note: allTexts.join(' · '), links: allLinks };
  }

  /** Datensatz eines Objekts aus `getAnalystRecords` (Layer ohne describePick). */
  function analystRecord(module, pickId) {
    if (!pickId || typeof module?.getAnalystRecords !== 'function') return null;
    try {
      return findRecord(module.getAnalystRecords(RECORD_LIMIT), pickId);
    } catch (error) {
      console.warn('[Probe] getAnalystRecords failed:', error);
      return null;
    }
  }

  /** Name der Datenquelle eines Entity ohne Layer (z.B. importierte Datei). */
  const dataSourceName = (entity) => {
    const name = entity?.entityCollection?.owner?.name;
    return typeof name === 'string' && name.trim() && name !== 'default' ? name.trim() : '';
  };

  /**
   * Die angeklickten Objekte (vorderstes zuerst): ihr Layer, ihre Angaben
   * und Links auf ihre Daten und Quellen; dazu die Kachel der Google-3D-
   * Basemap unter dem Klick (für den Abschnitt "Basemap").
   * @returns {{sections: object[], tile: object|null}}
   */
  function describePicks(screen) {
    const { scene } = viewer;
    let hits = [];
    try {
      if (markers) markers.show = false;
      hits = scene.drillPick?.(screen, MAX_PICKS) || [];
    } catch {
      hits = [];
    } finally {
      if (markers) markers.show = true;
    }
    const host = mapStack?.getImageryHostTileset?.() || null;
    const sections = [];
    const seen = new Set();
    let tile = null;
    for (const hit of hits) {
      if (isSurfacePick(hit)) {
        if (!tile && host && hit?.primitive === host) tile = googleTileFacts(hit);
        continue;
      }
      if (sections.length >= MAX_OBJECTS) continue;
      const entity = hit?.id instanceof Cesium.Entity ? hit.id : null;
      const pickId = resolvePickId(hit);
      if (!pickId && !entity) continue;
      const layerId = findPickOwner(pickId) || layerOfEntityId(entity?.id ?? pickId);
      const key = `${layerId}|${pickId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const module = layerId ? dataManager.layers.get(layerId)?.module : null;
      let detail = null;
      try {
        detail = module?.describePick?.(pickId) || null;
      } catch (error) {
        console.warn(`[Probe] ${layerId} describePick failed:`, error);
      }
      const properties = entity
        ? plainProperties(entity.properties, viewer.clock?.currentTime)
        : {};
      const attributes = propertyRows(layerId, properties).map(([label, value]) => ({
        label: t(label),
        value,
      }));
      // Ohne eigene Beschreibung und Attribute: der Datensatz des Layers.
      const record = !detail && !attributes.length ? analystRecord(module, pickId) : null;
      const rows = detail
        ? detail.rows.map(([label, value]) => ({ label: t(label), value: String(value) }))
        : record
          ? recordRows(record).map(([label, value, translated]) => ({
              label: t(label),
              value: translated ? t(value) : value,
            }))
          : [
              ...(entity?.name ? [{ label: t('Name'), value: String(entity.name) }] : []),
              // Die Kennung nur, wenn das Objekt sonst nichts über sich sagt.
              ...(attributes.length ? [] : [{ label: 'ID', value: String(entity?.id ?? pickId) }]),
              ...attributes,
            ];
      const camera = layerId === 'cctv' ? cctvCredit(detail?.sourceKind) : null;
      const sources = sourceParts(layerId, {
        text: camera?.text || (detail?.note ? t(detail.note) : undefined),
        ownOnly: Boolean(detail?.links?.length),
        ownText: Boolean(detail?.note),
        links: [
          ...(detail?.links || []),
          ...objectLinks(layerId, pickId, properties),
          ...(camera?.links || []),
        ],
      });
      sections.push({
        rank: -1,
        kind: 'object',
        layerId,
        title: layerId ? layerName(layerId) : dataSourceName(entity) || t('Object'),
        subtitle:
          detail?.name ||
          entity?.name ||
          properties.place ||
          properties.name ||
          recordName(record) ||
          pickId ||
          '',
        rows,
        note: sources.note,
        links: sources.links,
      });
    }
    return { sections, tile };
  }

  /**
   * Reihenfolge und Aufklappen: Objekte und Assets unter dem Klick zuerst,
   * dann die Basemap, dann die Quellen der übrigen Layer. Offen ist nur ein
   * einzelner Treffer; mehrere bleiben zugeklappt, damit das Pop-up
   * übersichtlich bleibt. Ohne Treffer ist die Basemap offen.
   */
  function arrange(data, ground = null, sources = []) {
    const open = data.length === 1 ? data[0] : data.length ? null : ground;
    return [...data, ...(ground ? [ground] : []), ...sources].map((section) => ({
      ...section,
      collapsed: section !== open,
    }));
  }

  async function probeData(position, anchor, token, screen) {
    const carto = Cesium.Cartographic.fromCartesian(position);
    const point = describePoint({
      lon: Cesium.Math.toDegrees(carto.longitude),
      lat: Cesium.Math.toDegrees(carto.latitude),
      height: carto.height,
    });
    const query = {
      lon: point.lon,
      lat: point.lat,
      height: point.height,
      east: point.swiss?.east ?? null,
      north: point.swiss?.north ?? null,
    };
    const base = {
      tool: 'data-info',
      title: t('Data info'),
      subtitle: positionLine(point),
      anchor,
      collapsible: true,
    };
    // Angeklickte Objekte sofort (sie hängen an der aktuellen Darstellung).
    const { sections: picked, tile } = screen
      ? describePicks(screen)
      : { sections: [], tile: null };
    popup = { ...base, busy: true, sections: arrange(picked) };
    present();
    // Die Basemap an der Stelle (mit Abfragen bei Esri bzw. swisstopo).
    const basemap = basemapSource();
    const ground = describeBasemap({
      basemap,
      point: query,
      tile,
      fetchImpl,
      heightAt: (east, north) => terrainService(east, north),
    }).catch((error) => {
      console.warn('[Probe] basemap info failed:', error);
      return {
        kind: 'basemap',
        title: `${t('Basemap')} · ${basemap.label}`,
        rows: [],
        note: basemap.source,
      };
    });

    const pending = [];
    for (const [id, entry] of dataManager.layers) {
      if (!dataManager.isEnabled(id)) continue;
      const module = entry?.module;
      if (typeof module?.describeAt !== 'function') continue;
      pending.push(
        Promise.resolve()
          .then(() => module.describeAt(query))
          .then((found) =>
            (found || []).map((section) => ({ kind: 'asset', layerId: id, ...section })),
          )
          .catch((error) => {
            console.warn(`[Data:${id}] describeAt failed:`, error);
            return [];
          }),
      );
    }
    const [located, groundSection] = await Promise.all([
      Promise.all(pending).then((lists) => lists.flat().filter(Boolean)),
      ground,
    ]);
    if (token !== generation || destroyed) return;
    // Angeklickte Objekte zuerst, dann die Layer in der Darstellungsreihenfolge
    // des Contents Pane (oberster sichtbarer zuerst), sonst nach Rang.
    const drawOf = (section) => (section.layerId ? drawRankOf(section.layerId) : null);
    const data = [...picked, ...located]
      .map((section, index) => ({ section, index, picked: (section.rank ?? 5) < 0, draw: drawOf(section) }))
      .sort(
        (left, right) =>
          Number(right.picked) - Number(left.picked) ||
          (right.draw ?? -Infinity) - (left.draw ?? -Infinity) ||
          (left.section.rank ?? 5) - (right.section.rank ?? 5) ||
          left.index - right.index,
      )
      .map((item) => item.section);
    // Die Quellen aller übrigen eingeschalteten Layer.
    const sources = [];
    const covered = new Set(data.map((section) => section.layerId));
    const enabledIds = [...dataManager.layers.keys()].filter(
      (id) =>
        dataManager.isEnabled(id) &&
        dataManager.layers.get(id)?.module?.showInTogglePanel !== false,
    );
    for (const id of enabledIds) {
      if (covered.has(id)) continue;
      const module = dataManager.layers.get(id)?.module;
      // Ein Layer kann die Quellen nennen, die er gerade wirklich lädt
      // (z.B. die GBFS-Feeds der Städte im Bild).
      let own = null;
      try {
        own = module?.describeSource?.() || null;
      } catch (error) {
        console.warn(`[Probe] ${id} describeSource failed:`, error);
      }
      const { note, links } = sourceParts(
        id,
        own ? { text: own.text, links: own.links, ownOnly: true } : null,
      );
      sources.push({
        rank: 6,
        kind: 'source',
        layerId: id,
        title: `${t('Source')} · ${layerName(id)}`,
        subtitle: module?.source || '',
        rows: [],
        note: note || t('No source details recorded for this layer.'),
        links,
      });
    }
    // Kein Objekt und kein Asset unter dem Klick: die Basemap ist die Antwort.
    const basemapSection = data.length
      ? groundSection
      : {
          ...groundSection,
          note: [
            t('No layer that is switched on has data at this point: the click hit the basemap.'),
            groundSection.note,
          ]
            .filter(Boolean)
            .join(' '),
        };
    popup = { ...base, busy: false, sections: arrange(data, basemapSection, sources) };
    present();
  }

  function onClick(event) {
    if (!active || destroyed) return;
    const coordinates = active === 'coordinates';
    const hit = locate(event.position);
    if (!hit) {
      toast(t('That point is off the globe — click on the world.'));
      return;
    }
    generation += 1;
    showMarker(hit.position);
    const anchor = anchorOf(event.position);
    const pending = coordinates
      ? probeCoordinates(hit, anchor, generation)
      : probeData(hit.position, anchor, generation, event.position);
    void pending.catch((error) => {
      console.warn('[Probe] query failed:', error);
    });
  }

  // ── Werkzeug ein / aus ───────────────────────────────────────────────────
  const onKey = (event) => {
    if (event.key !== 'Escape' || !active) return;
    // Erst das Pop-up schliessen, dann das Werkzeug beenden.
    if (popup) closePopup();
    else setActive(null);
  };

  function bind() {
    if (handler) return;
    handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    handler.setInputAction(onClick, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    // Der Viewer wählt mit seinem eigenen Klick ein Objekt aus; für die Dauer
    // des Werkzeugs ausleihen (wie beim Zeichnen).
    const stock = viewer.screenSpaceEventHandler;
    savedSingleClick =
      stock?.getInputAction(Cesium.ScreenSpaceEventType.LEFT_CLICK) || null;
    stock?.removeInputAction(Cesium.ScreenSpaceEventType.LEFT_CLICK);
    document.addEventListener('keydown', onKey, true);
    document.body.classList.add('gev-probing');
  }
  function unbind() {
    handler?.destroy();
    handler = null;
    if (savedSingleClick) {
      viewer.screenSpaceEventHandler?.setInputAction(
        savedSingleClick,
        Cesium.ScreenSpaceEventType.LEFT_CLICK,
      );
      savedSingleClick = null;
    }
    document.removeEventListener('keydown', onKey, true);
    document.body.classList.remove('gev-probing');
  }

  function closePopup() {
    generation += 1;
    popup = null;
    clearMarker();
    present();
  }

  /**
   * Der Knopf eines Abschnitts (z.B. "Asset in den Vordergrund"): die Ebene
   * führt die Aktion aus (`runProbeAction`); danach ist der Knopf des
   * gewählten Abschnitts aktiv, die der übrigen Abschnitte derselben Ebene
   * nicht mehr.
   * @param {number} index Abschnitt im Pop-up.
   */
  function runSectionAction(index) {
    const section = popup?.sections?.[index];
    const action = section?.action;
    if (!action || action.active || !section.layerId) return;
    const module = dataManager.layers.get(section.layerId)?.module;
    let done = false;
    try {
      done = module?.runProbeAction?.(action.id, action.value) === true;
    } catch (error) {
      console.warn(`[Probe] ${section.layerId} action failed:`, error);
    }
    if (!done) return;
    popup = {
      ...popup,
      sections: popup.sections.map((entry) =>
        entry.layerId === section.layerId && entry.action?.id === action.id
          ? {
              ...entry,
              action: { ...entry.action, active: entry.action.value === action.value },
            }
          : entry,
      ),
    };
    present();
  }

  function setActive(next) {
    if (destroyed) return active;
    const wanted = PROBE_TOOLS.includes(next) ? next : null;
    if (wanted === active) return active;
    if (wanted && !active) {
      lease = claimPointer(wanted);
      if (!lease) {
        toast(
          t('{owner} is using the pointer — close it first.', {
            owner: translateKnown(pointerOwnerName(pointerOwner())),
          }),
        );
        return active;
      }
      bind();
    } else if (!wanted) {
      unbind();
      releasePointer(lease);
      lease = null;
    }
    // Wechsel zwischen den beiden Werkzeugen: Zeiger und Klick bleiben.
    active = wanted;
    generation += 1;
    popup = null;
    clearMarker();
    present();
    return active;
  }

  const disconnect = connect({
    toggleProbe: (tool) => setActive(active === tool ? null : tool),
    closeProbePopup: closePopup,
    runProbeSectionAction: (index) => runSectionAction(index),
  });
  const offLocale = onLocaleChange(() => {
    // Die Texte des Pop-ups sind übersetzt: beim Sprachwechsel schliessen.
    if (popup) closePopup();
  });
  present();

  /**
   * Info-XYZ in der 2D-Karte: Lage aus dem Klick, die Höhe in der Schweiz vom
   * Höhendienst (swissALTI3D, LN02); ohne 3D-Szene keine Punktwolken.
   */
  async function probeCoordinates2d(lon, lat, anchor, token) {
    const point = describePoint({ lon, lat, height: null });
    let lastView = null;
    const rebuild = () => {
      if (!lastView || token !== generation || destroyed) return;
      popup = make(lastView);
      present();
    };
    const make = (view) => ({
      tool: 'coordinates',
      title: t('Info XYZ'),
      subtitle: positionLine(point),
      anchor,
      busy: view.busy === true,
      sections: [
        ...layerSections(point.swiss, rebuild),
        ...coordinateSections(point, {
          t,
          target: t('2D map'),
          heightSource: view.heightSource,
          terrainLn02: view.terrainLn02 ?? null,
        }),
      ],
    });
    lastView = { busy: true, heightSource: t('Reading the terrain height …') };
    popup = make(lastView);
    present();
    const terrainLn02 = point.swiss ? await terrainService(point.swiss.east, point.swiss.north) : null;
    if (token !== generation || destroyed) return;
    lastView = {
      heightSource: point.swiss
        ? t('2D map: terrain height from the swissALTI3D height service of swisstopo (LN02).')
        : t('2D map: no terrain height outside Switzerland.'),
      terrainLn02,
    };
    popup = make(lastView);
    present();
  }

  /**
   * Dieselbe Abfrage aus der 2D-Karte (map2d/map2dView.js): Data-Info fragt
   * die eingeschalteten Layer und die Basemap an der Stelle, Info-XYZ die
   * Koordinaten. `anchor`: Seitenkoordinaten für das Pop-up.
   */
  function probeAt({ lon, lat }, anchor) {
    if (!active || destroyed || !Number.isFinite(lon) || !Number.isFinite(lat)) return false;
    generation += 1;
    const pending =
      active === 'coordinates'
        ? probeCoordinates2d(lon, lat, anchor, generation)
        : probeData(Cesium.Cartesian3.fromDegrees(lon, lat, 0), anchor, generation, null);
    void pending.catch((error) => console.warn('[Probe] 2D query failed:', error));
    return true;
  }

  return {
    setActive,
    closePopup,
    probeAt,
    getState: () => ({ active, popup }),
    /** Für Prüfungen: was ein Klick an dieser Bildschirmstelle träfe. */
    locate: (screen) => locate(screen),
    destroy() {
      if (destroyed) return;
      setActive(null);
      destroyed = true;
      disconnect?.();
      offLocale?.();
      if (markers) {
        viewer.scene?.primitives?.remove(markers);
        markers = null;
      }
    },
  };
}
