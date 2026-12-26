import { createGlobeSurface } from './surface.js';

/**
 * @file Ein Canvas über der Karte (Globus und 2D-Karte) für alles, was am
 * Bildschirm gemalt wird: Beschriftungen, Selektion und die Griffe beim
 * Editieren. Er nimmt keine Mausereignisse an und liegt unter den Panes.
 * @module features/overlay
 */

export function createMapOverlay({ viewer, map2d = null, documentRef = globalThis.document }) {
  const globe = createGlobeSurface(viewer);
  const canvas = documentRef.createElement('canvas');
  canvas.className = 'gev-feature-overlay';
  canvas.setAttribute('aria-hidden', 'true');
  viewer.container.appendChild(canvas);
  const context = canvas.getContext?.('2d') ?? null;
  const painters = [];
  let dirty = false;
  let destroyed = false;

  const surface = () => (map2d?.active ? map2d.surface() || globe : globe);

  function paint(own) {
    if (destroyed || !context || surface() !== own) return;
    const wanted = painters.filter((painter) => painter.active());
    if (!wanted.length && !dirty) return;
    const width = viewer.container.clientWidth;
    const height = viewer.container.clientHeight;
    const ratio = globalThis.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    dirty = wanted.length > 0;
    own.beginFrame?.();
    for (const painter of wanted) {
      context.save();
      try {
        painter.paint(context, own, { width, height });
      } catch (error) {
        console.warn('[Features] overlay failed:', error);
      }
      context.restore();
    }
  }

  const offGlobe = globe.onFrame(() => paint(globe));
  const off2d = map2d?.onFrame?.(() => paint(map2d.surface())) || (() => {});

  return {
    surface,
    globe,
    /** @param {{active: () => boolean, paint: (ctx, surface, size) => void}} painter */
    addPainter(painter) {
      painters.push(painter);
      return () => painters.splice(painters.indexOf(painter), 1);
    },
    /** Neu malen (die Karte rendert nur auf Anfrage). */
    refresh() {
      surface().requestFrame();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      offGlobe();
      off2d();
      globe.destroy();
      canvas.remove();
    },
  };
}

/** Kanten zwischen zwei Stützpunkten unterteilen, damit sie dem Gelände folgen. */
export function screenLine(surface, coords, { closed = false, pieces = 1 } = {}) {
  const out = [];
  const list = closed ? [...coords, coords[0]] : coords;
  for (let i = 0; i < list.length; i += 1) {
    if (i && pieces > 1) {
      const [a, b] = [list[i - 1], list[i]];
      for (let k = 1; k < pieces; k += 1) out.push(surface.toScreen([a[0] + ((b[0] - a[0]) * k) / pieces, a[1] + ((b[1] - a[1]) * k) / pieces]));
    }
    out.push(surface.toScreen(list[i]));
  }
  return out;
}

/** Eine Punktfolge zeichnen; Lücken (hinter dem Horizont) unterbrechen sie. */
export function tracePath(context, points) {
  let open = false;
  for (const point of points) {
    if (!point) {
      open = false;
      continue;
    }
    if (open) context.lineTo(point.x, point.y);
    else context.moveTo(point.x, point.y);
    open = true;
  }
}
