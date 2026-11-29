import * as Cesium from 'cesium';
import { onLocaleChange, t } from '../i18n/index.js';
import { inSwissPerimeter, lv95ToWgs84, wgs84ToLv95 } from '../data/lv95.js';
import { basemapSources, layerSources } from '../probe/layerSources.js';
import { useLayerPanesStore } from '../ui/stores/layerPanes.js';
import { useWorkspaceStore } from '../ui/stores/workspace.js';
import { applicationPinia } from '../ui/vueRuntime.js';
import { layoutHtml } from './layoutHtml.js';
import {
  NICE_SCALES,
  autoScale,
  formatDegMin,
  formatScale,
  graticuleStep,
  gridStep,
  pageLayout,
  scaleBar,
  swissThousands,
} from './layoutModel.js';

/**
 * @file Werkzeug "Karte erstellen" (Ribbon ▸ Erstellen): aus dem aktuellen
 * Ausschnitt ein druckbares Kartenlayout in Anlehnung an die Landeskarte.
 * Der Dialog nimmt Titel, Papier, Ausrichtung und Massstab entgegen; die
 * fertige Karte erscheint als eigenes Register "Karte - TITEL" neben den
 * anderen (WorkspaceView.vue, MapLayoutDocument.vue). Schliessen des
 * Registers verwirft die Karte; "Ändern" öffnet den Dialog für sie wieder.
 *
 * Vorgehen: Die Kamera schaut für die Aufnahme senkrecht und orthografisch
 * (ohne Perspektive, ohne Reliefversatz) auf die Mitte des sichtbaren
 * Kartenausschnitts, in der Schweiz nach LV95-Gitternord gedreht. Nach dem
 * Laden der Kacheln wird das Bild in bis zu doppelter Auflösung aufgenommen,
 * dann kehrt die Kamera zurück. Das Koordinatennetz wird nicht geschätzt:
 * jede Gitterlinie wird aus LV95 (bzw. WGS84) über `lv95.js` und Cesiums
 * `worldToWindowCoordinates` genau in das aufgenommene Bild projiziert.
 * Ausgabe: HTML-Seite mit `@page`-Grösse (A4/A3, quer/hoch); "Drucken →
 * Als PDF speichern" im Druckdialog des Browsers erzeugt das PDF.
 * @module print/mapLayout
 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Datum und Zeit wie in der Schweiz: 12.11.2026, 08:15. */
function swissDate(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()}, ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * @param {object} options
 * @param {Cesium.Viewer} options.viewer
 * @param {{getState?: () => object}} [options.basemap]
 * @param {(view: object|null) => void} options.publish
 * @param {(actions: object) => () => void} options.connect
 * @param {object} [options.workspace] Register (ui/stores/workspace.js).
 * @param {(state: object) => Promise<{html: string, fileName: string,
 *   message: string|null, scale: number}>} [options.buildLayout] Für Tests:
 *   ersetzt Aufnahme und Seitenaufbau.
 */
