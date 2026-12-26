import * as Cesium from 'cesium';

/**
 * @file Zeichen der Spezialbefliegungen über der Karte, auf einem eigenen
 * Canvas über dem Cesium-Bild (folgt der Kamera):
 * - eine blau fluoreszierende, pulsierende Sanduhr je Asset, bis es zum
 *   ersten Mal angezeigt wird. Rasterebenen ("view"): sofort beim
 *   Einschalten für jedes Asset im Bild, sobald es so gross erscheint, dass
 *   Kacheln laden (oder schon eine Kachel dafür lädt). Punktwolken
 *   ("explicit"): solange ihre ersten Punkte laden. Ist ein Asset einmal
 *   sichtbar, kommt die Sanduhr nicht wieder – auch nicht, wenn beim Zoomen
 *   eine andere Pyramidenstufe lädt.
 * - ein leuchtender Punkt je Befliegung in der Farbe des Auftrags in der
 *   Übersicht (so weit weg, dass nichts lädt). Ob das so ist, folgt aus der
 *   Distanz der Kamera zum nächsten Punkt der Befliegung (`estimateLevel`),
 *   wie Cesium die Kachelstufe wählt. Früher aus der Bildschirmlänge der
 *   Diagonale SW–NO: in Schräglage lag eine Ecke hinter der Kamera oder die
 *   Diagonale war in Blickrichtung verkürzt, und der Punkt blieb über dem
 *   geladenen Asset stehen.
 * Früher war der Übersichtspunkt in die groben Kacheln (unter Stufe 10)
 * gemalt; beim Hineinzoomen zeigte Cesium diese Kachel bis zum Laden der
 * feinen vergrössert – als verschwommenes blaues Quadrat.
 * @module layers/swissSpecialFlights/flightMarks
 */

/** Sand rinnt in dieser Zeit durch, dann dreht die Sanduhr. */
const SAND_PERIOD_MS = 2400;
const FLIP_MS = 320;
/** Puls des Leuchtens (wie die Zeichen im Lade-Intro). */
const PULSE_PERIOD_MS = 1200;
const HOURGLASS_PX = 40;
/**
 * Ab dieser (geschätzten) Kachelstufe laden die Rasterebenen Bilder
 * (rasterLayer.js, MARKER_BELOW_LEVEL = 10, mit etwas Reserve); darunter
 * zeigt die Übersicht Punkte.
 */
export const LOAD_LEVEL = 10.5;
/** Erdumfang am Äquator (m), für die Schätzung der Kachelstufe. */
const EARTH_CIRCUMFERENCE_M = 40_075_016.7;
/** Höhe der Befliegung, bis die Szene sie kennt (Alpen). */
const FALLBACK_HEIGHT_M = 1500;

const GLASS = [150, 235, 255];
const SAND = [40, 190, 255];
const GLOW = [0, 170, 255];
const rgba = ([r, g, b], a) => `rgba(${r}, ${g}, ${b}, ${a})`;

/**
 * Sand in den beiden Kammern und Drehung der Sanduhr zur Zeit `ms`.
 * @returns {{top: number, bottom: number, turn: number, pulse: number}}
 *   `top`/`bottom` Füllung 0…1, `turn` Drehung (rad), `pulse` 0…1.
 */
export function hourglassState(ms) {
  const cycle = SAND_PERIOD_MS + FLIP_MS;
  const t = ((ms % cycle) + cycle) % cycle;
  const pulse = 0.5 + 0.5 * Math.sin((ms / PULSE_PERIOD_MS) * 2 * Math.PI);
  if (t < SAND_PERIOD_MS) {
    const f = t / SAND_PERIOD_MS;
    return { top: 1 - f, bottom: f, turn: 0, pulse };
  }
  // Durchgelaufen: einmal halb herum, dann beginnt es von vorn.
  const f = (t - SAND_PERIOD_MS) / FLIP_MS;
  return { top: 0, bottom: 1, turn: Math.PI * (f * f * (3 - 2 * f)), pulse };
}

