import * as Cesium from 'cesium';
import { msg, t } from '../i18n/index.js';
import {
  SWISSTOPO_OVERLAYS,
  SWISSTOPO_WMTS_BOUNDS,
  swisstopoTileUrl,
} from '../data/swisstopoOverlays.js';
import { inSwissAutoZone } from './swissTerrainModel.js';
import { alpsInView } from './alpsZone.js';
import { BASEMAP_THUMBS } from './catalog.js';

/**
 * @file Basemap-Auswahl für das Contents Pane.
 *
 * Zwei Dinge über der Kartensteuerung (`MapSourceController`):
 *
 * 1. Vorgabe ist Google 3D, ausser die Alpen sind im Bild (so die
 *    Startansicht am Aletschgletscher): dann swisstopo 3D (`selectDefault`).
 *    "swisstopo 3D" – Globus mit dem Gelände von swisstopo und SWISSIMAGE als
 *    Orthofoto – ist nur wählbar, solange die Kamera über der Schweiz ist und
 *    die Schweiz das Bild füllt (`inSwissAutoZone`). Verlässt die Kamera die
 *    Schweiz, kehrt die vorherige Basemap zurück; die Wahl gilt bis zum
 *    Neuladen und greift wieder, sobald die Schweiz erneut im Bild ist.
 *    Von selbst gilt swisstopo 3D, sobald ein Teil der Alpen im Bild ist
 *    (`alpsZone.js`): dort ist swisstopo 3D besser, in Städten und Dörfern
 *    Google 3D. Die Layer der Gruppe "swisstopo" schalten nicht mehr um
 *    (Vorgabe von Lukas, 2026-11-30); nur Swipe braucht den Globus und
 *    fordert ihn an (`requestAutoSwiss`), danach kehrt Google 3D zurück
 *    (`releaseAutoSwiss`), sofern niemand die Basemap inzwischen von Hand
 *    gewählt hat. Gewechselt wird nur beim Übergang (Alpen kommen ins Bild bzw.
 *    verschwinden) und erst, wenn die Ansicht eine Sekunde stabil ist.
 *    Eine Wahl von Hand bleibt (`chosen`, Vorgabe von Lukas, 2026-12-28): Weder
 *    die Alpen noch ein Zoom auf einen Layer stellen sie um. Nur wo sie nichts
 *    zeigen kann, steht vorübergehend eine andere da (Schweizer Karten
 *    ausserhalb der Schweiz, Google 3D während Swipe) und sie kehrt zurück.
 * 2. "Dark Canvas" färbt die Basemap in dunkle Graustufen, ohne die Ebenen
 *    darüber anzufassen: auf dem Globus über die Bildeinstellungen der
 *    Grundebenen, auf Google 3D über einen Shader des Kachelsatzes. Von Hand
 *    eingeschaltet geht es nur von Hand aus; schaltet es "Zoom to Asset" ein
 *    (`requestAutoDarkCanvas`), geht es mit den so gezeigten Ebenen wieder
 *    aus (`releaseAutoDarkCanvas`, app/basemapAutomation.js).
 * @module maps/basemapControl
 */

export const SWISS_STACK_ID = 'swisstopo';
const POLL_MS = 500;
/** Rang unter allen Schweizer Ebenen (siehe `swissImageryOrder.js`). */
const BASE_ORTHO_RANK = -1;
/** Reihenfolge im Contents Pane; was nicht verfügbar ist, entfällt (Bing nicht gelistet). */
const LISTED = ['photoreal', SWISS_STACK_ID, 'swisstopo-lk-color', 'esri-imagery', 'osm'];
/**
 * Karten nur der Schweiz: sonst wäre die Erde weiss. Verlässt die Kamera die
 * Schweiz (z.B. "Geoid" für die ganze Erde), gilt Google 3D; ist die Schweiz
 * wieder im Bild, kehrt die gewählte Karte zurück (Vorgabe von Lukas, 2026-12-28).
 */
