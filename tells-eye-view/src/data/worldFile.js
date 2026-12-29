/**
 * @file World-File (.tfw, .tifw, .tiffw, .wld): die Lage eines TIFF ohne
 * eigene Georeferenz. Sechs Zeilen: Zellgrösse x, Drehung, Drehung, Zellgrösse
 * y (negativ), Mitte der linken oberen Zelle. Das Koordinatensystem steht nicht
 * darin, höchstens in einer .prj daneben. Wie bei GDAL geht die Lage in der
 * Datei selbst vor.
 * @module data/worldFile
 */

const WORLD = /\.(tfw|tifw|tiffw|wld)$/i;
const COMPANION = /\.(tfw|tifw|tiffw|wld|prj)$/i;
const TIFF = /\.tiff?$/i;
const MAX_TEXT = 64 * 1024;

/** Die sechs Zahlen eines World-Files, oder null. */
export function parseWorldFile(text) {
  const lines = String(text ?? '').replace(/^\uFEFF/, '').trim().split(/\s+/);
  const values = lines.slice(0, 6).map((line) => Number(line.includes('.') ? line : line.replace(',', '.')));
  return lines.length >= 6 && values.every(Number.isFinite) && values[0] && values[3] ? values : null;
}

/** Zellgrösse und linke obere Ecke; null bei gedrehten oder gespiegelten Bildern. */
export function worldFrame([a, d, b, e, c, f]) {
  if (!(a > 0) || !(e < 0) || Math.abs(d) > a * 1e-6 || Math.abs(b) > a * 1e-6) return null;
  return { scaleX: a, scaleY: -e, originX: c - a / 2, originY: f - e / 2 };
}

/** Mögliche Adressen des World-Files (oder der .prj) neben einem TIFF. */
export function siblingUrls(href, extensions = ['tfw', 'tifw', 'wld']) {
  const url = new URL(href);
  if (!TIFF.test(url.pathname)) return [];
  const upper = /\.TIFF?$/.test(url.pathname);
  return extensions.map((extension) => {
    const next = new URL(url);
    next.pathname = url.pathname.replace(TIFF, `.${upper ? extension.toUpperCase() : extension}`);
    return next.href;
  });
}

async function textAt(url, fetchImpl) {
  try {
    const response = await fetchImpl(url);
    if (!response.ok || Number(response.headers?.get?.('content-length') || 0) > MAX_TEXT) return null;
    return (await response.text()).slice(0, MAX_TEXT);
  } catch {
    return null;
  }
}

/**
 * Das World-File einer Online-Datei: ein Asset desselben STAC-Items, sonst
 * daneben auf dem Server.
 * @returns {Promise<number[]|null>}
 */
export async function onlineWorldFile({ href, assets = null, fetchImpl }) {
  const stem = (value) => decodeURIComponent(String(value).split(/[?#]/)[0].split('/').pop()).replace(/\.\w+$/, '').toLowerCase();
  const listed = Object.values(assets ?? {}).map((asset) => String(asset?.href ?? '')).filter((entry) => WORLD.test(entry.split(/[?#]/)[0]));
  const own = listed.filter((entry) => stem(entry) === stem(href));
  for (const url of [...own, ...(own.length ? [] : siblingUrls(href))]) {
    const values = parseWorldFile(await textAt(url, fetchImpl));
    if (values) return values;
  }
  return null;
}

/** Text der .prj neben einer Online-Datei, oder null. */
export async function onlinePrj(href, fetchImpl) {
  const text = await textAt(siblingUrls(href, ['prj'])[0] ?? href, fetchImpl);
  return /^\s*(PROJCS|GEOGCS|PROJCRS|GEOGCRS)\s*\[/i.test(text ?? '') ? text : null;
}

/**
 * Gewählte Dateien ordnen: World-File und .prj gehören zum TIFF mit gleichem Namen.
 * @param {Iterable<File>} files
 * @returns {{files: File[], companions: Map<File, {world?: File, prj?: File}>, orphans: File[]}}
 */
export function pairCompanions(files) {
  const list = [...files];
  const stem = (file, pattern) => String(file?.name ?? '').replace(pattern, '').replace(TIFF, '').toLowerCase();
  const tiffs = new Map(list.filter((file) => TIFF.test(file?.name ?? '')).map((file) => [stem(file, TIFF), file]));
  const companions = new Map();
  const orphans = [];
  const rest = list.filter((file) => {
    if (!COMPANION.test(file?.name ?? '')) return true;
    const owner = tiffs.get(stem(file, COMPANION));
    if (!owner) orphans.push(file);
    else companions.set(owner, { ...companions.get(owner), [WORLD.test(file.name) ? 'world' : 'prj']: file });
    return false;
  });
  return { files: rest, companions, orphans };
}