/** Eine Sanduhr zeichnen (Mitte `x`, `y`, Höhe `size` px, Zeit `ms`). */
export function drawHourglass(ctx, x, y, size, ms) {
  const { top, bottom, turn, pulse } = hourglassState(ms);
  const h = size * (0.94 + 0.1 * pulse);
  const w = h * 0.64;
  const half = h / 2;
  const neck = w * 0.07;
  // Halbe Breite der Kammer im Abstand `d` (0 Hals … half Rand) von der Mitte.
  const across = (d) => neck + ((w / 2 - neck) * d) / half;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.shadowColor = rgba(GLOW, 0.55 + 0.45 * pulse);
  ctx.shadowBlur = 8 + 16 * pulse;
  // Sand oben (sinkt zum Hals) und unten (wächst vom Boden).
  ctx.fillStyle = rgba(SAND, 0.75 + 0.25 * pulse);
  if (top > 0.02) {
    const d = half * 0.85 * Math.sqrt(top);
    ctx.beginPath();
    ctx.moveTo(-across(d), -d);
    ctx.lineTo(across(d), -d);
    ctx.lineTo(neck, 0);
    ctx.lineTo(-neck, 0);
    ctx.closePath();
    ctx.fill();
  }
  if (bottom > 0.02) {
    const d = half - half * 0.85 * Math.sqrt(bottom);
    ctx.beginPath();
    ctx.moveTo(-across(d), d);
    ctx.lineTo(across(d), d);
    ctx.lineTo(w / 2, half);
    ctx.lineTo(-w / 2, half);
    ctx.closePath();
    ctx.fill();
  }
  // Rinnender Faden, solange oben Sand ist.
  if (top > 0.02 && !turn) ctx.fillRect(-0.8, 0, 1.6, half * 0.9);
  // Glas und Deckel.
  ctx.strokeStyle = rgba(GLASS, 0.85 + 0.15 * pulse);
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(-w / 2, -half);
  ctx.lineTo(-neck, 0);
  ctx.lineTo(-w / 2, half);
  ctx.moveTo(w / 2, -half);
  ctx.lineTo(neck, 0);
  ctx.lineTo(w / 2, half);
  ctx.stroke();
  ctx.fillStyle = rgba(GLASS, 0.95);
  ctx.fillRect(-w / 2 - 3, -half - 3, w + 6, 3);
  ctx.fillRect(-w / 2 - 3, half, w + 6, 3);
  ctx.restore();
}

/** Ein leuchtender Übersichtspunkt in der Farbe des Auftrags. */
function drawDot(ctx, x, y, color) {
  ctx.save();
  ctx.shadowColor = rgba(color, 0.9);
  ctx.shadowBlur = 8;
  ctx.fillStyle = rgba(color, 1);
  ctx.beginPath();
  ctx.arc(x, y, 3.5, 0, 2 * Math.PI);
  ctx.fill();
  ctx.restore();
}

/** Der Punkt der bbox [West, Süd, Ost, Nord] (Grad), der `lon`/`lat` am nächsten liegt. */
export function nearestInBbox([west, south, east, north], lon, lat) {
  return [Math.min(east, Math.max(west, lon)), Math.min(north, Math.max(south, lat))];
}

/**
 * Geschätzte Kachelstufe, in der Cesium eine Befliegung an ihrer nächsten
 * Stelle lädt: aus der Distanz der Kamera dorthin (`distance`, m), wie
 * Cesium den Bildschirmfehler bestimmt (Grösse eines Bildpunkts in dieser
 * Distanz = distance · sseDenominator / Bildhöhe). Hängt nicht davon ab, wie
 * schräg der Blick ist oder ob Teile hinter der Kamera liegen.
 * @param {number} distance Kamera → nächster Punkt der Befliegung (m).
 * @param {number} lat Breite dieses Punkts (Grad), für den Kachelmassstab.
 * @param {number} sseDenominator 2·tan(fovy/2) der Kamera.
 * @param {number} screenHeight Bildhöhe (CSS-Pixel).
 */
export function estimateLevel(distance, lat, sseDenominator, screenHeight) {
  const metresPerPixel = (Math.max(distance, 1) * sseDenominator) / screenHeight;
  if (!(metresPerPixel > 0) || !Number.isFinite(metresPerPixel)) return 0;
  const cos = Math.cos((lat * Math.PI) / 180);
  return Math.log2((EARTH_CIRCUMFERENCE_M * cos) / (256 * metresPerPixel));
}

/**
 * Was ein Asset zeigt:
 * - Rasterebene ("view"): Sanduhr, solange es noch nie angezeigt wurde und
 *   eine Kachel dafür lädt oder es gross genug für das Laden erscheint;
 *   in der Übersicht ein Punkt; einmal angezeigt nichts (das Bild selbst).
 * - Punktwolke ("explicit"): Sanduhr, solange ihre ersten Punkte laden.
 * @returns {'hourglass'|'dot'|null}
 */