const SWISS_MAPS = new Set(['swisstopo-lk-color', 'swisstopo-lk-gray', 'swissimage-2d', 'osm-ch']);
/** Kurzbeschreibung je Karte unter dem Namen. */
const DESCRIPTIONS = Object.freeze({
  photoreal: msg('Google Photorealistic 3D Tiles'),
  'swisstopo-lk-color': msg('National map of Switzerland, all scales (Switzerland only)'),
  'esri-imagery': msg('Satellite and aerial images worldwide (Esri World Imagery)'),
  osm: msg('OpenStreetMap: roads, places, land use'),
});

/** Graustufen der Basemap: dunkel, mit etwas mehr Kontrast, ohne Farbe. */
export const DARK_CANVAS_TONE = Object.freeze({
  saturation: 0,
  brightness: 0.42,
  contrast: 1.25,
  gamma: 1,
});
const TONE_KEYS = Object.keys(DARK_CANVAS_TONE);

/**
 * Cesium-Versionen, in denen der Shader unten auf die Grundtextur des
 * Kachelsatzes zugreifen darf (interne Namen, hier geprüft). In anderen
 * Versionen färbt er alles grau, auch draufgelegte Rasterebenen.
 */
const BASE_TEXTURE_VERSIONS = ['1.138'];

/**
 * Shader für Google 3D: die Grundtextur wird grau und dunkel; wo eine
 * draufgelegte Rasterebene die Farbe verändert hat, bleibt sie farbig.
 */
function darkCanvasShader() {
  const keepsOverlays = BASE_TEXTURE_VERSIONS.some((version) =>
    String(Cesium.VERSION).startsWith(version),
  );
  const tone = DARK_CANVAS_TONE;
  return new Cesium.CustomShader({
    fragmentShaderText: `
void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
  vec3 shown = material.diffuse;
  vec3 base = shown;
#if ${keepsOverlays ? 'defined(HAS_IMAGERY) && defined(HAS_BASE_COLOR_TEXTURE)' : '0'}
  base = getBaseColorFromTexture().rgb;
#endif
  // Wie die Bildeinstellungen einer Imagery-Ebene, im Anzeige-Farbraum.
  vec3 srgb = czm_linearToSrgb(base);
  float gray = dot(srgb, vec3(0.299, 0.587, 0.114)) * ${tone.brightness.toFixed(3)};
  gray = clamp(0.5 + (gray - 0.5) * ${tone.contrast.toFixed(3)}, 0.0, 1.0);
  vec3 canvas = czm_srgbToLinear(vec3(gray));
  float overlaid = smoothstep(0.0, 0.02, length(shown - base));
  material.diffuse = mix(canvas, shown, overlaid);
}`,
  });
}

/**
 * @param {object} options
 * @param {object} options.viewer Cesium-Viewer.
 * @param {object|null} [options.tileset] Google-3D-Kachelsatz (für Dark Canvas).
 * @param {object} options.controller Kartensteuerung (`MapSourceController`).
 * @param {(id: string) => Promise<unknown>} [options.select] Weg, eine Karte
 *   zu wählen, der auch Statusanzeige und Link nachführt.
 */
