/**
 * @file Bildfarben für den Zoom des Intros (app/loaderIntro.js) in wenigen
 * Stufen, von der ganzen Erde bis zum Aletschgletscher: weit weg Esri World
 * Imagery, getönt in den Farben des drehenden Geoids (sie wirkte sonst zu
 * satt), ab der Schweiz SWISSIMAGE in ihren eigenen Farben (Vorgabe von Lukas,
 * 2026-12-27). Geladen, während das Tell-Bild
 * steht; was fehlt (langsames Netz, offline), ersetzt die gröbere Stufe, ganz
 * ohne Bilder bleibt die gezeichnete Erde.
 * @module app/introImagery
 */
const WORLD_URL = 'https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/tile';
const SWISS_URL = 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857';
/** Ab dieser Stufe SWISSIMAGE (reicht dort über die Nachbarländer). */
const SWISS_LEVEL = 6;
const TILE = 256;
/** Zoomstufen; je Stufe höchstens `BLOCK` × `BLOCK` Kacheln um das Ziel. */
const LEVELS = [2, 4, 6, 8, 10];
const BLOCK = 4;
const MAX_LATITUDE = 85.05;

/** Lage in Kachelpixeln (Web Mercator) der Stufe `z`. */
export function mercatorPixel(latitude, longitude, z) {
  const size = TILE * 2 ** z;
  const lat = (Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, latitude)) * Math.PI) / 180;
  const x = ((((longitude + 180) / 360) % 1) + 1) % 1;
  return [x * size, (0.5 - Math.log(Math.tan(Math.PI / 4 + lat / 2)) / (2 * Math.PI)) * size];
}

/** Erste Kachel [x, y] des Blocks, der das Ziel in der Mitte hat. */
export function blockOrigin(latitude, longitude, z) {
  const count = 2 ** z;
  const size = Math.min(BLOCK, count);
  return mercatorPixel(latitude, longitude, z).map((value) => Math.max(0, Math.min(count - size, Math.round(value / TILE - size / 2))));
}

/**
 * Gewünschte Stufe (mit Bruchteil) zur Zellgrösse in Grad. Jede Bildstufe wird
 * gegenüber der nächstgröberen eingeblendet (`levelShare`), nie umgeschaltet.
 */
export const wantedLevel = (degrees) => Math.log2(360 / (TILE * degrees)) + 0.5;
export const levelShare = (z, wanted) => Math.min(1, Math.max(0, wanted - z + 1));

const tileUrl = (z, x, y) => (z >= SWISS_LEVEL ? `${SWISS_URL}/${z}/${x}/${y}.jpeg` : `${WORLD_URL}/${z}/${y}/${x}`);

/**
 * Wie stark ein Luftbild die ruhigen Farben des Geoids annimmt: das Weltbild
 * immer, SWISSIMAGE beim Näherkommen immer weniger.
 */
export function toneShare(worldShare, degrees) {
  const far = Math.min(1, Math.max(0, 1 + Math.log(degrees / 0.1) / Math.log(4)));
  return worldShare + (1 - worldShare) * far;
}

/** Mittlere Farben des drehenden Geoids. */
const LAND_TONE = [150, 139, 114];
const OCEAN_TONE = [78, 100, 135];
const lightOf = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
const LAND_LIGHT = lightOf(LAND_TONE);
const OCEAN_LIGHT = lightOf(OCEAN_TONE);

/**
 * `color` (am Ort) in die Farben des Geoids überführen; Helligkeit und ein Rest
 * der eigenen Farbe bleiben. Land oder Wasser entscheidet das Bild selbst (wie
 * blau es ist), damit nirgends eine Kante entsteht.
 */
export function toneTo(color, share) {
  if (share <= 0) return color;
  const light = lightOf(color);
  const water = Math.min(1, Math.max(0, (color[2] - color[0]) / 40));
  for (let k = 0; k < 3; k += 1) {
    const tone = (LAND_TONE[k] / LAND_LIGHT) * (1 - water) + (OCEAN_TONE[k] / OCEAN_LIGHT) * water;
    color[k] += (Math.min(255, tone * light) - color[k]) * share * 0.85;
  }
  return color;
}

/** Kacheln eines Blocks sind für die Randmaske in so viele Felder je Seite geteilt. */
const MASK = 64;
/** Auf so vielen Feldern läuft ein Bild gegen seinen Rand aus. */
const FEATHER = 12;

/**
 * Deckkraft eines Bilds je Feld: 0 am Rand und neben Lücken (fehlende Kacheln,
 * weisse Fläche ausserhalb des Gebiets), nach innen weich auf 1.
 * @param {Uint8Array} valid je Feld 1 = Bild vorhanden
 * @param {boolean} whole das Bild zeigt die ganze Welt: kein Rand
 */
export function featherMask(valid, whole = false, size = MASK) {
  const mask = new Float32Array(size * size);
  const at = (x, y) => (x < 0 || y < 0 || x >= size || y >= size ? (whole ? FEATHER + 1 : 0) : mask[y * size + x]);
  for (let y = 0; y < size; y += 1)
    for (let x = 0; x < size; x += 1)
      mask[y * size + x] = valid[y * size + x] ? Math.min(at(x - 1, y) + 1, at(x, y - 1) + 1, at(x - 1, y - 1) + 1.4, at(x + 1, y - 1) + 1.4) : 0;
  for (let y = size - 1; y >= 0; y -= 1)
    for (let x = size - 1; x >= 0; x -= 1)
      mask[y * size + x] = Math.min(mask[y * size + x], at(x + 1, y) + 1, at(x, y + 1) + 1, at(x + 1, y + 1) + 1.4, at(x - 1, y + 1) + 1.4);
  for (let i = 0; i < mask.length; i += 1) {
    const t = Math.min(1, Math.max(0, (mask[i] - 1) / FEATHER));
    mask[i] = t * t * (3 - 2 * t);
  }
  return mask;
}