export function markKind({ mode = 'view', shown = false, requested = false, loading = false, level = 0 }) {
  if (mode === 'explicit') return loading && !shown ? 'hourglass' : null;
  if (!shown && requested) return 'hourglass';
  if (level < LOAD_LEVEL) return 'dot';
  return shown ? null : 'hourglass';
}

/**
 * Das gemeinsame Register: welche Ebenen welche Befliegungen zeigen, welche
 * schon angezeigt wurden und welche laden. Ohne Viewer wird nur gezählt.
 */
export function createFlightMarks({ raf = (fn) => globalThis.requestAnimationFrame(fn), now = () => globalThis.performance.now() } = {}) {
  /**
   * Ebene → { flights, color, mode, key, shown, requested }: `shown` die
   * schon angezeigten Assets (für dieses Jahr), `requested` die, für die
   * schon eine Kachel lädt.
   */
  const layers = new Map();
  /** "Ebene|Befliegung" → laufende Abrufe (Punktwolken). */
  const loading = new Map();
  /** Befliegung → Höhe der Oberfläche (m), sobald die Szene sie kennt. */
  const heights = new Map();
  const asked = new Set();
  let viewer = null;
  let canvas = null;
  let ctx = null;
  let frame = 0;
  let offRender = null;
  /** Einstellungen ▸ Daten: Sanduhren zeigen (die Übersichtspunkte bleiben). */
  let hourglassesOn = true;
  const scratch = new Cesium.Cartesian3();
  const toCamera = new Cesium.Cartesian3();
  const normal = new Cesium.Cartesian3();

  const schedule = () => {
    if (!frame && ctx) frame = raf(draw);
  };

  function ensureCanvas() {
    const host = viewer?.canvas?.parentElement;
    if (canvas || !host || typeof document === 'undefined') return;
    canvas = document.createElement('canvas');
    canvas.className = 'gev-flight-marks';
    canvas.setAttribute('aria-hidden', 'true');
    Object.assign(canvas.style, {
      position: 'absolute',
      left: '0',
      top: '0',
      pointerEvents: 'none',
      zIndex: '1',
    });
    host.appendChild(canvas);
    ctx = canvas.getContext('2d');
    // Die Kamera bewegt sich: neu zeichnen.
    offRender = viewer.scene?.postRender?.addEventListener?.(schedule) ?? null;
  }

  /** Höhe der Oberfläche einmal je Befliegung erfragen (Google 3D). */
  function askHeight(flight, lon, lat) {
    const scene = viewer?.scene;
    if (asked.has(flight.id) || !scene?.sampleHeightSupported || typeof scene.sampleHeightMostDetailed !== 'function')
      return;
    asked.add(flight.id);
    scene
      .sampleHeightMostDetailed([Cesium.Cartographic.fromDegrees(lon, lat)])
      .then(([position]) => {
        if (Number.isFinite(position?.height)) {
          heights.set(flight.id, position.height);
          schedule();
        }
      })
      .catch(() => {
        /* bleibt bei der Ersatzhöhe */
      });
  }

  /** Kachelstufe an der nächsten Stelle der Befliegung (siehe `estimateLevel`). */
  function levelOf(flight, surface, viewHeight) {
    const camera = viewer.scene.camera;
    const at = camera.positionCartographic;
    if (!at) return 0;
    const [lon, lat] = nearestInBbox(
      flight.bbox,
      Cesium.Math.toDegrees(at.longitude),
      Cesium.Math.toDegrees(at.latitude),
    );
    const point = Cesium.Cartesian3.fromDegrees(lon, lat, surface, undefined, scratch);
    const frustum = camera.frustum;
    const sse = frustum?.sseDenominator ?? 2 * Math.tan((frustum?.fovy ?? Math.PI / 3) / 2);
    return estimateLevel(Cesium.Cartesian3.distance(camera.positionWC, point), lat, sse, viewHeight);
  }

  /** Bildschirmlage eines Punkts, oder null hinter dem Horizont. */
  function project(lon, lat, height) {
    const scene = viewer.scene;
    const position = Cesium.Cartesian3.fromDegrees(lon, lat, height, undefined, scratch);
    // Hinter dem Horizont: die Kamera liegt unter der Tangentialebene.
    Cesium.Cartesian3.subtract(scene.camera.positionWC, position, toCamera);
    Cesium.Cartesian3.normalize(position, normal);
    if (Cesium.Cartesian3.dot(toCamera, normal) < 0) return null;
    return Cesium.SceneTransforms.worldToWindowCoordinates(scene, position) ?? null;
  }

  function draw() {
    frame = 0;
    if (!ctx || !viewer || viewer.isDestroyed?.()) return;
    const width = viewer.canvas.clientWidth;
    const height = viewer.canvas.clientHeight;
    const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const hourglasses = [];
    for (const [layerId, entry] of layers)
      for (const flight of entry.flights) {
        const [west, south, east, north] = flight.bbox;
        const lon = (west + east) / 2;
        const lat = (south + north) / 2;
        const surface = heights.get(flight.id) ?? FALLBACK_HEIGHT_M;
        const center = project(lon, lat, surface);
        if (!center || center.x < -40 || center.y < -40 || center.x > width + 40 || center.y > height + 40) continue;
        const level = entry.mode === 'view' ? levelOf(flight, surface, height) : 0;
        const kind = markKind({
          mode: entry.mode,
          shown: entry.shown.has(flight.id),
          requested: entry.requested.has(flight.id),
          loading: (loading.get(`${layerId}|${flight.id}`) || 0) > 0,
          level,
        });
        if (kind === 'hourglass') {
          if (!hourglassesOn) continue;
          hourglasses.push(center);
          askHeight(flight, lon, lat);
        } else if (kind === 'dot') drawDot(ctx, center.x, center.y, entry.color);
      }
    const ms = now();
    for (const center of hourglasses) drawHourglass(ctx, center.x, center.y, HOURGLASS_PX, ms);
    // Die Sanduhren laufen und pulsieren: weiterzeichnen.
    if (hourglasses.length) schedule();
  }

  return {
    /** Den Viewer verbinden (einmal; die erste Ebene tut es). */
    attach(nextViewer) {
      if (viewer || !nextViewer) return;
      viewer = nextViewer;
      if (layers.size) {
        ensureCanvas();
        schedule();
      }
    },
    /**
     * Eine eingeschaltete Ebene mit den Befliegungen ihres Jahres. Dieselben
     * Befliegungen erneut: die schon angezeigten bleiben ohne Sanduhr.
     * @param {{mode?: 'view'|'explicit'}} [options]
     */
    showLayer(layerId, flights, color, { mode = 'view' } = {}) {
      const key = flights.map((flight) => flight.id).join('|');
      const previous = layers.get(layerId);
      const same = previous && previous.key === key;
      layers.set(layerId, {
        flights: [...flights],
        color,
        mode,
        key,
        shown: same ? previous.shown : new Set(),
        requested: same ? previous.requested : new Set(),
      });
      ensureCanvas();
      schedule();
    },
    /** Ebene aus: beim Wiedereinschalten laden die Assets neu (Sanduhr). */
    hideLayer(layerId) {
      if (!layers.delete(layerId)) return;
      schedule();
    },
    /**
     * Ein Asset einer Rasterebene: `requested` (eine Kachel dafür lädt),
     * `shown` (es trägt Pixel bei) oder `failed` (nicht lesbar – auch dann
     * keine Sanduhr mehr).
     */
    report(layerId, flightId, state) {
      const entry = layers.get(layerId);
      if (!entry) return;
      const set = state === 'requested' ? entry.requested : entry.shown;
      if (set.has(flightId)) return;
      set.add(flightId);
      schedule();
    },
    /** Abruf eines Assets (Punktwolke) beginnt (+1) oder endet (−1). */
    loading(layerId, flight, delta) {
      const key = `${layerId}|${flight?.id}`;
      const count = Math.max(0, (loading.get(key) || 0) + delta);
      if (count) loading.set(key, count);
      else loading.delete(key);
      schedule();
    },
    isLoading: (layerId, flightId) => (loading.get(`${layerId}|${flightId}`) || 0) > 0,
    isShown: (layerId, flightId) => Boolean(layers.get(layerId)?.shown.has(flightId)),
    /** Sanduhren zeigen oder nicht (Einstellungen); die Punkte bleiben. */
    setHourglassesEnabled(on) {
      hourglassesOn = on !== false;
      schedule();
    },
    hourglassesEnabled: () => hourglassesOn,
    destroy() {
      if (frame) globalThis.cancelAnimationFrame?.(frame);
      frame = 0;
      offRender?.();
      canvas?.remove();
      canvas = null;
      ctx = null;
      viewer = null;
      layers.clear();
      loading.clear();
    },
  };
}

/** Das Register der App (alle Ebenen und der Swipe teilen es). */
export const flightMarks = createFlightMarks();