export function createBasemapControl({
  viewer,
  tileset = null,
  controller,
  select = (id) => controller.setStack(id),
  zone = inSwissAutoZone,
  createOrthoLayer = defaultOrthoLayer,
  createShader = darkCanvasShader,
  poll = POLL_MS,
  alps = alpsInView,
  alpsStablePolls = 2,
}) {
  const listeners = new Set();
  let destroyed = false;
  // Nichts wird über das Neuladen hinaus gemerkt: jede Sitzung beginnt mit
  // Google 3D, ohne Dark Canvas (Vorgabe von Lukas).
  /** "swisstopo 3D" ist gewählt (und greift, solange die Schweiz im Bild ist). */
  let swissPreferred = false;
  /** Die Basemap ist von Hand gewählt: Die Automatik lässt sie stehen. */
  let chosen = false;
  /** Zuletzt gemeldete Karte: Nur ein Wechsel ist eine Wahl, nicht jede Meldung. */
  let knownId = null;
  /** Die Wahl von swisstopo 3D stammt von einer Anforderung (Swipe), nicht von Hand. */
  let swissAuto = false;
  /** Zurück auf Google 3D, sobald ein laufender Kartenwechsel fertig ist. */
  let returnPending = false;
  /** Wer swisstopo 3D automatisch braucht (z.B. 'swipe'). */
  const autoSources = new Set();
  /** Alpen im Bild (bestätigt) und ob swisstopo 3D deshalb gewählt ist. */
  let alpsVisible = false;
  let alpsAuto = false;
  /** Letzte Messung und wie oft hintereinander (gegen Flackern beim Fliegen). */
  let alpsCandidate = null;
  let alpsStreak = 0;
  const seesAlps = () => {
    try {
      return Boolean(alps(viewer));
    } catch {
      return false;
    }
  };
  let darkCanvas = false;
  /** Dark Canvas ist an, weil "Zoom to Asset" es eingeschaltet hat. */
  let darkCanvasAuto = false;
  /** Die Basemap, die ausserhalb der Schweiz gilt. */
  let previousId = null;
  /** Schweizer Karte, die ausserhalb durch `standInId` ersetzt ist: {id, standInId}, oder null. */
  let awaySwissMap = null;
  let inside = false;
  let switching = false;
  /** Eigenes SWISSIMAGE-Orthofoto unter den Ebenen: { layer, collection }. */
  let ortho = null;
  let shader = null;
  let lastSignature = '';

  const render = () => viewer?.scene?.requestRender?.();
  const activeId = () => controller.getActiveId();
  /** Die Basemap ausserhalb der Schweiz, wenn keine gemerkt ist. */
  const fallbackId = () =>
    ['photoreal', 'esri-imagery', 'osm'].find((id) =>
      controller.isStackAvailable(id),
    ) || null;
  /** Wohin es nach Swipe zurückgeht: zur gewählten Basemap, sonst zur Vorgabe. */
  const returnId = () =>
    chosen && previousId && controller.isStackAvailable(previousId) ? previousId : fallbackId();

  // ── Dark Canvas ──────────────────────────────────────────────────────────
  function tone(layer) {
    if (!layer || layer.isDestroyed?.()) return;
    if (darkCanvas) {
      layer.gevCanvasOriginal ||= Object.fromEntries(
        TONE_KEYS.map((key) => [key, layer[key]]),
      );
      Object.assign(layer, DARK_CANVAS_TONE);
    } else if (layer.gevCanvasOriginal) {
      Object.assign(layer, layer.gevCanvasOriginal);
      layer.gevCanvasOriginal = null;
    }
  }
  function applyCanvas() {
    tone(controller.getBaseImageryLayer?.());
    tone(ortho?.layer);
    if (tileset && !tileset.isDestroyed?.()) {
      if (darkCanvas) {
        try {
          shader ||= createShader();
          if (tileset.customShader !== shader) tileset.customShader = shader;
        } catch (error) {
          console.warn('[Basemap] dark canvas shader unavailable:', error);
        }
      } else if (tileset.customShader === shader && shader) {
        tileset.customShader = undefined;
      }
    }
    render();
  }

  // ── SWISSIMAGE als Orthofoto der Basemap "swisstopo 3D" ──────────────────
  function syncOrtho() {
    const collection = viewer?.imageryLayers;
    const wanted =
      activeId() === SWISS_STACK_ID &&
      viewer?.scene?.globe?.show === true &&
      collection &&
      !collection.isDestroyed?.();
    if (!wanted) {
      if (ortho) {
        const { layer, collection: from } = ortho;
        ortho = null;
        if (!from.isDestroyed?.() && from.contains(layer)) from.remove(layer, true);
      }
      return;
    }
    if (ortho?.collection === collection && collection.contains(ortho.layer))
      return;
    try {
      const layer = createOrthoLayer();
      layer.gevSwissRank = BASE_ORTHO_RANK;
      // Direkt über der Grundebene der Kartensteuerung, unter allem anderen.
      collection.add(layer, Math.min(1, collection.length));
      ortho = { layer, collection };
      tone(layer);
    } catch (error) {
      console.warn('[Basemap] SWISSIMAGE base layer unavailable:', error);
    }
  }

  // ── Wahl und Zonenregel ──────────────────────────────────────────────────
  async function switchTo(id) {
    if (!id || switching) return;
    switching = true;
    try {
      await select(id);
    } catch (error) {
      console.warn('[Basemap] map switch failed:', error);
    } finally {
      switching = false;
      settle({ own: true });
    }
  }

  /** Ist die Kamera in der Schweizer Zone (`inside` nachführen)? */
  function locate() {
    const position = viewer?.camera?.positionCartographic;
    if (position)
      inside = zone(
        Cesium.Math.toDegrees(position.longitude),
        Cesium.Math.toDegrees(position.latitude),
        position.height,
        inside,
      );
    return inside;
  }

  /** Kamera auswerten: swisstopo 3D gilt nur, solange die Schweiz im Bild ist. */
  function evaluate() {
    if (destroyed || switching) return;
    locate();
    const active = activeId();
    if (!inside && SWISS_MAPS.has(active)) {
      const standInId = fallbackId();
      if (standInId) {
        awaySwissMap = { id: active, standInId };
        void switchTo(standInId);
        notify();
        return;
      }
    } else if (inside && awaySwissMap) {
      const { id, standInId } = awaySwissMap;
      awaySwissMap = null;
      if (active === standInId && controller.isStackAvailable(id)) {
        void switchTo(id);
        notify();
        return;
      }
    }
    // Alpen kommen ins Bild bzw. verschwinden: swisstopo 3D bzw. zurück.
    const seen = inside && seesAlps();
    if (seen === alpsCandidate) alpsStreak += 1;
    else {
      alpsCandidate = seen;
      alpsStreak = 1;
    }
    if (alpsStreak >= alpsStablePolls && seen !== alpsVisible) {
      alpsVisible = seen;
      // Eine gewählte Karte bleibt, auch wenn Alpen ins Bild kommen.
      if (seen && !chosen && !swissPreferred && !SWISS_MAPS.has(active) && controller.isStackAvailable(SWISS_STACK_ID)) {
        swissPreferred = true;
        alpsAuto = true;
        returnPending = false;
      } else if (!seen && alpsAuto) {
        alpsAuto = false;
        if (!autoSources.size) {
          swissPreferred = false;
          swissAuto = false;
          if (active === SWISS_STACK_ID) {
            const back =
              previousId && previousId !== SWISS_STACK_ID && controller.isStackAvailable(previousId)
                ? previousId
                : fallbackId();
            void switchTo(back);
            notify();
            return;
          }
        }
      }
    }
    if (returnPending && !swissPreferred) {
      // Die swisstopo-Layer gingen aus, während die Karte noch wechselte.
      returnPending = false;
      if (active === SWISS_STACK_ID) {
        void switchTo(returnId());
        notify();
        return;
      }
    }
    if (!inside && active === SWISS_STACK_ID) {
      const back =
        previousId && controller.isStackAvailable(previousId)
          ? previousId
          : fallbackId();
      void switchTo(back);
    } else if (
      inside &&
      swissPreferred &&
      active !== SWISS_STACK_ID &&
      controller.isStackAvailable(SWISS_STACK_ID)
    ) {
      previousId = active;
      void switchTo(SWISS_STACK_ID);
    }
    notify();
  }

  /**
   * Ein Kartenwechsel hat sich gesetzt (auch von anderer Seite).
   * @param {{own?: boolean}} [options] `own`: der eigene Wechsel (`switchTo`);
   *   er hat die Wahl schon festgehalten und ist keine neue.
   */
  function settle({ own = false } = {}) {
    if (destroyed) return;
    const active = activeId();
    if (!switching && !own) {
      // Ein Wechsel von aussen (Sprache, Szene, Link) ist eine Wahl.
      if (active === SWISS_STACK_ID && inside) swissPreferred = true;
      else if (active !== SWISS_STACK_ID && inside) {
        swissPreferred = false;
        swissAuto = false;
      }
      alpsAuto = false;
      awaySwissMap = null;
      if (active !== knownId && controller.getState?.()?.switchOrigin !== 'automatic') chosen = true;
    }
    knownId = active;
    if (active !== SWISS_STACK_ID && !SWISS_MAPS.has(active)) previousId = active;
    syncOrtho();
    applyCanvas();
    notify();
  }

  function present() {
    const active = activeId();
    const stacks = new Map(controller.getStacks().map((stack) => [stack.id, stack]));
    const options = [];
    for (const id of LISTED) {
      const stack = stacks.get(id);
      if (!stack) continue;
      const swiss = id === SWISS_STACK_ID;
      // Nicht verfügbare Karten entfallen, ausser Google 3D (mit Begründung).
      if (!stack.available && id !== 'photoreal') continue;
      const available = stack.available && (!(swiss || SWISS_MAPS.has(id)) || inside);
      let meta = DESCRIPTIONS[id] ? t(DESCRIPTIONS[id]) : '';
      if (swiss) {
        meta = t('swissALTI3D + SWISSIMAGE');
        if (swissAuto) meta += ` · ${t('automatic while Swipe is on')}`;
        else if (alpsAuto) meta += ` · ${t('automatic while the Alps are in view')}`;
        if (!inside)
          meta += ` · ${
            swissPreferred
              ? t('selected · active again once Switzerland fills the view')
              : t('selectable once Switzerland fills the view')
          }`;
      } else if (!stack.available) meta = String(stack.unavailableReason || '');
      else if (!available) meta += ` · ${t('selectable once Switzerland fills the view')}`;
      options.push({
        id,
        label: stack.label,
        meta,
        selected: id === active,
        available,
      });
    }
    // Ribbon ▸ Viewer ▸ Basemap: alle Karten als Galerie; eine dort gewählte
    // 2D-Karte steht auch im Contents Pane, solange sie aktiv ist.
    const gallery = [];
    for (const stack of stacks.values()) {
      if (stack.kind === 'ion' && !stack.available) continue;
      const listed = options.find((entry) => entry.id === stack.id);
      const item = listed
        ? { ...listed }
        : { id: stack.id, label: stack.label, meta: '', selected: stack.id === active, available: stack.available !== false && (!SWISS_MAPS.has(stack.id) || inside) };
      gallery.push({ ...item, kind: stack.kind, thumb: BASEMAP_THUMBS[stack.id] || '' });
      if (!listed && stack.id === active) options.push(item);
    }
    return {
      gallery,
      options,
      activeLabel: stacks.get(active)?.label || '',
      darkCanvas,
      darkCanvasAuto,
      busy: switching,
    };
  }

  function notify() {
    if (destroyed || !listeners.size) return;
    const state = present();
    const signature = JSON.stringify(state);
    if (signature === lastSignature) return;
    lastSignature = signature;
    for (const listener of [...listeners]) {
      try {
        listener(state);
      } catch (error) {
        console.warn('[Basemap] listener failed:', error);
      }
    }
  }

  const offController = controller.subscribe?.(() => settle());
  // Eine neue Grundebene (Kartenwechsel) sofort einfärben, nicht erst danach.
  const offLayerAdded = viewer?.imageryLayers?.layerAdded?.addEventListener(
    (layer) => {
      if (darkCanvas && layer === controller.getBaseImageryLayer?.()) tone(layer);
    },
  );
  const timer = setInterval(evaluate, poll);
  knownId = activeId();
  settle();
  evaluate();

  return {
    getState: present,
    /** Eine Basemap wählen; false, wenn sie gerade nicht wählbar ist. */
    async select(id) {
      if (destroyed) return false;
      const state = present();
      const option = state.options.find((entry) => entry.id === id) || state.gallery.find((entry) => entry.id === id);
      if (!option?.available) return false;
      const swiss = id === SWISS_STACK_ID;
      swissPreferred = swiss;
      // Von Hand gewählt: die Automatik schaltet nicht mehr um.
      chosen = true;
      swissAuto = false;
      alpsAuto = false;
      returnPending = false;
      awaySwissMap = null;
      if (swiss && activeId() !== SWISS_STACK_ID && !SWISS_MAPS.has(activeId())) previousId = activeId();
      if (activeId() !== id) await switchTo(id);
      else notify();
      return true;
    },
    /**
     * Die Vorgabe-Basemap der Ansicht "Tell’s Auge": sind Alpen im Bild (die
     * Startansicht am Aletschgletscher), sofort swisstopo 3D – so, wie es
     * die Alpen-Regel wählt und beim Verlassen der Alpen wieder abgibt;
     * sonst Google 3D, ohne Google 3D die erste verfügbare Globus-Karte.
     * @returns {Promise<boolean>} Ob die Vorgabe danach gilt.
     */
    async selectDefault() {
      if (destroyed) return false;
      chosen = false;
      swissPreferred = false;
      swissAuto = false;
      awaySwissMap = null;
      // Die Alpen-Regel beginnt neu (Startansicht).
      alpsAuto = false;
      alpsVisible = false;
      alpsCandidate = null;
      alpsStreak = 0;
      let id = fallbackId();
      if (locate() && controller.isStackAvailable(SWISS_STACK_ID) && seesAlps()) {
        // Gleich als bestätigt, nicht erst nach `alpsStablePolls` Messungen.
        swissPreferred = true;
        alpsAuto = true;
        alpsVisible = true;
        alpsCandidate = true;
        alpsStreak = alpsStablePolls;
        if (activeId() !== SWISS_STACK_ID) previousId = activeId();
        id = SWISS_STACK_ID;
      }
      if (!id) {
        notify();
        return false;
      }
      if (activeId() !== id) await switchTo(id);
      else notify();
      return activeId() === id;
    },
    /**
     * Zoom auf einen Layer in der Schweiz (ui/zoomToLayer.js): swisstopo 3D
     * wie von Hand wählen. Greift, sobald die Kamera in der Schweizer Zone
     * ist (auch erst nach dem Flug), und bleibt, bis eine andere Basemap
     * gewählt wird; die Alpen-Regel schaltet nicht mehr auf Google 3D zurück.
     * Eine schon gewählte Basemap bleibt.
     * @returns {boolean} false ohne swisstopo 3D und bei gewählter Basemap
     */
    preferSwiss() {
      if (destroyed || chosen || !controller.isStackAvailable(SWISS_STACK_ID)) return false;
      swissPreferred = true;
      swissAuto = false;
      alpsAuto = false;
      returnPending = false;
      const active = activeId();
      if (active !== SWISS_STACK_ID) {
        previousId = active;
        if (locate()) void switchTo(SWISS_STACK_ID);
      }
      notify();
      return true;
    },
    /**
     * Ein Werkzeug braucht den Globus (Swipe): swisstopo 3D wählen (greift,
     * sobald die Schweiz das Bild füllt). Ist swisstopo 3D schon gewählt,
     * bleibt die Wahl, wie sie ist.
     */
    requestAutoSwiss(source = 'layers') {
      if (destroyed) return;
      // Wer swisstopo 3D gerade braucht: zurück erst, wenn es keiner mehr
      // braucht.
      autoSources.add(source);
      // Eine gewählte Karte auf dem Globus genügt; nur Google 3D hat keinen.
      if (chosen && viewer?.scene?.globe?.show === true) return;
      if (swissPreferred) {
        // Schon wegen der Alpen gewählt: ab jetzt auch für die Layer.
        if (alpsAuto) swissAuto = true;
        return;
      }
      swissPreferred = true;
      swissAuto = true;
      returnPending = false;
      const active = activeId();
      if (active !== SWISS_STACK_ID) {
        previousId = active;
        if (inside && controller.isStackAvailable(SWISS_STACK_ID))
          void switchTo(SWISS_STACK_ID);
      }
      notify();
    },
    /**
     * Niemand braucht swisstopo 3D mehr: zurück auf Google 3D, aber nur,
     * wenn die Automatik swisstopo 3D gewählt hat.
     */
    releaseAutoSwiss(source = 'layers') {
      autoSources.delete(source);
      if (destroyed || !swissAuto || autoSources.size) return;
      swissAuto = false;
      if (alpsVisible && !chosen) {
        // Alpen im Bild: swisstopo 3D bleibt, jetzt wegen der Alpen.
        alpsAuto = true;
        notify();
        return;
      }
      swissPreferred = false;
      const id = returnId();
      if (switching) returnPending = true;
      else if (activeId() === SWISS_STACK_ID && id) void switchTo(id);
      notify();
    },
    /**
     * Google 3D wurde nachgereicht (Start auf swisstopo 3D, app/scene.js):
     * Dark Canvas gilt ab jetzt auch dort.
     */
    attachTileset(next) {
      if (destroyed || !next || next === tileset) return;
      tileset = next;
      applyCanvas();
      notify();
    },
    /** Dark Canvas von Hand: geht danach auch nur von Hand wieder aus. */
    setDarkCanvas(next) {
      if (destroyed) return;
      const wasAuto = darkCanvasAuto;
      darkCanvasAuto = false;
      if (darkCanvas === Boolean(next)) {
        if (wasAuto) notify();
        return;
      }
      darkCanvas = Boolean(next);
      applyCanvas();
      notify();
    },
    /**
     * "Zoom to Asset" zeigt ein Asset: Dark Canvas an, falls es aus ist.
     * Ist es schon (von Hand) an, bleibt es von Hand.
     */
    requestAutoDarkCanvas() {
      if (destroyed || darkCanvas) return;
      darkCanvas = true;
      darkCanvasAuto = true;
      applyCanvas();
      notify();
    },
    /** Keine gezeigte Ebene mehr an: nur ein automatisch eingeschaltetes Dark Canvas geht aus. */
    releaseAutoDarkCanvas() {
      if (destroyed || !darkCanvasAuto) return;
      darkCanvasAuto = false;
      darkCanvas = false;
      applyCanvas();
      notify();
    },
    subscribe(listener) {
      if (typeof listener !== 'function' || destroyed) return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    diagnostics() {
      return {
        active: activeId(),
        inside,
        swissPreferred,
        swissAuto,
        chosen,
        alpsVisible,
        alpsAuto,
        darkCanvas,
        darkCanvasAuto,
        previousId,
        ortho: Boolean(ortho),
        shader: Boolean(tileset && shader && tileset.customShader === shader),
      };
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearInterval(timer);
      offController?.();
      offLayerAdded?.();
      listeners.clear();
      darkCanvas = false;
      darkCanvasAuto = false;
      applyCanvas();
      if (ortho) {
        const { layer, collection } = ortho;
        ortho = null;
        if (!collection.isDestroyed?.() && collection.contains(layer))
          collection.remove(layer, true);
      }
    },
  };
}

/** SWISSIMAGE (aktueller Stand) als Imagery-Ebene über der Schweiz. */
function defaultOrthoLayer() {
  const overlay = SWISSTOPO_OVERLAYS.find((entry) => entry.id === 'ch-swissimage');
  return new Cesium.ImageryLayer(
    new Cesium.UrlTemplateImageryProvider({
      url: swisstopoTileUrl(overlay, null),
      credit: '© swisstopo',
      maximumLevel: overlay.maximumLevel,
      rectangle: Cesium.Rectangle.fromDegrees(
        SWISSTOPO_WMTS_BOUNDS.west,
        SWISSTOPO_WMTS_BOUNDS.south,
        SWISSTOPO_WMTS_BOUNDS.east,
        SWISSTOPO_WMTS_BOUNDS.north,
      ),
    }),
  );
}
