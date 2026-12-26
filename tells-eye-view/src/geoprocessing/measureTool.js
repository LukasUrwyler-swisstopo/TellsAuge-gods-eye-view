import * as Cesium from 'cesium';
import { formatNumber, onLocaleChange, t, translateKnown } from '../i18n/index.js';
import { pointerOwner } from '../data/inputOwnership.js';
import { pointerOwnerName } from '../data/pointerOwnerNames.js';
import { showResultLine, sketchPoint, startSketch } from './sketch.js';

/**
 * @file Werkzeug "Messen" (Ribbon ▸ Geoverarbeitung): Strecke oder Fläche.
 *
 * Jeder Wert nennt sein Bezugssystem:
 *  - eben in CH1903+ / LV95 (EPSG:2056): Länge, Fläche, Umfang, Azimut
 *    (Gitternord), wie in der amtlichen Vermessung;
 *  - geodätisch auf dem WGS 84-Ellipsoid (EPSG:4326): Länge entlang der
 *    Geodäte (Vincenty, Cesium `EllipsoidGeodesic`);
 *  - Höhen in LN02 (EPSG:5728) aus der angeklickten Oberfläche der 3D-Szene
 *    (Google 3D bzw. swisstopo-Gelände), zurückgerechnet aus der
 *    ellipsoidischen Höhe; die Schräglänge verbindet LV95 und LN02.
 * Die Genauigkeit hängt von der Zoomstufe und der Oberfläche ab.
 * @module geoprocessing/measureTool
 */

/** Ebene Länge in LV95 (m). */
export function planarLength(points, closed = false) {
  let length = 0;
  const list = closed ? [...points, points[0]] : points;
  for (let i = 1; i < list.length; i += 1)
    length += Math.hypot(list[i].east - list[i - 1].east, list[i].north - list[i - 1].north);
  return length;
}

/** Ebene Fläche in LV95 (m², Gauss'sche Trapezformel). */
export function planarArea(points) {
  let sum = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.east * b.north - b.east * a.north;
  }
  return Math.abs(sum) / 2;
}

/** Länge entlang der Geodäten auf dem WGS 84-Ellipsoid (m). */
export function geodesicLength(points) {
  let length = 0;
  for (let i = 1; i < points.length; i += 1) {
    const geodesic = new Cesium.EllipsoidGeodesic(
      Cesium.Cartographic.fromDegrees(points[i - 1].lon, points[i - 1].lat),
      Cesium.Cartographic.fromDegrees(points[i].lon, points[i].lat),
      Cesium.Ellipsoid.WGS84,
    );
    length += geodesic.surfaceDistance;
  }
  return length;
}

/** Schräglänge aus LV95 und LN02 (m), null ohne Höhen. */
export function slopeLength(points) {
  let length = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (a.ln02 === null || b.ln02 === null) return null;
    length += Math.hypot(b.east - a.east, b.north - a.north, b.ln02 - a.ln02);
  }
  return length;
}

/** Azimut A→B bezüglich Gitternord LV95, in gon und Grad. */
export function gridAzimuth(a, b) {
  const rad = Math.atan2(b.east - a.east, b.north - a.north);
  const deg = ((rad * 180) / Math.PI + 360) % 360;
  return { deg, gon: (deg * 400) / 360 };
}

const metres = (value, digits = 2) =>
  `${formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits })} m`;

/**
 * Die Messwerte als Zeilen {label, hint, value}.
 * @param {'line'|'polygon'} mode
 */
