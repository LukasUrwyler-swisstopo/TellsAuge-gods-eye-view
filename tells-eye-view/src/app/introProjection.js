/**
 * @file Nach dem Intro von selbst in die 2D-Karte (LV95): Aus der Schrägansicht
 * kreist die Kamera ohne Halt um den Aletschgletscher, steigt dabei immer
 * steiler und steht am Schluss senkrecht, Gitternord oben (Vorgabe von Lukas,
 * 2026-12-27). Dann blendet die 2D-Karte darüber.
 *
 * Damit das Bild dabei nicht springt, endet der Flug genau auf Mitte, Massstab
 * (Kachelstufe von swisstopo) und Drehung der 2D-Karte. Gegen Schluss wird das
 * Gelände flach (Überhöhung → 0): So verschiebt das Relief keine Bildpunkte mehr,
 * wie in einem Orthofoto. (Weiter weg mit kleinem Öffnungswinkel ginge auch, die
 * Karte wechselt in grosser Höhe aber den Untergrund.)
 *
 * Wer klickt, scrollt oder tippt, bleibt auf dem Globus.
 * @module app/introProjection
 */
import * as Cesium from 'cesium';
import { wgs84ToLv95 } from '../data/lv95.js';
import { lookTarget } from './loaderIntro.js';

const INTERRUPTS = ['pointerdown', 'wheel', 'keydown', 'touchstart'];
const { Cartesian2, Cartesian3, Cartographic, Matrix4, Transforms } = Cesium;
const TAU = 2 * Math.PI;
/** Überhöhung des Geländes am Schluss (0 wäre für Cesium eine Division durch null). */
const FLAT = 0.001;
const EARTH_RADIUS_M = 6_378_137;

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smooth = (x) => {
  const t = clamp01(x);
  return t * t * t * (t * (6 * t - 15) + 10);
};

/** Azimut von Gitternord LV95 gegen geografisch Nord (rad, im Uhrzeigersinn). */
export function gridNorthAzimuth(lon, lat) {
  const [e0, n0] = wgs84ToLv95(lon, lat);
  const [e1, n1] = wgs84ToLv95(lon, lat + 0.001);
  return -Math.atan2(e1 - e0, n1 - n0);
}

/**
 * Der Weg um den Gletscher: Azimut und Neigung zu `t` 0…1. Gedreht wird gegen
 * den Uhrzeigersinn bis Nord, also aus 302° um rund 300°.
 * @param {{heading: number, pitch: number, roll: number}} from (rad)
 * @param {number} north Azimut am Schluss (rad)
 */
export function circlePath(from, north) {
  let turn = (((from.heading - north) % TAU) + TAU) % TAU;
  // Fast schon Nord: eine ganze Runde, sonst sähe man kein Kreisen.
  if (turn < TAU / 4) turn += TAU;
  return (t) => {
    const x = clamp01(t);
    // Rasch in Fahrt kommen, lange auslaufen.
    const round = smooth(x ** 0.85);
    return {
      heading: from.heading - turn * round,
      pitch: from.pitch + (-Math.PI / 2 - from.pitch) * smooth(x),
      roll: from.roll * (1 - round),
      flat: smooth((x - 0.5) / 0.48),
    };
  };
}

/** Blickrichtung und "oben" (Ost, Nord, Höhe) aus Azimut, Neigung, Rollung. */
export function viewAxes({ heading, pitch, roll }) {
  const [sh, ch, sp, cp] = [Math.sin(heading), Math.cos(heading), Math.sin(pitch), Math.cos(pitch)];
  const direction = [cp * sh, cp * ch, sp];
  const upright = [-sp * sh, -sp * ch, cp];
  const right = [ch, -sh, 0];
  return { direction, up: upright.map((value, k) => value * Math.cos(roll) + right[k] * Math.sin(roll)) };
}

/** Die Kamera jetzt, bezogen auf den Punkt in ihrer Bildmitte. */
function startOf(viewer) {
  const { camera, scene } = viewer;
  const canvas = scene.canvas;
  const [width, height] = [canvas.clientWidth || canvas.width, canvas.clientHeight || canvas.height];
  const ray = camera.getPickRay(new Cartesian2(width / 2, height / 2));
  let target = ray && scene.globe?.pick?.(ray, scene);
  if (!target) {
    const { lat, lon } = lookTarget();
    target = Cartesian3.fromDegrees(lon, lat, 2200);
  }
  const frame = Transforms.eastNorthUpToFixedFrame(target);
  const inverse = Matrix4.inverseTransformation(frame, new Matrix4());
  const local = (vector) => {
    const v = Matrix4.multiplyByPointAsVector(inverse, vector, new Cartesian3());
    return [v.x, v.y, v.z];
  };
  const distance = Cartesian3.distance(camera.positionWC, target);
  const direction = local(camera.directionWC);
  const up = local(camera.upWC);
  const heading = Math.atan2(direction[0], direction[1]);
  const pitch = Math.asin(Math.max(-1, Math.min(1, direction[2])));
  const dot = (a, b) => a.reduce((sum, value, k) => sum + value * b[k], 0);
  const roll = Math.atan2(dot(up, [Math.cos(heading), -Math.sin(heading), 0]), dot(up, viewAxes({ heading, pitch, roll: 0 }).up));
  const place = Cartographic.fromCartesian(target);
  return { frame, distance, angles: { heading, pitch, roll }, longest: Math.max(width, height), lon: Cesium.Math.toDegrees(place.longitude), lat: Cesium.Math.toDegrees(place.latitude), ground: place.height };
}