/** Felder mit Bild; `blank`: fast weisse Felder gelten als leer. */
function validFields(data, width, blank) {
  const valid = new Uint8Array(MASK * MASK);
  const field = width / MASK;
  for (let y = 0; y < MASK; y += 1)
    for (let x = 0; x < MASK; x += 1) {
      let empty = 0;
      for (let i = 0; i < 16; i += 1) {
        const at = (Math.floor((y + ((i >> 2) + 0.5) / 4) * field) * width + Math.floor((x + ((i & 3) + 0.5) / 4) * field)) * 4;
        if (!data[at + 3] || (blank && Math.min(data[at], data[at + 1], data[at + 2]) > 251)) empty += 1;
      }
      valid[y * MASK + x] = empty < 14 ? 1 : 0;
    }
  return valid;
}

function loadImage(url, signal) {
  return new Promise((resolve) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    signal.addEventListener('abort', () => {
      image.src = '';
      resolve(null);
    }, { once: true });
    image.src = url;
  });
}

/**
 * @param {{lat: number, lon: number}} target Ziel des Zooms
 * @returns {{sample: (lat: number, lon: number, wanted: number, out: number[]) => number, frame: (now: number) => void, stop: () => void}}
 *   `sample` mischt die Farbe zur Stufe `wanted` (`wantedLevel`) in `out[0…2]`,
 *   `out[3]` ist der Anteil des Weltbilds; zurück kommt die Deckkraft 0…1
 *   (0: noch nichts geladen). `frame` einmal je Bild: eben geladene Stufen
 *   blenden ein.
 */
export function createIntroImagery(target) {
  const control = new AbortController();
  const blocks = LEVELS.map((z) => ({ z, origin: blockOrigin(target.lat, target.lon, z), tiles: Math.min(BLOCK, 2 ** z) }));
  /** Bilder von fein nach grob; je Block auch halb so gross, gegen Flimmern. */
  const images = [];
  function add(block, source, width, mask) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = width;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, width, width);
    const half = width < source.width;
    const { data } = ctx.getImageData(0, 0, width, width);
    images.push({ z: block.z - (half ? 1 : 0), data, width, mask, world: block.z < SWISS_LEVEL ? 1 : 0, scale: 2 ** block.z / block.tiles, x: block.origin[0] / block.tiles, y: block.origin[1] / block.tiles, since: performance.now(), shown: 0 });
    images.sort((p, q) => q.z - p.z);
    return data;
  }
  async function load(block) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = block.tiles * TILE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    const jobs = [];
    for (let row = 0; row < block.tiles; row += 1)
      for (let col = 0; col < block.tiles; col += 1)
        jobs.push(
          loadImage(tileUrl(block.z, block.origin[0] + col, block.origin[1] + row), control.signal).then((image) => {
            if (image) ctx.drawImage(image, col * TILE, row * TILE);
          }),
        );
    await Promise.all(jobs);
    if (control.signal.aborted) return;
    try {
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const mask = featherMask(validFields(data, canvas.width, block.z === SWISS_LEVEL), block.tiles === 2 ** block.z);
      add(block, canvas, canvas.width, mask);
      add(block, canvas, canvas.width / 2, mask);
    } catch {
      /* Bild nicht lesbar: gezeichnete Erde */
    }
  }
  // Das Grobe zuerst: es dient jeder Stufe als Ersatz.
  void (async () => {
    for (const block of blocks) if (!control.signal.aborted) await load(block);
  })();
  return {
    frame(now) {
      for (const image of images) image.shown = Math.min(1, Math.max(0, (now - image.since) / 500));
    },
    sample(lat, lon, wanted, out) {
      if (Math.abs(lat) > MAX_LATITUDE) return 0;
      const mx = ((((lon + 180) / 360) % 1) + 1) % 1;
      const my = 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI);
      let left = 1;
      let [r, g, b, world] = [0, 0, 0, 0];
      for (let i = 0; i < images.length && left > 0.01; i += 1) {
        const image = images[i];
        let share = levelShare(image.z, wanted) * image.shown;
        if (share <= 0) continue;
        const u = mx * image.scale - image.x;
        const v = my * image.scale - image.y;
        if (u < 0 || v < 0 || u >= 1 || v >= 1) continue;
        // Randmaske zwischen den Feldern interpoliert.
        const fx = Math.min(MASK - 1.001, Math.max(0, u * MASK - 0.5));
        const fy = Math.min(MASK - 1.001, Math.max(0, v * MASK - 0.5));
        const [x0, y0] = [Math.floor(fx), Math.floor(fy)];
        const m = y0 * MASK + x0;
        const top = image.mask[m] + (image.mask[m + 1] - image.mask[m]) * (fx - x0);
        const low = image.mask[m + MASK] + (image.mask[m + MASK + 1] - image.mask[m + MASK]) * (fx - x0);
        share *= (top + (low - top) * (fy - y0)) * left;
        if (share <= 0) continue;
        const at = (Math.floor(v * image.width) * image.width + Math.floor(u * image.width)) * 4;
        r += image.data[at] * share;
        g += image.data[at + 1] * share;
        b += image.data[at + 2] * share;
        world += image.world * share;
        left -= share;
      }
      const cover = 1 - left;
      if (cover < 0.01) return 0;
      out[0] = r / cover;
      out[1] = g / cover;
      out[2] = b / cover;
      out[3] = world / cover;
      return cover;
    },
    stop: () => control.abort(),
  };
}
