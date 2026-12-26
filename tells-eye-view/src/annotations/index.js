import { createAnnotationEngine } from './annotationEngine.js';
import { createHybridAnnotationRenderer } from './hybridAnnotationRenderer.js';

/**
 * A renderer that leaves the hand-drawn marks alone: features/ draws them with
 * their symbology, on the globe and in the 2D map.
 */
export function withoutManualMarks(renderer) {
  return {
    ...renderer,
    add: (anno, options) => (anno.manual ? undefined : renderer.add(anno, options)),
    update: (anno, options) => (anno.manual ? undefined : renderer.update(anno, options)),
    remove: (anno) => (anno.manual ? undefined : renderer.remove(anno)),
    sync: (marks) => renderer.sync(new Map([...marks].filter(([, anno]) => !anno.manual))),
  };
}

/**
 * Initialize the map-annotation engine and expose it for the voice agent and
 * for manual/dev use via `window.__gevAnnotations`.
 *
 * This module is the single swap point between annotation rendering strategies.
 * This branch (Direction C) uses the HYBRID renderer: world-space draping for
 * footprints + screen-space SVG for callouts/rings/arrows. The engine, resolver,
 * and voice tool wiring are identical to the other two branches.
 */
export function initAnnotations({
  viewer,
  tileset = null,
  placeSearch,
  resolver,
  drawManual = true,
}) {
  // World-space footprint draping; clamped marks can use the photoreal tiles.
  if (tileset) {
    try {
      tileset.enableCollision = true;
    } catch {
      /* older tileset */
    }
  }
  const hybrid = createHybridAnnotationRenderer(viewer);
  const renderer = drawManual ? hybrid : withoutManualMarks(hybrid);
  const engine = createAnnotationEngine({
    viewer,
    renderer,
    placeSearch,
    resolveTarget: resolver?.resolveAnnotationTarget,
  });
  window.__gevAnnotations = engine;
  return engine;
}