/**
 * @param {object} options
 * @param {object} options.viewer Cesium-Viewer
 * @param {object} options.map2d Schnittstelle der 2D-Karte (map2d/map2dView.js)
 * @param {AbortSignal} [options.signal]
 * @param {EventTarget} [options.input] woher Eingaben kommen
 * @returns {Promise<boolean>} true, wenn die 2D-Karte gezeigt wird
 */
export async function playProjectionChange({ viewer, map2d, signal = null, input = globalThis.window, flySeconds = 7, fadeMs = 900, settleMs = 4000 }) {
  let stopped = Boolean(signal?.aborted);
  let wake = null;
  const stop = () => {
    stopped = true;
    wake?.();
  };
  for (const type of INTERRUPTS) input.addEventListener(type, stop, { capture: true, passive: true });
  signal?.addEventListener('abort', stop, { once: true });
  const { camera, scene } = viewer;
  const { fov } = camera.frustum;
  const relief = scene.verticalExaggeration;
  const base = scene.verticalExaggerationRelativeHeight;
  try {
    if (stopped || map2d.active) return false;
    const start = startOf(viewer);
    const from = (2 * start.distance * Math.tan(fov / 2)) / start.longest;
    const resolution = map2d.swissResolution(from);
    // Am Boden auf dieser Höhe ist ein Meter im Gitter etwas mehr als ein Meter.
    const to = resolution * (1 + start.ground / EARTH_RADIUS_M);
    const path = circlePath(start.angles, gridNorthAzimuth(start.lon, start.lat));
    // Flach wird es auf der Höhe der Bildmitte.
    if (relief === 1) scene.verticalExaggerationRelativeHeight = start.ground;
    const show = (t) => {
      const at = path(t);
      const { direction, up } = viewAxes(at);
      const metres = from * (to / from) ** smooth(t);
      const distance = (metres * start.longest) / 2 / Math.tan(fov / 2);
      const world = (v) => Matrix4.multiplyByPointAsVector(start.frame, new Cartesian3(...v), new Cartesian3());
      scene.verticalExaggeration = relief + (FLAT - relief) * at.flat;
      camera.setView({
        destination: Matrix4.multiplyByPoint(start.frame, new Cartesian3(...direction.map((value) => -value * distance)), new Cartesian3()),
        orientation: { direction: world(direction), up: world(up) },
      });
      scene.requestRender?.();
    };
    let progress = 0;
    let last = null;
    while (progress < 1 && !stopped) {
      const now = await new Promise((resolve) => requestAnimationFrame(resolve));
      if (stopped || map2d.active) break;
      // Stockt der Browser beim Laden, geht es ohne Sprung weiter.
      progress = Math.min(1, progress + Math.min(0.2, last === null ? 0 : (now - last) / 1000) / flySeconds);
      last = now;
      show(progress);
    }
    if (stopped || map2d.active) return false;
    const { element } = map2d;
    element.style.opacity = '0';
    if (!map2d.choose('lv95', { auto: true, view: { center: { lon: start.lon, lat: start.lat }, metersPerPixel: resolution, ground: start.ground } })) {
      element.style.opacity = '';
      return false;
    }
    // Erst laden, dann überblenden: sonst sähe man eine leere Karte.
    let timer = null;
    await Promise.race([
      map2d.settled(),
      new Promise((resolve) => {
        wake = resolve;
        timer = setTimeout(resolve, settleMs);
      }),
    ]);
    clearTimeout(timer);
    element.style.opacity = '';
    if (!stopped) await element.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: fadeMs, easing: 'ease-in-out' })?.finished.catch(() => null);
    return true;
  } finally {
    if (!viewer.isDestroyed?.()) {
      scene.verticalExaggeration = relief;
      scene.verticalExaggerationRelativeHeight = base;
      scene.requestRender?.();
    }
    for (const type of INTERRUPTS) input.removeEventListener(type, stop, { capture: true });
    signal?.removeEventListener('abort', stop);
  }
}