export function initMapLayout({
  viewer,
  basemap,
  publish,
  connect,
  workspace = useWorkspaceStore(applicationPinia()),
  buildLayout = null,
}) {
  const { scene, camera } = viewer;
  let destroyed = false;
  /** Der Dialog, oder null. */
  let state = null;
  let running = false;
  /** Die erstellten Karten je Register-Id, in der Reihenfolge der Erstellung. */
  const maps = new Map();
  let mapNumber = 0;
  /** Papier, Ausrichtung und Massstab der letzten Karte als Vorgabe. */
  let last = { paper: 'A4', orientation: 'landscape', scale: 'auto' };

  const panes = () => {
    try {
      return useLayerPanesStore(applicationPinia()).view;
    } catch {
      return null;
    }
  };
  const activeBasemap = () => {
    try {
      return basemap?.getState?.()?.options?.find((option) => option.selected) ?? null;
    } catch {
      return null;
    }
  };

  // ── Ausschnitt ────────────────────────────────────────────────────────────
  /** Mitte und Breite des sichtbaren Kartenbereichs (zwischen den Panes). */
  function visibleArea() {
    const canvas = scene.canvas;
    const rect = canvas.getBoundingClientRect();
    const left = document.getElementById('left-panel-stack')?.getBoundingClientRect().right ?? rect.left;
    const right = document.getElementById('right-context-rail')?.getBoundingClientRect().left ?? rect.right;
    const x0 = Math.max(rect.left, Math.min(left, rect.right - 100)) - rect.left;
    const x1 = Math.min(rect.right, Math.max(right, rect.left + 100)) - rect.left;
    return { x: (x0 + x1) / 2, y: rect.height * 0.55, width: Math.max(100, x1 - x0) };
  }

  /** Der Bodenpunkt unter einer Bildschirmposition. */
  function groundAt(position) {
    try {
      if (scene.pickPositionSupported) {
        const hit = scene.pickPosition(position);
        if (hit) {
          const carto = Cesium.Cartographic.fromCartesian(hit);
          if (carto && carto.height > -500 && carto.height < 9000) return hit;
        }
      }
    } catch {
      /* weiter mit dem Ellipsoid */
    }
    return camera.pickEllipsoid(position, scene.globe?.ellipsoid) ?? null;
  }

  /** Vorschlag Massstab: nahe am heutigen Ausschnitt. */
  function suggestion(layout) {
    const area = visibleArea();
    const a = groundAt(new Cesium.Cartesian2(area.x - 60, area.y));
    const b = groundAt(new Cesium.Cartesian2(area.x + 60, area.y));
    if (!a || !b) return 25000;
    const metresPerPixel = Cesium.Cartesian3.distance(a, b) / 120;
    return autoScale(metresPerPixel * area.width * 0.95, layout.frame.width);
  }

  // ── Aufnahme ──────────────────────────────────────────────────────────────
  function tilesReady() {
    if (scene.globe?.show && !scene.globe.tilesLoaded) return false;
    for (let i = 0; i < scene.primitives.length; i += 1) {
      const primitive = scene.primitives.get(i);
      if (primitive?.show !== false && primitive?.tilesLoaded === false) return false;
    }
    return true;
  }

  async function settle(timeoutMs = 45000) {
    const start = performance.now();
    let calm = 0;
    while (performance.now() - start < timeoutMs) {
      scene.requestRender();
      await sleep(250);
      if (destroyed) return false;
      calm = tilesReady() ? calm + 1 : 0;
      if (calm >= 3) return true;
    }
    return false;
  }

  /** Das Bild im Rechteck (Pixel des Zeichenpuffers) gleich nach dem Zeichnen. */
  function grab(crop) {
    return new Promise((resolve) => {
      const off = scene.postRender.addEventListener(() => {
        off();
        try {
          const out = document.createElement('canvas');
          out.width = Math.round(crop.width);
          out.height = Math.round(crop.height);
          out.getContext('2d').drawImage(scene.canvas, crop.x, crop.y, crop.width, crop.height, 0, 0, out.width, out.height);
          resolve(out.toDataURL('image/jpeg', 0.92));
        } catch (error) {
          console.warn('[Karte] Aufnahme fehlgeschlagen:', error);
          resolve(null);
        }
      });
      scene.requestRender();
    });
  }

  /** Azimut (rad, im Uhrzeigersinn ab geografisch Nord) von `from` nach `to`. */
  function azimuth(from, to) {
    const enu = Cesium.Transforms.eastNorthUpToFixedFrame(from);
    const inverse = Cesium.Matrix4.inverseTransformation(enu, new Cesium.Matrix4());
    const local = Cesium.Matrix4.multiplyByPoint(inverse, to, new Cesium.Cartesian3());
    return Math.atan2(local.x, local.y);
  }

  /**
   * Aufnahme mit senkrechter, orthografischer Kamera.
   * @returns {Promise<object|null>} Bild, Projektion und Hilfsgrössen.
   */
  async function capture({ center, layout, scale, swiss }) {
    const frame = layout.frame;
    const groundWidth = (scale * frame.width) / 1000;
    const groundHeight = (scale * frame.height) / 1000;
    const carto = Cesium.Cartographic.fromCartesian(center);
    const saved = {
      position: camera.position.clone(),
      direction: camera.direction.clone(),
      up: camera.up.clone(),
      frustum: camera.frustum.clone(),
      resolutionScale: viewer.resolutionScale,
      containerStyle: viewer.container?.getAttribute('style'),
      globeError: scene.globe?.maximumScreenSpaceError,
      tilesetErrors: [],
    };
    // Druckschärfe: Cesium wählt die Bildstufe (z.B. der WMTS-Landeskarte)
    // passend zur Geländestufe, und die folgt dem erlaubten Bildschirmfehler.
    // Für die Aufnahme halbieren (eine Stufe feiner), danach zurück.
    if (scene.globe && Number.isFinite(saved.globeError))
      scene.globe.maximumScreenSpaceError = Math.max(1, saved.globeError / 2);
    for (let i = 0; i < scene.primitives.length; i += 1) {
      const primitive = scene.primitives.get(i);
      if (typeof primitive?.maximumScreenSpaceError !== 'number') continue;
      saved.tilesetErrors.push([primitive, primitive.maximumScreenSpaceError]);
      primitive.maximumScreenSpaceError = Math.max(4, primitive.maximumScreenSpaceError / 2);
    }
    // In der Schweiz: Bild nach LV95-Gitternord ausrichten.
    let heading = 0;
    if (swiss) {
      const [east, north] = wgs84ToLv95(Cesium.Math.toDegrees(carto.longitude), Cesium.Math.toDegrees(carto.latitude), carto.height);
      const [lon, lat] = lv95ToWgs84(east, north + 1000, carto.height);
      heading = azimuth(center, Cesium.Cartesian3.fromDegrees(lon, lat, carto.height));
    }
    try {
      // Die Kartenfläche bekommt für die Aufnahme das Seitenverhältnis des
      // Kartenfelds (lange Seite 2048 CSS-Pixel), bei doppelter Auflösung
      // also bis 4096 Pixel – sicher für WebGL-Puffer. So nutzen quer und
      // hoch die volle Auflösung; danach zurück auf die Fenstergrösse.
      const aspect = frame.width / frame.height;
      const long = 2048;
      if (viewer.container) {
        viewer.container.style.width = `${Math.round(aspect >= 1 ? long : long * aspect)}px`;
        viewer.container.style.height = `${Math.round(aspect >= 1 ? long / aspect : long)}px`;
      }
      viewer.resolutionScale = 2;
      viewer.resize?.();
      camera.cancelFlight?.();
      camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
      camera.switchToOrthographicFrustum();
      camera.setView({
        destination: Cesium.Cartesian3.fromRadians(carto.longitude, carto.latitude, Math.max(carto.height, 0) + Math.max(20000, groundWidth)),
        orientation: { heading, pitch: -Cesium.Math.PI_OVER_TWO, roll: 0 },
      });
      await sleep(50);
      const bufferWidth = scene.drawingBufferWidth;
      const bufferHeight = scene.drawingBufferHeight;
      // Breite der Kamera so, dass das Kartenfeld genau hineinpasst.
      const width = Math.max(groundWidth, (groundHeight * bufferWidth) / bufferHeight) * 1.002;
      camera.frustum.width = width;
      const ready = await settle();
      const pixelsPerMetre = scene.drawingBufferWidth / width;
      const crop = {
        width: groundWidth * pixelsPerMetre,
        height: groundHeight * pixelsPerMetre,
      };
      crop.x = (scene.drawingBufferWidth - crop.width) / 2;
      crop.y = (scene.drawingBufferHeight - crop.height) / 2;
      const image = await grab(crop);
      if (!image) return null;
      // Projektion Welt → Bruchteile des Kartenfelds (für Netz und Nordpfeil).
      const cssToBuffer = scene.drawingBufferWidth / scene.canvas.clientWidth;
      const project = (cartesian) => {
        const window = Cesium.SceneTransforms.worldToWindowCoordinates(scene, cartesian);
        if (!window) return null;
        return [(window.x * cssToBuffer - crop.x) / crop.width, (window.y * cssToBuffer - crop.y) / crop.height];
      };
      const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([fx, fy]) => {
        const window = new Cesium.Cartesian2((crop.x + fx * crop.width) / cssToBuffer, (crop.y + fy * crop.height) / cssToBuffer);
        const hit = camera.pickEllipsoid(window, scene.globe?.ellipsoid);
        return hit ? Cesium.Cartographic.fromCartesian(hit) : null;
      });
      const north = project(Cesium.Cartesian3.fromRadians(carto.longitude, carto.latitude + 0.0005, 0));
      const middle = project(Cesium.Cartesian3.fromRadians(carto.longitude, carto.latitude, 0));
      const grid = swiss ? lv95Grid(project, carto, groundWidth, groundHeight) : wgs84Grid(project, corners);
      const northAngle =
        north && middle
          ? Cesium.Math.toDegrees(Math.atan2((north[0] - middle[0]) * crop.width, -(north[1] - middle[1]) * crop.height))
          : 0;
      return { image, grid, northAngle, ready, convergence: Cesium.Math.toDegrees(heading) };
    } finally {
      // Kamera und Auflösung wie vorher.
      camera.switchToPerspectiveFrustum();
      camera.frustum = saved.frustum;
      camera.setView({ destination: saved.position, orientation: { direction: saved.direction, up: saved.up } });
      viewer.resolutionScale = saved.resolutionScale;
      if (viewer.container) {
        if (saved.containerStyle === null) viewer.container.removeAttribute('style');
        else viewer.container.setAttribute('style', saved.containerStyle);
      }
      viewer.resize?.();
      if (scene.globe && Number.isFinite(saved.globeError))
        scene.globe.maximumScreenSpaceError = saved.globeError;
      for (const [primitive, error] of saved.tilesetErrors) primitive.maximumScreenSpaceError = error;
      scene.requestRender();
    }
  }

  // ── Koordinatennetz ───────────────────────────────────────────────────────
  /** Eine Linie als Bruchteile des Felds, mit ihren Schnittpunkten am Rand. */
  function edgeCrossings(points, axis) {
    // axis 'x': senkrechte Linie → Lage an Ober- und Unterkante.
    const crossings = {};
    for (let i = 1; i < points.length; i += 1) {
      const [ax, ay] = points[i - 1];
      const [bx, by] = points[i];
      for (const edge of [0, 1]) {
        const [a, b] = axis === 'x' ? [ay, by] : [ax, bx];
        if ((a - edge) * (b - edge) > 0 || a === b) continue;
        const f = (edge - a) / (b - a);
        crossings[edge] = axis === 'x' ? ax + f * (bx - ax) : ay + f * (by - ay);
      }
    }
    return crossings;
  }

  function lv95Grid(project, carto, groundWidth, groundHeight) {
    const [east0, north0] = wgs84ToLv95(Cesium.Math.toDegrees(carto.longitude), Cesium.Math.toDegrees(carto.latitude), carto.height);
    const step = gridStep(groundWidth);
    const lines = [];
    const labels = [];
    const sample = (east, north) => {
      const [lon, lat] = lv95ToWgs84(east, north, 0);
      return project(Cesium.Cartesian3.fromDegrees(lon, lat, 0));
    };
    const spanE = groundWidth * 0.65;
    const spanN = groundHeight * 0.65;
    for (let east = Math.ceil((east0 - spanE) / step) * step; east <= east0 + spanE; east += step) {
      const points = [];
      for (let k = 0; k <= 12; k += 1) points.push(sample(east, north0 - spanN + (2 * spanN * k) / 12));
      if (points.some((point) => !point)) continue;
      lines.push({ axis: 'x', points });
      const at = edgeCrossings(points, 'x');
      const text = swissThousands(east);
      if (at[0] !== undefined) labels.push({ side: 'top', pos: at[0], text });
      if (at[1] !== undefined) labels.push({ side: 'bottom', pos: at[1], text });
    }
    for (let north = Math.ceil((north0 - spanN) / step) * step; north <= north0 + spanN; north += step) {
      const points = [];
      for (let k = 0; k <= 12; k += 1) points.push(sample(east0 - spanE + (2 * spanE * k) / 12, north));
      if (points.some((point) => !point)) continue;
      lines.push({ axis: 'y', points });
      const at = edgeCrossings(points, 'y');
      const text = swissThousands(north);
      if (at[0] !== undefined) labels.push({ side: 'left', pos: at[0], text });
      if (at[1] !== undefined) labels.push({ side: 'right', pos: at[1], text });
    }
    const spacing = step >= 1000 ? `${step / 1000} km` : `${step} m`;
    return {
      lines,
      labels,
      note: t('Coordinate grid CH1903+ / LV95, spacing {spacing}', { spacing }),
    };
  }

  function wgs84Grid(project, corners) {
    const valid = corners.filter(Boolean);
    if (!valid.length) return { lines: [], labels: [], note: '' };
    const lons = valid.map((c) => Cesium.Math.toDegrees(c.longitude));
    const lats = valid.map((c) => Cesium.Math.toDegrees(c.latitude));
    const [lonMin, lonMax, latMin, latMax] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)];
    const step = graticuleStep(Math.max(lonMax - lonMin, latMax - latMin));
    const pad = step;
    const lines = [];
    const labels = [];
    for (let lon = Math.ceil((lonMin - pad) / step) * step; lon <= lonMax + pad; lon += step) {
      const points = [];
      for (let k = 0; k <= 12; k += 1) points.push(project(Cesium.Cartesian3.fromDegrees(lon, latMin - pad + ((latMax - latMin + 2 * pad) * k) / 12, 0)));
      if (points.some((point) => !point)) continue;
      lines.push({ axis: 'x', points });
      const at = edgeCrossings(points, 'x');
      const text = formatDegMin(lon, 'E', 'W');
      if (at[0] !== undefined) labels.push({ side: 'top', pos: at[0], text });
      if (at[1] !== undefined) labels.push({ side: 'bottom', pos: at[1], text });
    }
    for (let lat = Math.ceil((latMin - pad) / step) * step; lat <= latMax + pad; lat += step) {
      const points = [];
      for (let k = 0; k <= 12; k += 1) points.push(project(Cesium.Cartesian3.fromDegrees(lonMin - pad + ((lonMax - lonMin + 2 * pad) * k) / 12, lat, 0)));
      if (points.some((point) => !point)) continue;
      lines.push({ axis: 'y', points });
      const at = edgeCrossings(points, 'y');
      const text = formatDegMin(lat, 'N', 'S');
      if (at[0] !== undefined) labels.push({ side: 'left', pos: at[0], text });
      if (at[1] !== undefined) labels.push({ side: 'right', pos: at[1], text });
    }
    return { lines, labels, note: t('Graticule WGS 84 (latitude / longitude)') };
  }

  // ── Legende und Quellen ───────────────────────────────────────────────────
  function legendAndSources(swiss) {
    const view = panes();
    const base = activeBasemap();
    const legend = [];
    const sources = [];
    if (base) {
      legend.push({ name: `${t('Basemap')}: ${base.label}`, swatches: [] });
      const source = basemapSources(base.id).text;
      if (source) sources.push(source);
    }
    for (const layer of view?.layers || []) {
      legend.push({
        name: layer.name,
        swatches: (layer.controls?.legend || []).slice(0, 8).map((entry) => ({ color: entry.color, text: entry.text })),
      });
      const text = layerSources(layer.id).texts[0];
      if (text && !sources.includes(text)) sources.push(text);
    }
    if (swiss) sources.push(t('Reference frame and heights: swisstopo (LV95, LN02)'));
    return { legend, sources };
  }

  // ── Dialog und Register ───────────────────────────────────────────────────
  const tabTitle = (map) => (map.title ? `${t('Map')} - ${map.title}` : `${t('Map')} ${map.number}`);

  function present() {
    if (destroyed) return;
    let dialog = null;
    if (state?.open) {
      const layout = pageLayout(state.paper, state.orientation);
      state.autoScale ??= suggestion(layout);
      dialog = {
        open: true,
        stage: state.stage,
        editing: Boolean(state.target),
        title: state.title,
        paper: state.paper,
        orientation: state.orientation,
        scale: state.scale,
        scales: [
          { id: 'auto', label: t('Automatic ({scale})', { scale: formatScale(state.autoScale) }) },
          ...NICE_SCALES.map((scale) => ({ id: String(scale), label: formatScale(scale) })),
        ],
        message: state.message,
      };
    }
    publish({
      dialog,
      maps: [...maps.values()].map((map) => ({
        id: map.id,
        label: tabTitle(map),
        subtitle: `${t('Scale')} ${formatScale(map.scale)} · ${map.paper} ${map.orientation === 'landscape' ? t('landscape') : t('portrait')}`,
        html: map.html,
        fileName: map.fileName,
        message: map.message,
      })),
    });
  }

  /** Aufnahme aus dem aktuellen Ausschnitt und Seitenaufbau. */
  async function buildFromView(settings) {
    const layout = pageLayout(settings.paper, settings.orientation);
    const scale = settings.scale === 'auto' ? suggestion(layout) : Number(settings.scale);
    const area = visibleArea();
    const center = groundAt(new Cesium.Cartesian2(area.x, area.y));
    if (!center) throw new Error(t('The map centre is not on the globe.'));
    const carto = Cesium.Cartographic.fromCartesian(center);
    const [east, north] = wgs84ToLv95(Cesium.Math.toDegrees(carto.longitude), Cesium.Math.toDegrees(carto.latitude), carto.height);
    const swiss = inSwissPerimeter(east, north);
    const shot = await capture({ center, layout, scale, swiss });
    if (destroyed) return null;
    if (!shot) throw new Error(t('The map image could not be taken.'));
    const { legend, sources } = legendAndSources(swiss);
    const title = settings.title.trim() || t('Map');
    const crs = swiss
      ? t('CH1903+ / LV95 (EPSG:2056), heights LN02')
      : t('WGS 84 (EPSG:4326)');
    const html = layoutHtml({
      layout,
      image: shot.image,
      grid: shot.grid,
      scale,
      bar: scaleBar(scale, layout.orientation === 'landscape' ? 40 : 50),
      north: {
        angle: shot.northAngle,
        note: swiss
          ? t('North arrow: geographic north. The map is aligned to LV95 grid north (meridian convergence {angle}°).', { angle: shot.convergence.toFixed(2) })
          : t('North arrow: geographic north.'),
      },
      legend,
      sources,
      title,
      subtitle: `${t('Scale')} ${formatScale(scale)} · ${settings.paper} ${settings.orientation === 'landscape' ? t('landscape') : t('portrait')}`,
      date: swissDate(),
      crs,
      text: {
        scale: t('Scale'),
        legend: t('Legend'),
        date: t('Date'),
        crs: t('Coordinates'),
        sources: t('Sources'),
      },
    });
    return {
      html,
      scale,
      fileName: `${title.replace(/[^\p{L}\p{N}_-]+/gu, '_')}_${settings.paper}`,
      message: shot.ready ? null : t('Not all tiles had loaded in time; some areas may be blurred. Create the layout again if needed.'),
    };
  }

  async function create() {
    if (!state?.open || running) return;
    running = true;
    state.stage = 'busy';
    state.message = t('Taking the map image: the camera looks straight down for a moment while the tiles load…');
    present();
    try {
      const settings = { ...state };
      const built = await (buildLayout ?? buildFromView)(settings);
      if (destroyed || !built || !state?.open) return;
      // Eine geänderte Karte bleibt in ihrem Register, eine neue bekommt eines.
      const previous = settings.target ? maps.get(settings.target) : null;
      const id = previous?.id ?? `map-layout-${Date.now().toString(36)}-${mapNumber + 1}`;
      const map = {
        id,
        number: previous?.number ?? (mapNumber += 1),
        title: settings.title.trim(),
        paper: settings.paper,
        orientation: settings.orientation,
        scale: built.scale,
        // Die Wahl im Dialog ("auto" oder ein Massstab) zum Ändern.
        scaleSetting: settings.scale,
        html: built.html,
        fileName: built.fileName,
        message: built.message,
      };
      maps.set(id, map);
      last = { paper: settings.paper, orientation: settings.orientation, scale: settings.scale };
      state = null;
      workspace?.open({ id, kind: 'map-layout', title: tabTitle(map), onClose: () => remove(id) });
    } catch (error) {
      console.warn('[Karte] Layout fehlgeschlagen:', error);
      if (state) {
        state.stage = 'options';
        state.message = error?.message || t('The map layout could not be created.');
      }
    } finally {
      running = false;
      present();
    }
  }

  /** Register geschlossen: die Karte verwerfen. */
  function remove(id) {
    if (!maps.delete(id)) return;
    if (state?.target === id) state = null;
    present();
  }

  const actions = {
    /**
     * Den Dialog öffnen: ohne `id` für eine neue Karte, mit der Id eines
     * Registers zum Ändern dieser Karte (die Karte kommt dafür nach vorne).
     */
    openMapLayout(id) {
      if (running) return;
      const source = typeof id === 'string' ? maps.get(id) : null;
      if (source) workspace?.activate(null);
      const base = source ?? last;
      state = {
        open: true,
        stage: 'options',
        target: source?.id ?? null,
        title: source?.title ?? '',
        paper: base.paper,
        orientation: base.orientation,
        scale: source?.scaleSetting ?? last.scale,
        autoScale: null,
        message: null,
      };
      present();
    },
    closeMapLayout() {
      if (!state || running) return;
      state = null;
      present();
    },
    /** `{title}`, `{paper}`, `{orientation}` oder `{scale}`. */
    setMapLayout(change = {}) {
      if (!state?.open || running) return;
      for (const key of ['title', 'paper', 'orientation', 'scale'])
        if (change[key] !== undefined) state[key] = String(change[key]);
      if (change.paper || change.orientation) state.autoScale = null;
      state.message = null;
      present();
    },
    createMapLayout: create,
  };

  const disconnect = connect(actions);
  const offLocale = onLocaleChange(() => present());
  present();

  return {
    ...actions,
    getMaps: () => [...maps.values()],
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const id of [...maps.keys()]) workspace?.close(id);
      maps.clear();
      disconnect?.();
      offLocale?.();
      publish(null);
    },
  };
}
