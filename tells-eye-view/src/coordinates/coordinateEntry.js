import * as Cesium from 'cesium';
import { onLocaleChange, t } from '../i18n/index.js';
import { flyToLandmark } from '../locations.js';
import { zoomFlatMapTo } from '../ui/zoomToLayer.js';
import { COORDINATE_SYSTEMS, parseCoordinates } from './coordinateInput.js';

/**
 * @file Abfrage ▸ Koordinaten: ein Dialog für Koordinaten in WGS84, LV95 oder
 * LV03; nach "Hinfliegen" fliegt die Kamera zum Punkt und markiert ihn.
 * Die Prüfung und Umrechnung liegt in `coordinateInput.js`.
 * @module coordinates/coordinateEntry
 */

/** Schrägdistanz (m) und Neigung (°) der Kamera über dem Zielpunkt. */
const VIEW_RANGE = 1200;
const VIEW_PITCH = -50;

/** Meter mit Schweizer Tausendertrennung (2'600'000). */
const swissMetres = (value) =>
  Math.round(value)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, "'");

/**
 * @param {object} options
 * @param {Cesium.Viewer} options.viewer
 * @param {{runImmediateNavigation?: Function}} [options.navigation] Shell.
 * @param {object} [options.ground] Bodenhöhen-Dienst für `flyToLandmark`.
 * @param {(point: {lon: number, lat: number}|null) => void} [options.markFlatMap] Punkt in der 2D-Karte markieren.
 * @param {(view: object|null) => void} options.publish
 * @param {(actions: object) => () => void} options.connect
 */
