import * as Cesium from 'cesium';

/**
 * @file Swipe: welcher eingeschaltete Layer auf welcher Seite der Trennlinie
 * liegt. Das Werkzeug (swipeTool.js) setzt die Seiten; der Globus, die
 * Punktwolken und die 2D-Karte (map2d/map2dView.js) lesen sie hier.
 *
 * Seiten: `left`, `right`, `both` (beidseits, auch ohne Swipe) und `none`
 * (auf keiner Seite angehakt, also ausgeblendet).
 * @module geoprocessing/swipeSides
 */

/** @type {{governed: Set<string>, left: Set<string>, right: Set<string>, extras: Array<{layer: object, side: string}>, x: () => number}|null} */
let current = null;
const listeners = new Set();

export const swipeSides = () => current;

export function setSwipeSides(next) {
  if (!next && !current) return;
  current = next;
  for (const listener of [...listeners]) listener();
}

/** Bei neuer Aufteilung und beim Ziehen der Linie; gibt das Abmelden zurück. */
export function onSwipeSides(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function swipeSideOf(layerId) {
  if (!current?.governed.has(layerId)) return 'both';
  const left = current.left.has(layerId);
  const right = current.right.has(layerId);
  if (left && right) return 'both';
  return left ? 'left' : right ? 'right' : 'none';
}

const DIRECTION = { left: -1, right: 1, both: 0, none: 0 };
/** Für Shader: −1 links, 1 rechts, 0 beidseits, 2 ausgeblendet. */
export const swipeShaderSide = (layerId) => {
  const side = swipeSideOf(layerId);
  return side === 'none' ? 2 : DIRECTION[side];
};
/** Cesium-`SplitDirection` einer Seite. */
export const splitDirectionOf = (side) =>
  side === 'left' ? Cesium.SplitDirection.LEFT : side === 'right' ? Cesium.SplitDirection.RIGHT : Cesium.SplitDirection.NONE;

// ── Flächen und Linien auf dem Globus ──
// Cesium teilt Bilder, Punkte und Texte selbst; Flächen und Linien brauchen
// ein Material, das jenseits der Trennlinie nichts malt.
const MATERIAL = 'GevSwipeColor';
let registered = false;
function registerMaterial() {
  if (registered) return;
  registered = true;
  Cesium.Material._materialCache.addMaterial(MATERIAL, {
    fabric: {
      type: MATERIAL,
      uniforms: { color: new Cesium.Color(1, 1, 1, 1), side: 0 },
      source: `czm_material czm_getMaterial(czm_materialInput materialInput) {
  if (side * (gl_FragCoord.x - czm_splitPosition) < 0.0) discard;
  czm_material material = czm_getDefaultMaterial(materialInput);
  material.diffuse = czm_gammaCorrect(color.rgb);
  material.alpha = color.a;
  return material;
}`,
    },
    translucent: () => true,
  });
}

/** Farbe wie das ursprüngliche Material, aber nur auf einer Seite (Strichmuster wird durchgezogen). */
class SwipeMaterialProperty {
  constructor(inner, side) {
    registerMaterial();
    this.inner = inner;
    this.side = side;
    this.definitionChanged = new Cesium.Event();
  }
  get isConstant() {
    return true;
  }
  getType() {
    return MATERIAL;
  }
  getValue(time, result = {}) {
    const color = this.inner?.color ?? this.inner?.evenColor;
    result.color = color?.getValue?.(time) ?? Cesium.Color.WHITE;
    result.side = this.side;
    return result;
  }
  equals(other) {
    return this === other || (other instanceof SwipeMaterialProperty && other.inner === this.inner && other.side === this.side);
  }
}

/** Ursprünglicher Zustand der geteilten Objekte. */
const originals = new WeakMap();

/** Ein Cesium-Objekt (Entity) auf eine Seite legen; `both` stellt es wieder her. */
export function setEntitySide(entity, side) {
  let saved = originals.get(entity);
  if (!saved) {
    if (side === 'both') return;
    saved = { side: 'both', show: entity.show, polygon: entity.polygon?.material, polyline: entity.polyline?.material };
    originals.set(entity, saved);
  }
  if (saved.side === side) return;
  saved.side = side;
  entity.show = side === 'none' ? false : saved.show;
  const split = side === 'left' || side === 'right';
  for (const kind of ['polygon', 'polyline'])
    if (entity[kind]) entity[kind].material = split ? new SwipeMaterialProperty(saved[kind], DIRECTION[side]) : saved[kind];
  for (const kind of ['billboard', 'point', 'label']) if (entity[kind]) entity[kind].splitDirection = splitDirectionOf(side);
  if (side === 'both') originals.delete(entity);
}
