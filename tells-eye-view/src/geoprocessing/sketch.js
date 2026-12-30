import * as Cesium from 'cesium';
import { claimPointer, releasePointer } from '../data/inputOwnership.js';
import { ellipsoidalToLn02, inSwissPerimeter, wgs84ToLv95 } from '../data/lv95.js';
import {
  clearOverlaySource,
  setOverlayEntries,
  setOverlaySourceVisible,
} from '../overlays/worldOverlay.js';

const overlayHost = {
  setEntries: setOverlayEntries,
  setVisible: setOverlaySourceVisible,
  clearSource: clearOverlaySource,
};

/**
 * @file Eine Linie oder Fläche auf der Karte zeichnen (Höhenprofil, Messen).
 *
 * Klick setzt einen Stützpunkt, Doppelklick oder Enter beendet, Rücktaste
 * nimmt den letzten zurück, Esc bricht ab. Jeder Punkt trägt WGS84,
 * LV95 (EPSG:2056) und die Höhe der angeklickten Oberfläche in LN02
 * (EPSG:5728; aus der ellipsoidischen Höhe der 3D-Szene zurückgerechnet).
 * Solange gezeichnet wird, gehört der Zeiger dem Werkzeug
 * (data/inputOwnership.js).
 * @module geoprocessing/sketch
 */

/** Ein Punkt aus einer Lage in der Szene (ECEF). */
export function sketchPoint(cartesian) {
  const carto = Cesium.Cartographic.fromCartesian(cartesian);
  const lon = Cesium.Math.toDegrees(carto.longitude);
  const lat = Cesium.Math.toDegrees(carto.latitude);
  const height = carto.height;
  const [east, north] = wgs84ToLv95(lon, lat, height);
  const swiss = inSwissPerimeter(east, north);
  return {
    lon,
    lat,
    height,
    east,
    north,
    swiss,
    ln02: swiss && Number.isFinite(height) ? ellipsoidalToLn02(east, north, height) : null,
    position: cartesian,
  };
}

/** Was unter dem Bildschirmpunkt liegt: Szene, sonst Gelände, sonst Ellipsoid. */
export function pickSurface(viewer, screen) {
  const { scene, camera } = viewer;
  try {
    if (scene.pickPositionSupported) {
      const hit = scene.pickPosition(screen);
      if (hit && Cesium.Cartesian3.magnitude(hit) > 6_000_000) return hit;
    }
  } catch {
    /* weiter mit dem Gelände */
  }
  const ray = camera.getPickRay(screen);
  if (ray && scene.globe?.show) {
    const hit = scene.globe.pick(ray, scene);
    if (hit) return hit;
  }
  return camera.pickEllipsoid(screen) || null;
}

/**
 * Zeichnen beginnen.
 * @param {object} options
 * @param {object} options.viewer
 * @param {string} options.owner Name des Zeiger-Besitzers (z.B. 'profile').
 * @param {'line'|'polygon'|'point'} [options.mode] `point`: beliebig viele einzelne Punkte
 * @param {string} [options.color] CSS-Farbe.
 * @param {(points: object[], floating: object|null) => void} [options.onChange]
 * @param {(points: object[]) => void} [options.onDone]
 * @param {() => void} [options.onCancel]
 * @returns {null|{finish: Function, cancel: Function, dispose: Function, points: () => object[]}}
 *   `dispose` beendet ohne Rückmeldung;
 *   null, wenn ein anderes Werkzeug den Zeiger hat.
 */