export function initCoordinateEntry({ viewer, navigation, ground, markFlatMap = () => {}, publish, connect }) {
  let destroyed = false;
  let state = null;
  let marker = null;

  const emptyValues = () =>
    Object.fromEntries(Object.keys(COORDINATE_SYSTEMS).map((id) => [id, {}]));

  /** Vorgabe: LV95 (Tell’s Auge ist die einzige Ansicht). */
  const defaultSystem = () => 'lv95';

  function present() {
    if (destroyed) return;
    if (!state?.open) {
      publish(null);
      return;
    }
    const spec = COORDINATE_SYSTEMS[state.system];
    const values = state.values[state.system];
    publish({
      open: true,
      system: state.system,
      systems: Object.entries(COORDINATE_SYSTEMS).map(([id, system]) => ({
        id,
        label: t(system.label),
        epsg: system.epsg,
      })),
      fields: spec.fields.map((field) => ({
        id: field.id,
        label: t(field.label),
        example: field.example,
        value: values[field.id] ?? '',
        invalid: state.error?.field === field.id,
      })),
      note:
        state.system === 'lv03'
          ? t('LV03 is converted with the official approximation (+2 000 000 / +1 000 000 m); without FINELTRA it can be off by about 1–2 m.')
          : state.system === 'lv95'
            ? t('LV95 with LN02 heights, converted with the swisstopo formulas (REFRAME-checked).')
            : t('Decimal degrees, e.g. 46.9480 and 7.4474. South and west are negative.'),
      error: state.error?.text ?? null,
      result: state.result ?? null,
    });
  }

  function removeMarker() {
    if (marker) {
      viewer.entities.remove(marker);
      markFlatMap(null);
    }
    marker = null;
  }

  /** Ein Punkt an der Stelle (ohne Beschriftung: die steht im Dialog). */
  function setMarker(result) {
    removeMarker();
    const position = Cesium.Cartesian3.fromDegrees(result.lon, result.lat, result.height ?? 0);
    marker = viewer.entities.add({
      id: 'coordinate-entry:marker',
      position,
      point: {
        pixelSize: 11,
        color: Cesium.Color.fromCssColorString('#ff7a00'),
        outlineColor: Cesium.Color.WHITE,
        outlineWidth: 2,
        heightReference:
          result.height === null ? Cesium.HeightReference.CLAMP_TO_GROUND : Cesium.HeightReference.NONE,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });
    markFlatMap(result);
    viewer.scene.requestRender?.();
  }

  /** Die Kamera zum Punkt: mit Höhe genau dorthin, sonst auf das Gelände. */
  function fly(result) {
    // Auf der 2D-Karte dort bleiben und zum Punkt zoomen.
    if (zoomFlatMapTo(result.lat, result.lon, VIEW_RANGE / 2)) return { targetPosition: Cesium.Cartesian3.fromDegrees(result.lon, result.lat) };
    if (result.height === null)
      return flyToLandmark(viewer, result.lat, result.lon, {
        range: VIEW_RANGE,
        pitch: VIEW_PITCH,
        heading: 0,
        buildingHeight: 0,
        ground,
      });
    const target = Cesium.Cartesian3.fromDegrees(result.lon, result.lat, result.height);
    viewer.camera.cancelFlight?.();
    viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(target, 0), {
      offset: new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(VIEW_PITCH), VIEW_RANGE),
      duration: 2.5,
    });
    return { targetPosition: target };
  }

  /** Text zum Punkt (Bestätigung im Dialog). */
  function describe(result) {
    if (state.system === 'wgs84')
      return `${result.lat.toFixed(5)}°, ${result.lon.toFixed(5)}° (WGS 84)`;
    const values = state.values[state.system];
    const height = values.height?.trim() ? ` · H ${values.height.trim()} m LN02` : '';
    return state.system === 'lv03'
      ? `y ${swissMetres(result.east - 2_000_000)} / x ${swissMetres(result.north - 1_000_000)} (LV03)${height}`
      : `E ${swissMetres(result.east)} / N ${swissMetres(result.north)} (LV95)${height}`;
  }

  function go() {
    if (!state?.open) return;
    const result = parseCoordinates(state.system, state.values[state.system]);
    if (!result.ok) {
      const params = Object.fromEntries(
        Object.entries(result.params || {}).map(([key, value]) => [
          key,
          typeof value === 'number' && Math.abs(value) >= 10_000 ? swissMetres(value) : value,
        ]),
      );
      state.error = { field: result.field, text: t(result.message, params) };
      state.result = null;
      present();
      return;
    }
    state.error = null;
    const text = describe(result);
    try {
      const run = () => fly(result);
      const started =
        typeof navigation?.runImmediateNavigation === 'function'
          ? navigation.runImmediateNavigation('location', run)
          : run();
      if (started === false) {
        state.error = { field: null, text: t('The camera cannot fly there right now (e.g. in cockpit view).') };
        present();
        return;
      }
      setMarker(result);
      state.result = t('Flying to {point}.', { point: text });
    } catch (error) {
      console.warn('[Koordinaten] Flug fehlgeschlagen:', error);
      state.error = { field: null, text: t('The flight could not start.') };
    }
    present();
  }

  const actions = {
    toggleCoordinateEntry() {
      if (state?.open) actions.closeCoordinateEntry();
      else actions.openCoordinateEntry();
    },
    openCoordinateEntry() {
      state = {
        open: true,
        system: state?.system ?? defaultSystem(),
        values: state?.values ?? emptyValues(),
        error: null,
        result: null,
      };
      present();
    },
    closeCoordinateEntry() {
      if (!state) return;
      state.open = false;
      removeMarker();
      present();
    },
    /** `{system}` wechselt das Bezugssystem, `{field, value}` setzt ein Feld. */
    setCoordinateEntry(change = {}) {
      if (!state?.open) return;
      if (change.system && COORDINATE_SYSTEMS[change.system]) state.system = change.system;
      if (change.field) state.values[state.system][change.field] = String(change.value ?? '');
      state.error = null;
      present();
    },
    goToCoordinates: go,
  };

  const disconnect = connect(actions);
  const offLocale = onLocaleChange(() => present());
  present();

  return {
    ...actions,
    destroy() {
      if (destroyed) return;
      removeMarker();
      destroyed = true;
      disconnect?.();
      offLocale?.();
      publish(null);
    },
  };
}