export function measureRows(points, mode) {
  if (mode === 'polygon') {
    if (points.length < 3) return [];
    const area = planarArea(points);
    return [
      {
        label: t('Area'),
        hint: t('planar · CH1903+ / LV95 (EPSG:2056)'),
        value: `${formatNumber(area, { maximumFractionDigits: 1 })} m² · ${formatNumber(area / 1e4, { maximumFractionDigits: 3 })} ha · ${formatNumber(area / 1e6, { maximumFractionDigits: 4 })} km²`,
      },
      {
        label: t('Perimeter'),
        hint: t('planar · CH1903+ / LV95 (EPSG:2056)'),
        value: metres(planarLength(points, true)),
      },
      { label: t('Vertices'), hint: '', value: String(points.length) },
    ];
  }
  if (points.length < 2) return [];
  const a = points[0];
  const b = points.at(-1);
  const rows = [
    {
      label: t('Length'),
      hint: t('planar · CH1903+ / LV95 (EPSG:2056)'),
      value: metres(planarLength(points)),
    },
    {
      label: t('Length'),
      hint: t('geodesic · WGS 84 ellipsoid (EPSG:4326)'),
      value: metres(geodesicLength(points)),
    },
  ];
  const slope = slopeLength(points);
  if (slope !== null)
    rows.push({
      label: t('Slope length'),
      hint: t('LV95 (EPSG:2056) + LN02 (EPSG:5728)'),
      value: metres(slope),
    });
  if (a.ln02 !== null && b.ln02 !== null)
    rows.push(
      { label: t('Height at A'), hint: t('LN02 (EPSG:5728), surface of the 3D scene'), value: metres(a.ln02) },
      { label: t('Height at B'), hint: t('LN02 (EPSG:5728), surface of the 3D scene'), value: metres(b.ln02) },
      {
        label: t('Height difference B − A'),
        hint: 'LN02 (EPSG:5728)',
        value: `${b.ln02 - a.ln02 > 0 ? '+' : ''}${metres(b.ln02 - a.ln02)}`,
      },
    );
  const azimuth = gridAzimuth(a, b);
  rows.push(
    {
      label: t('Azimuth A → B'),
      hint: t('grid north · CH1903+ / LV95 (EPSG:2056)'),
      value: `${formatNumber(azimuth.gon, { minimumFractionDigits: 4, maximumFractionDigits: 4 })} gon · ${formatNumber(azimuth.deg, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}°`,
    },
    {
      label: 'A',
      hint: 'E / N · LV95 (EPSG:2056)',
      value: `${formatNumber(a.east, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} / ${formatNumber(a.north, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    },
    {
      label: 'B',
      hint: 'E / N · LV95 (EPSG:2056)',
      value: `${formatNumber(b.east, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} / ${formatNumber(b.north, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    },
    { label: t('Vertices'), hint: '', value: String(points.length) },
  );
  return rows;
}

export function initMeasureTool({ viewer, publish, connect, toast = () => {} }) {
  let destroyed = false;
  let state = null;
  let sketch = null;
  let removeResult = null;

  function present() {
    if (destroyed) return;
    if (!state) {
      publish(null);
      return;
    }
    const outsideSwiss = state.points.some((point) => !point.swiss);
    publish({
      open: true,
      mode: state.mode,
      measuring: Boolean(sketch),
      rows: outsideSwiss ? [] : measureRows(state.points, state.mode),
      note: outsideSwiss
        ? t('LV95 and LN02 are only defined in Switzerland and Liechtenstein.')
        : sketch
          ? t('Click the vertices; double-click or Enter finishes, Esc cancels.')
          : t('Accuracy depends on the zoom level and the surface clicked (Google 3D or swisstopo terrain).'),
    });
  }

  function clearResult() {
    removeResult?.();
    removeResult = null;
  }

  function begin() {
    if (!state) return;
    sketch?.cancel();
    clearResult();
    state.points = [];
    sketch = startSketch({
      viewer,
      owner: 'measure',
      mode: state.mode,
      color: '#2f96e0',
      onChange: (points, floating) => {
        if (!state) return;
        state.points = floating ? [...points, floating] : points;
        present();
      },
      onDone: (points) => {
        sketch = null;
        if (!state) return;
        state.points = points;
        removeResult =
          state.mode === 'line'
            ? showResultLine(viewer, points, { color: '#2f96e0' })
            : showResultArea(viewer, points);
        present();
      },
      onCancel: () => {
        sketch = null;
        if (state) state.points = [];
        present();
      },
    });
    if (!sketch)
      toast(
        t('{owner} is using the pointer — close it first.', {
          owner: translateKnown(pointerOwnerName(pointerOwner())),
        }),
      );
    present();
  }

  function showResultArea(target, points) {
    const color = Cesium.Color.fromCssColorString('#2f96e0');
    const entity = target.entities.add({
      polygon: {
        hierarchy: new Cesium.PolygonHierarchy(points.map((point) => point.position)),
        material: color.withAlpha(0.25),
        classificationType: Cesium.ClassificationType.BOTH,
      },
      polyline: {
        positions: [...points, points[0]].map((point) => point.position),
        width: 3,
        material: color,
        clampToGround: true,
      },
    });
    return () => target.entities.remove(entity);
  }

  function open(mode = 'line') {
    state ||= { mode, points: [] };
    state.mode = mode === 'polygon' ? 'polygon' : 'line';
    begin();
  }

  function close() {
    sketch?.cancel();
    sketch = null;
    clearResult();
    state = null;
    present();
  }

  /**
   * Aus der 2D-Karte (map2d/map2dView.js): die Punkte einer dort fertig
   * gezeichneten Strecke bzw. Fläche übernehmen. Ohne 3D-Szene gibt es keine
   * Höhen: Längen, Fläche und Azimut, aber keine Höhendifferenz.
   * @param {Array<[number, number]>} coordinates [Länge, Breite] in Grad
   */
  function measureLonLat(coordinates) {
    if (!state || !Array.isArray(coordinates)) return false;
    sketch?.cancel();
    sketch = null;
    clearResult();
    state.points = coordinates
      .filter(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat))
      .map(([lon, lat]) => ({ ...sketchPoint(Cesium.Cartesian3.fromDegrees(lon, lat, 0)), height: null, ln02: null }));
    present();
    return true;
  }

  const disconnect = connect({
    openMeasure: () => open(state?.mode || 'line'),
    setMeasureMode: (mode) => open(mode),
    restartMeasure: begin,
    closeMeasure: close,
  });
  const offLocale = onLocaleChange(present);
  publish(null);

  return {
    open,
    close,
    measureLonLat,
    destroy() {
      if (destroyed) return;
      close();
      destroyed = true;
      disconnect?.();
      offLocale?.();
    },
  };
}