export function startSketch({
  viewer,
  owner,
  mode = 'line',
  color = '#ff8a1e',
  onChange = () => {},
  onDone = () => {},
  onCancel = () => {},
  documentRef = globalThis.document,
}) {
  const lease = claimPointer(owner);
  if (!lease) return null;
  const points = [];
  let floating = null;
  let ended = false;
  const cssColor = Cesium.Color.fromCssColorString(color);
  const positions = () => {
    if (mode === 'point') return [];
    const list = points.map((point) => point.position);
    if (floating) list.push(floating.position);
    if (mode === 'polygon' && list.length > 2) list.push(list[0]);
    return list;
  };
  const line = viewer.entities.add({
    polyline: {
      positions: new Cesium.CallbackProperty(positions, false),
      // Mit weissem Saum: auch auf bunten Hintergrundkarten gut zu sehen.
      width: 7,
      material: new Cesium.PolylineOutlineMaterialProperty({ color: cssColor, outlineColor: Cesium.Color.WHITE, outlineWidth: 2 }),
      clampToGround: true,
    },
  });
  const fill =
    mode === 'polygon'
      ? viewer.entities.add({
          polygon: {
            hierarchy: new Cesium.CallbackProperty(
              () => new Cesium.PolygonHierarchy(positions().slice(0, -1)),
              false,
            ),
            material: cssColor.withAlpha(0.25),
            classificationType: Cesium.ClassificationType.BOTH,
          },
        })
      : null;
  const markers = viewer.scene.primitives.add(new Cesium.PointPrimitiveCollection());
  const redraw = () => {
    markers.removeAll();
    for (const point of points)
      markers.add({
        position: point.position,
        pixelSize: 8,
        color: cssColor,
        outlineColor: Cesium.Color.WHITE,
        outlineWidth: 2,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
    viewer.scene.requestRender?.();
    onChange(points.slice(), floating);
  };

  const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
  const stock = viewer.screenSpaceEventHandler;
  const savedClick = stock?.getInputAction(Cesium.ScreenSpaceEventType.LEFT_CLICK) || null;
  const savedDouble = stock?.getInputAction(Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK) || null;
  stock?.removeInputAction(Cesium.ScreenSpaceEventType.LEFT_CLICK);
  stock?.removeInputAction(Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
  documentRef?.body?.classList.add('gev-probing');

  handler.setInputAction((event) => {
    const hit = pickSurface(viewer, event.position);
    if (!hit) return;
    points.push({ ...sketchPoint(hit), screen: { x: event.position.x, y: event.position.y } });
    redraw();
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
  handler.setInputAction((event) => {
    const hit = pickSurface(viewer, event.endPosition);
    floating = hit ? sketchPoint(hit) : null;
    viewer.scene.requestRender?.();
    onChange(points.slice(), floating);
  }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
  handler.setInputAction((event) => {
    // Der Doppelklick hat schon zwei Klicks gesetzt: den doppelten weg.
    const last = points.at(-1);
    const before = points.at(-2);
    if (
      last &&
      before &&
      Math.hypot(last.screen.x - before.screen.x, last.screen.y - before.screen.y) < 6
    )
      points.pop();
    void event;
    finish();
  }, Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);

  const onKey = (event) => {
    if (event.target?.closest?.('input, textarea, select')) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      finish();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    } else if (event.key === 'Backspace' && points.length) {
      event.preventDefault();
      points.pop();
      redraw();
    }
  };
  documentRef?.addEventListener('keydown', onKey, true);

  function teardown() {
    if (ended) return;
    ended = true;
    handler.destroy();
    if (savedClick) stock?.setInputAction(savedClick, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    if (savedDouble) stock?.setInputAction(savedDouble, Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
    documentRef?.removeEventListener('keydown', onKey, true);
    documentRef?.body?.classList.remove('gev-probing');
    viewer.entities.remove(line);
    if (fill) viewer.entities.remove(fill);
    viewer.scene.primitives.remove(markers);
    releasePointer(lease);
    viewer.scene.requestRender?.();
  }
  function finish() {
    if (ended) return;
    const minimum = { point: 1, polygon: 3 }[mode] ?? 2;
    if (points.length < minimum) return;
    floating = null;
    const done = points.slice();
    teardown();
    onDone(done);
  }
  function cancel() {
    if (ended) return;
    teardown();
    onCancel();
  }
  return { finish, cancel, dispose: teardown, points: () => points.slice() };
}

/** Stützpunkte im Umkreis von so vielen Bildpunkten lassen sich greifen. */
export const VERTEX_GRAB_PX = 12;

/** Index des nächsten Punkts innerhalb `radius` Bildpunkten, sonst -1. */
export function nearestVertex(windowPositions, screen, radius = VERTEX_GRAB_PX) {
  let best = -1;
  let bestDistance = radius;
  windowPositions.forEach((win, index) => {
    if (!win) return;
    const distance = Math.hypot(win.x - screen.x, win.y - screen.y);
    if (distance <= bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
}

/**
 * Eine gezeichnete Linie bearbeiten: einen Stützpunkt mit gedrückter Maus
 * an eine neue Stelle ziehen (die Kamera steht so lange still). Enter oder
 * `finish()` übernimmt, Esc bzw. `cancel()` verwirft die Änderungen. Der
 * Zeiger gehört solange dem Werkzeug (data/inputOwnership.js).
 * @param {object} options
 * @param {object} options.viewer
 * @param {string} options.owner Name des Zeiger-Besitzers.
 * @param {object[]} options.points Die Linie (Punkte aus sketchPoint).
 * @param {string} [options.color] CSS-Farbe.
 * @param {(points: object[]) => void} [options.onChange]
 * @param {(points: object[]) => void} [options.onDone]
 * @param {() => void} [options.onCancel]
 * @returns {null|{finish: Function, cancel: Function, points: () => object[]}}
 *   null, wenn ein anderes Werkzeug den Zeiger hat.
 */
export function editLine({
  viewer,
  owner,
  points: initial,
  color = '#4fc3f7',
  onChange = () => {},
  onDone = () => {},
  onCancel = () => {},
  documentRef = globalThis.document,
}) {
  const lease = claimPointer(owner);
  if (!lease) return null;
  const points = initial.map((point) => ({ ...point }));
  let dragging = -1;
  let ended = false;
  const cssColor = Cesium.Color.fromCssColorString(color);
  const line = viewer.entities.add({
    polyline: {
      positions: new Cesium.CallbackProperty(() => points.map((point) => point.position), false),
      width: 3,
      material: cssColor,
      clampToGround: true,
    },
  });
  const markers = viewer.scene.primitives.add(new Cesium.PointPrimitiveCollection());
  const redraw = () => {
    markers.removeAll();
    points.forEach((point, index) =>
      markers.add({
        position: point.position,
        pixelSize: index === dragging ? 14 : 11,
        color: index === dragging ? Cesium.Color.WHITE : cssColor,
        outlineColor: index === dragging ? cssColor : Cesium.Color.WHITE,
        outlineWidth: 2,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      }),
    );
    viewer.scene.requestRender?.();
  };
  const canvas = viewer.scene.canvas;
  const cameraInputs = viewer.scene.screenSpaceCameraController;
  const vertexAt = (screen) =>
    nearestVertex(
      points.map((point) => Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, point.position)),
      screen,
    );

  const handler = new Cesium.ScreenSpaceEventHandler(canvas);
  handler.setInputAction((event) => {
    const index = vertexAt(event.position);
    if (index < 0) return;
    dragging = index;
    // Ziehen verschiebt den Punkt, nicht die Karte.
    if (cameraInputs) cameraInputs.enableInputs = false;
    redraw();
  }, Cesium.ScreenSpaceEventType.LEFT_DOWN);
  handler.setInputAction((event) => {
    if (dragging < 0) {
      if (canvas?.style) canvas.style.cursor = vertexAt(event.endPosition) >= 0 ? 'grab' : '';
      return;
    }
    const hit = pickSurface(viewer, event.endPosition);
    if (!hit) return;
    points[dragging] = sketchPoint(hit);
    redraw();
    onChange(points.slice());
  }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
  handler.setInputAction(() => {
    if (dragging < 0) return;
    dragging = -1;
    if (cameraInputs) cameraInputs.enableInputs = true;
    redraw();
    onChange(points.slice());
  }, Cesium.ScreenSpaceEventType.LEFT_UP);

  const onKey = (event) => {
    if (event.target?.closest?.('input, textarea, select')) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      finish();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  };
  documentRef?.addEventListener('keydown', onKey, true);
  redraw();

  function teardown() {
    if (ended) return;
    ended = true;
    handler.destroy();
    if (cameraInputs) cameraInputs.enableInputs = true;
    if (canvas?.style) canvas.style.cursor = '';
    documentRef?.removeEventListener('keydown', onKey, true);
    viewer.entities.remove(line);
    viewer.scene.primitives.remove(markers);
    releasePointer(lease);
    viewer.scene.requestRender?.();
  }
  function finish() {
    if (ended) return;
    const done = points.slice();
    teardown();
    onDone(done);
  }
  function cancel() {
    if (ended) return;
    teardown();
    onCancel();
  }
  return { finish, cancel, points: () => points.slice() };
}

/**
 * Eine fertige Linie mit Beschriftung der Enden (A, B) zeigen.
 * @returns {() => void} Entfernt sie wieder.
 */
export function showResultLine(viewer, points, { color = '#ff8a1e', start = 'A', end = 'B', name = '' } = {}) {
  const cssColor = Cesium.Color.fromCssColorString(color);
  const entities = [
    viewer.entities.add({
      name,
      polyline: {
        positions: points.map((point) => point.position),
        width: 3,
        material: cssColor,
        clampToGround: true,
      },
    }),
  ];
  const ends = [
    [points[0], start],
    [points.at(-1), end],
  ];
  for (const [point] of ends)
    entities.push(
      viewer.entities.add({
        position: point.position,
        point: {
          pixelSize: 9,
          color: cssColor,
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 2,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      }),
    );
  // Beschriftung A/B über den World-Overlay-Host (keine Cesium-Labels).
  const source = `gev-result-line-${(resultLineCounter += 1)}`;
  try {
    overlayHost.setEntries(
      source,
      ends.map(([point, text]) => ({
        id: text,
        position: point.position,
        title: name ? `${text} · ${name}` : text,
        accent: color,
        pinned: true,
        priority: 5,
      })),
    );
    overlayHost.setVisible(source, true);
  } catch (error) {
    console.warn('[Geoprocessing] line labels unavailable:', error);
  }
  viewer.scene.requestRender?.();
  return () => {
    for (const entity of entities) viewer.entities.remove(entity);
    try {
      overlayHost.clearSource(source);
    } catch {
      /* Host schon abgebaut */
    }
    viewer.scene.requestRender?.();
  };
}

let resultLineCounter = 0;
